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
}

func (m *Manager) runningMetricsLocked() runningMetrics {
	rm := runningMetrics{connCounts: make(map[string]int)}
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
	}
	// Auxiliary calls occupy the same limits as running jobs.
	rm.count += m.auxCount
	for bucket, n := range m.auxConnCounts {
		rm.connCounts[bucket] += n
	}
	return rm
}

func (m *Manager) scheduleCandidates() []scheduleCandidate {
	m.mu.Lock()
	defer m.mu.Unlock()
	ownerRunning := make(map[string]bool)
	for _, j := range m.jobs {
		if j.state == stateRunning {
			ownerRunning[ownerKey(j.ownerValue)] = true
		}
	}
	heads := make(map[string]*actionRecord)
	for _, rec := range m.actions {
		key := ownerKey(rec.Owner)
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
	if rm.count >= settings.APISlots {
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
	if hint.ConnBucket != "" || hint.PoolKey != "" {
		connLimit := settings.ConnectionSlots
		if hint.MaxConcurrency > 0 && hint.MaxConcurrency < connLimit {
			connLimit = hint.MaxConcurrency
		}
		if connLimit < 1 {
			connLimit = 1
		}
		effLimit := connLimit
		if settings.Adaptive.Enabled && hint.PoolKey != "" {
			pool := m.ensurePoolLocked(hint.PoolKey, settings, now)
			tickPoolLocked(pool, settings, now)
			if pool.cooldownUntil > now {
				m.mu.Unlock()
				return false
			}
			poolLimit := clampInt(pool.limit, settings.Adaptive.MinConcurrency, settings.Adaptive.PoolMax)
			if poolLimit < effLimit {
				effLimit = poolLimit
			}
			if pool.active >= effLimit {
				m.mu.Unlock()
				return false
			}
		}
		if hint.ConnBucket != "" && rm.connCounts[hint.ConnBucket] >= effLimit {
			m.mu.Unlock()
			return false
		}
	}
	m.mu.Unlock()
	if err := m.startActionLocked(ctx, rec, hint, settings); err != nil {
		return false
	}
	return true
}

func (m *Manager) startActionLocked(ctx context.Context, rec *actionRecord, hint AdmissionHint, settings ProfileSettings) error {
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
	j.poolKey = hint.PoolKey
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
			return m.nextWakeDelay(settings)
		}
	}
}

func (m *Manager) nextWakeDelay(settings ProfileSettings) time.Duration {
	if !settings.Adaptive.Enabled {
		return 0
	}
	now := m.nowMs()
	var minDelay int64
	setMin := func(d int64) {
		if d > 0 && (minDelay == 0 || d < minDelay) {
			minDelay = d
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, p := range m.pools {
		if p.cooldownUntil > now {
			setMin(p.cooldownUntil - now)
		}
		if p.limit < settings.Adaptive.PoolMax {
			d := p.lastIncrement + incrementTimerMs(settings) - now
			if d > 0 {
				setMin(d)
			}
		}
	}
	return time.Duration(minDelay) * time.Millisecond
}

func (m *Manager) schedulerLoop() {
	defer m.wg.Done()
	for {
		select {
		case <-m.ctx.Done():
			return
		case <-m.wakeCh:
		}
		delay := m.runSchedule()
		if delay <= 0 {
			continue
		}
		timer := time.NewTimer(delay)
		select {
		case <-m.ctx.Done():
			timer.Stop()
			return
		case <-m.wakeCh:
			timer.Stop()
		case <-timer.C:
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
