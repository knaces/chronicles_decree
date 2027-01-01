package generation

import (
	"context"
	"fmt"
	"sort"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/storage"
)

type scheduleCandidate struct {
	rec        *actionRecord
	owner      Owner
	id         string
	priority   int
	createdAt  int64
	targetLock TargetLock
}

type runningMetrics struct {
	count      int
	locks      []TargetLock
	connCounts map[string]int
	apiCounts  map[string]int
}

func (m *Manager) runningMetricsLocked() runningMetrics {
	rm := runningMetrics{connCounts: make(map[string]int), apiCounts: make(map[string]int)}
	for _, j := range m.jobs {
		if j.state != stateRunning {
			continue
		}
		rm.count++
		if j.targetLock != (TargetLock{}) {
			rm.locks = append(rm.locks, j.targetLock)
		}
		if j.connBucket != "" {
			rm.connCounts[j.connBucket]++
		}
		if j.apiID != "" {
			rm.apiCounts[j.apiID]++
		}
	}
	// Auxiliary calls occupy the same limits as running jobs.
	rm.count += m.auxCount
	for bucket, n := range m.auxConnCounts {
		rm.connCounts[bucket] += n
	}
	for id, n := range m.auxAPICounts {
		rm.apiCounts[id] += n
	}
	return rm
}

// laneKey names the queue an action runs in. Reading aloud, making music, a
// chat's pictures, drafting the user's message and rewording a reply have side
// lanes beside the owner's, so the owner's other actions never wait for them.
func laneKey(owner Owner, kind JobKind) string {
	if kind == KindTTS || kind == KindMusic || kind == KindImage || kind == KindDraft || kind == KindReword {
		return ownerKey(owner) + "|" + string(kind)
	}
	return ownerKey(owner)
}

func (m *Manager) scheduleCandidates() []scheduleCandidate {
	m.mu.Lock()
	defer m.mu.Unlock()
	ownerRunning := make(map[string]bool)
	for _, j := range m.jobs {
		if j.state == stateRunning {
			ownerRunning[laneKey(j.ownerValue, j.kindValue)] = true
		}
	}
	firstText := make(map[string]int64) // the oldest live text action of each owner
	for _, rec := range m.actions {
		if rec.TextAction {
			if seq, ok := firstText[ownerKey(rec.Owner)]; !ok || rec.Seq < seq {
				firstText[ownerKey(rec.Owner)] = rec.Seq
			}
			// A reply can change only between text actions, so a rewording
			// waits for the one that asked for it.
			ownerRunning[laneKey(rec.Owner, KindReword)] = true
		}
	}
	heads := make(map[string]*actionRecord)
	for _, rec := range m.actions {
		key := laneKey(rec.Owner, rec.Kind)
		cur := heads[key]
		if cur == nil || rec.Seq < cur.Seq || (rec.Seq == cur.Seq && rec.ID < cur.ID) {
			heads[key] = rec
		}
	}
	out := make([]scheduleCandidate, 0, len(heads))
	for key, rec := range heads {
		if ownerRunning[key] || rec == nil {
			continue
		}
		if rec.State != stateQueued || rec.IsCancel || rec.Kind == "" {
			continue
		}
		if seq, ok := firstText[ownerKey(rec.Owner)]; ok && rec.Kind == KindImage && seq < rec.Seq {
			continue // it shows the reply that was being written when it was asked for
		}
		out = append(out, scheduleCandidate{
			rec:        rec,
			owner:      rec.Owner,
			id:         rec.ID,
			priority:   rec.Priority,
			createdAt:  rec.CreatedAt,
			targetLock: rec.TargetLock,
		})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].priority != out[j].priority {
			return out[i].priority < out[j].priority
		}
		if out[i].createdAt != out[j].createdAt {
			return out[i].createdAt < out[j].createdAt
		}
		return out[i].id < out[j].id
	})
	return out
}

func (m *Manager) tryStartCandidate(ctx context.Context, c scheduleCandidate, hint AdmissionHint, settings ProfileSettings) bool {
	now := m.nowMs()
	m.mu.Lock()
	rec := m.actions[c.id]
	if rec == nil || rec.State != stateQueued {
		m.mu.Unlock()
		return false
	}
	rm := m.runningMetricsLocked()
	if capReached(rm.count, settings.APISlots) {
		m.mu.Unlock()
		return false
	}
	if c.targetLock != (TargetLock{}) {
		for _, lock := range rm.locks {
			if lock == c.targetLock {
				m.mu.Unlock()
				return false
			}
		}
		// A queued action that is ahead in submission order and holds the
		// same target lock reserves it: later conflicting queued actions must
		// not start ahead of it (duplicate queued non-text targets).
		for _, other := range m.actions {
			if other == nil || other.ID == c.id || other.TargetLock != c.targetLock {
				continue
			}
			if other.Seq < c.rec.Seq {
				m.mu.Unlock()
				return false
			}
		}
	}
	pool, busy := m.connectionHeadroomLocked(rm, hint, settings, now)
	if busy != "" {
		m.mu.Unlock()
		return false
	}
	// The start writes to the database without m.mu; the place is taken until
	// the job itself counts, so no auxiliary call gets it meanwhile.
	lease := m.occupyLocked(hint, pool)
	m.mu.Unlock()
	if err := m.startActionLocked(ctx, rec, hint, settings, lease); err != nil {
		m.mu.Lock()
		m.vacateLocked(lease)
		m.notifyCapacityLocked()
		m.mu.Unlock()
		m.dropGoneActionLocked(ctx, rec)
		return false
	}
	return true
}

// dropGoneActionLocked forgets a queued action whose chat or row was deleted
// while it waited. It can never start, and kept in memory it would hold a queue
// place and stay the head of its owner's queue. Caller holds opMu.
func (m *Manager) dropGoneActionLocked(ctx context.Context, rec *actionRecord) {
	gone := false
	err := m.ownerRead(ctx, rec.Owner, func(tx storage.Tx) error {
		act, err := getActionByIDTx(ctx, tx, rec.Owner, rec.ID)
		gone = err == nil && (act == nil || isTerminalState(act.State))
		return err
	})
	if !gone && !apperr.Is(err, apperr.CodeNotFound) {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.actions, rec.ID)
	delete(m.cancelApplied, rec.ID)
	m.decrementChatActiveLocked(rec.Owner)
	m.notifyActionWaitLocked()
	m.wake()
}

// startActionLocked starts an admitted action. The job takes over the place
// that lease holds; on an error the caller still has it. Caller holds opMu.
func (m *Manager) startActionLocked(ctx context.Context, rec *actionRecord, hint AdmissionHint, settings ProfileSettings, lease auxLease) error {
	if m.isClosed() {
		return apperr.Busy("generation manager is closed")
	}
	var holdRelease func()
	if m.opts.JobHold != nil {
		release, ok := m.opts.JobHold()
		if !ok {
			return apperr.Busy("profile space is closing")
		}
		holdRelease = release
	}
	releaseHold := func() {
		if holdRelease != nil {
			holdRelease()
			holdRelease = nil
		}
	}
	jobID := newJobID()
	now := m.nowMs()
	rev := rec.Revision
	owner := rec.Owner
	actionID := rec.ID
	// Register the chat live action synchronously before the job starts so no
	// REST mutation can interleave between job start and pipeline state reads.
	// finishJob releases it after the durable terminal write and terminal event.
	liveRegistered := false
	if m.chat != nil && owner.Kind == OwnerChat && rec.TextAction {
		if err := m.chat.BeginLiveAction(chat.WithActionOwner(ctx, actionID), owner.ID, chat.LiveAction{
			ID:    actionID,
			JobID: jobID,
			Kind:  string(rec.Kind),
		}); err != nil {
			releaseHold()
			return err
		}
		liveRegistered = true
	}
	releaseLive := func() {
		if liveRegistered && m.chat != nil {
			m.chat.ReleaseLiveAction(owner.ID, actionID)
		}
	}
	updated := false
	err := m.ownerWrite(ctx, owner, func(tx storage.Tx) error {
		ok, err := markActionRunningTx(ctx, tx, owner, actionID, rev, jobID, now)
		if err != nil {
			return err
		}
		updated = ok
		if ok && rec.Type == "image" {
			return m.pinPictureTx(ctx, tx, rec.Payload)
		}
		return nil
	})
	if err != nil {
		releaseLive()
		releaseHold()
		return err
	}
	if !updated {
		releaseLive()
		releaseHold()
		return fmt.Errorf("generation: action %s state changed before start", actionID)
	}

	m.mu.Lock()
	rec.State = stateRunning
	rec.JobID = jobID
	rec.UpdatedAt = now
	rec.Revision = rev + 1
	j := newJob(m, rec, jobID, now)
	j.holdRelease = holdRelease
	holdRelease = nil
	j.connBucket = hint.ConnBucket
	j.apiID = hint.APIID
	j.poolKey = hint.PoolKey
	j.home = hint
	m.vacateLocked(lease)
	if hint.PoolKey != "" {
		pool := m.ensurePoolLocked(hint.PoolKey, settings, now)
		pool.active++
	}
	m.jobs[jobID] = j
	m.jobsByAction[actionID] = j
	m.notifyActionWaitLocked()
	m.wg.Add(1)
	go m.executeJob(j, *rec)
	m.mu.Unlock()
	return nil
}

// scheduleLocked starts every eligible owner head that fits within the limits
// and returns the next adaptive timer delay (0 when none). Caller holds opMu.
func (m *Manager) scheduleLocked(ctx context.Context) time.Duration {
	if m.isClosed() {
		return 0
	}
	for {
		// The delay counts from before the checks, so a cooldown that ends
		// during them still sets a timer.
		now := m.nowMs()
		candidates := m.scheduleCandidates()
		if len(candidates) == 0 {
			return 0
		}
		settings, err := m.currentProfileSettings(ctx)
		if err != nil {
			settings = defaultProfileSettings()
		}
		started := false
		for _, c := range candidates {
			if m.isClosed() {
				return 0
			}
			hint := m.resolveAdmissionHint(ctx, c.rec)
			if m.tryStartCandidate(ctx, c, hint, settings) {
				started = true
				break
			}
		}
		if !started {
			return m.nextWakeDelay(settings, now)
		}
	}
}

func (m *Manager) nextWakeDelay(settings ProfileSettings, now int64) time.Duration {
	var minDelay time.Duration
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, p := range m.pools {
		if d := poolDelayLocked(p, settings, now); d > 0 && (minDelay == 0 || d < minDelay) {
			minDelay = d
		}
	}
	return minDelay
}

func (m *Manager) schedulerLoop() {
	defer m.wg.Done()
	var timer <-chan time.Time
	for {
		select {
		case <-m.ctx.Done():
			return
		case <-m.wakeCh:
		case <-timer:
		}
		timer = nil
		if delay := m.runSchedule(); delay > 0 {
			timer = time.After(delay)
		}
	}
}

func (m *Manager) runSchedule() time.Duration {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	if m.isClosed() {
		return 0
	}
	return m.scheduleLocked(context.Background())
}
