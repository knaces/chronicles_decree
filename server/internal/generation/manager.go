package generation

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

// Manager owns durable owner action queues, in-memory jobs and their event
// logs, the scheduler/pools, and the executor registry for one profile space.
//
// Locking: opMu serializes durable action state transitions and scheduler
// starts/terminals. mu protects in-memory maps and job/log state only; no DB
// or chat-session call is made while mu is held. m.jobs is keyed by job id and
// guarded by mu.
type Manager struct {
	opts  Options
	clock func() time.Time
	db    *storage.DB
	chats *chat.Store

	// Owning managers injected for the reply pipeline and validation.
	chat         *chat.Manager
	party        *party.Manager
	scroll       *scroll.ScrollEngine
	promptSource PromptSource
	commands     *commands.Registry
	actionTags   *commands.ActionRegistry
	providers    *provider.Manager

	deltaFlushInterval time.Duration
	eventLogCap        int
	actionRetention    time.Duration

	ctx       context.Context
	cancel    context.CancelFunc
	wg        sync.WaitGroup
	closeOnce sync.Once
	closeCh   chan struct{}

	opMu sync.Mutex

	mu               sync.Mutex
	closed           bool
	jobs             map[string]*job
	jobsByAction     map[string]*job
	actions          map[string]*actionRecord
	cancelApplied    map[string]bool
	executors        map[JobKind]Executor
	pools            map[string]*poolState
	ownersReconciled map[string]bool
	chatActive       map[string]int
	actionWait       chan struct{}
	wakeCh           chan struct{}

	// Auxiliary (non-job) admission occupancy: counted at the same
	// enforcement point as running jobs so API slots, connection buckets, and
	// provider pools see auxiliary calls while they are in flight.
	auxCount      int
	auxConnCounts map[string]int
	auxAPICounts  map[string]int
	// capacityWait is closed and replaced whenever occupancy is released.
	capacityWait chan struct{}

	// terminalWriteHook is a test-only seam overriding the durable terminal
	// action CAS write in finishJob (nil uses ownerWrite + markActionTerminalTx).
	terminalWriteHook func(ctx context.Context, owner Owner, id string, revision int64, state, outcomeJSON string, now int64) (bool, error)
	// beforeFinishHook is a test-only seam invoked after executeJob captures
	// the job result (including observed cancellation) and before finishJob
	// takes opMu.
	beforeFinishHook func()
}

func ownerKey(owner Owner) string {
	return string(owner.Kind) + "\x00" + owner.ID
}

// New builds a generation manager and recovers durable profile owner_action
// rows from a prior process (non-terminal rows become terminal error job_lost).
func New(opts Options) (*Manager, error) {
	if opts.DB == nil {
		return nil, apperr.Validation("generation manager is not configured", "Options.DB is required")
	}
	clock := opts.Clock
	if clock == nil {
		clock = time.Now
	}
	deltaFlush := opts.DeltaFlushInterval
	if deltaFlush == 0 {
		deltaFlush = 40 * time.Millisecond
	} else if deltaFlush < 0 {
		deltaFlush = 0
	}
	eventLogCap := opts.EventLogCap
	if eventLogCap <= 0 {
		eventLogCap = 4096
	}
	retention := opts.ActionRetention
	if retention <= 0 {
		retention = 168 * time.Hour
	}
	rootCtx, cancel := context.WithCancel(context.Background())
	m := &Manager{
		opts:               opts,
		clock:              clock,
		db:                 opts.DB,
		chats:              opts.Chats,
		chat:               opts.Chat,
		party:              opts.Party,
		scroll:             opts.Scroll,
		promptSource:       opts.PromptSource,
		commands:           opts.Commands,
		actionTags:         opts.ActionTags,
		providers:          opts.Providers,
		deltaFlushInterval: deltaFlush,
		eventLogCap:        eventLogCap,
		actionRetention:    retention,
		ctx:                rootCtx,
		cancel:             cancel,
		closeCh:            make(chan struct{}),
		jobs:               make(map[string]*job),
		jobsByAction:       make(map[string]*job),
		actions:            make(map[string]*actionRecord),
		cancelApplied:      make(map[string]bool),
		executors:          make(map[JobKind]Executor),
		pools:              make(map[string]*poolState),
		ownersReconciled:   make(map[string]bool),
		chatActive:         make(map[string]int),
		actionWait:         make(chan struct{}),
		capacityWait:       make(chan struct{}),
		auxConnCounts:      make(map[string]int),
		auxAPICounts:       make(map[string]int),
		wakeCh:             make(chan struct{}, 1),
	}

	// Recover all non-terminal profile owner actions from a prior process.
	now := m.nowMs()
	err := m.db.Write(context.Background(), func(tx storage.Tx) error {
		_, err := tx.Exec(context.Background(),
			`UPDATE owner_action SET state='error', outcome_json='{"code":"job_lost"}', terminal_at=?, updated_at=?, revision=revision+1 WHERE state IN ('queued','running')`,
			now, now)
		return err
	})
	if err != nil {
		cancel()
		return nil, err
	}
	// Recover non-terminal chat_action rows for registered chats on open
	// (missing/locked chat files are skipped without materializing).
	if err := m.reconcileChatActionsOnOpen(context.Background()); err != nil {
		cancel()
		return nil, err
	}

	m.executors[KindDraft] = draftExecutor{m}
	m.executors[KindReword] = rewordExecutor{m}
	m.wg.Add(1)
	go m.schedulerLoop()
	return m, nil
}

// Close cancels running jobs, stops the scheduler, waits for job goroutines,
// and closes waiting streams. Close is idempotent.
func (m *Manager) Close() error {
	m.closeOnce.Do(func() {
		m.opMu.Lock()
		m.mu.Lock()
		m.closed = true
		running := make([]*job, 0, len(m.jobs))
		for _, j := range m.jobs {
			if j.state == stateRunning {
				running = append(running, j)
			}
		}
		m.mu.Unlock()
		m.cancel()
		for _, j := range running {
			j.cancel()
		}
		m.opMu.Unlock()
		m.wg.Wait()
		close(m.closeCh)
	})
	return nil
}

func (m *Manager) nowMs() int64 { return m.clock().UnixMilli() }

func (m *Manager) isClosed() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.closed
}

func (m *Manager) wake() {
	select {
	case m.wakeCh <- struct{}{}:
	default:
	}
}

func (m *Manager) isCancelApplied(id string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.cancelApplied[id]
}

func (m *Manager) decrementChatActiveLocked(owner Owner) {
	if !isChatOwner(owner) {
		return
	}
	key := ownerKey(owner)
	v := m.chatActive[key]
	if v <= 1 {
		m.chatActive[key] = 0
	} else {
		m.chatActive[key] = v - 1
	}
}

func validateExecutor(kind JobKind, exec Executor) error {
	if strings.TrimSpace(string(kind)) == "" {
		return apperr.Validation("invalid executor", "job kind is required")
	}
	if exec == nil {
		return apperr.Validation("invalid executor", "executor is required")
	}
	return nil
}

// RegisterExecutor registers the executor for one non-text job kind. Duplicate
// kinds and nil executors are validation errors.
func (m *Manager) RegisterExecutor(kind JobKind, exec Executor) error {
	if err := validateExecutor(kind, exec); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, exists := m.executors[kind]; exists {
		return apperr.Validation("duplicate executor", fmt.Sprintf("executor for job kind %q is already registered", kind))
	}
	m.executors[kind] = exec
	return nil
}

// ReplaceExecutor registers the executor for one non-text job kind, replacing
// an existing executor for that kind. Blank kinds and nil executors are
// validation errors.
func (m *Manager) ReplaceExecutor(kind JobKind, exec Executor) error {
	if err := validateExecutor(kind, exec); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.executors[kind] = exec
	return nil
}

// Submit validates and enqueues one action, or replays the action matching an
// existing idempotency key. Eligible owner heads are started synchronously
// before Submit returns.
func (m *Manager) Submit(ctx context.Context, req SubmitRequest) (SubmitResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	key := strings.TrimSpace(req.IdempotencyKey)
	// Replay resolution runs before any payload/type/gate validation: the
	// idempotency key + canonical body hash resolve a stored action first
	// (malformed key and non-object payload still reject as transport shape).
	if err := validateIdempotencyKey(key); err != nil {
		return SubmitResult{}, err
	}
	owner := req.Owner
	if err := validateOwnerShape(owner); err != nil {
		return SubmitResult{}, err
	}
	typ := strings.TrimSpace(req.Type)
	canonical, payloadMap, err := canonicalizePayload(req.Payload)
	if err != nil {
		return SubmitResult{}, err
	}
	hash := bodyHash(owner, typ, canonical)

	m.opMu.Lock()
	defer m.opMu.Unlock()
	if m.isClosed() {
		return SubmitResult{}, apperr.Busy("generation manager is closed")
	}
	if err := m.ensureOwnerReconciledLocked(ctx, owner); err != nil {
		return SubmitResult{}, err
	}
	if existing, err := m.findIdempotentAction(ctx, owner, key, hash); err != nil {
		return SubmitResult{}, err
	} else if existing != nil {
		return SubmitResult{Action: *existing, Replay: true, JobID: existing.JobID}, nil
	}

	// Admission validation (never run for replays).
	spec, err := analyzeAction(owner, typ, canonical)
	if err != nil {
		return SubmitResult{}, err
	}
	if m.opts.OwnerExists != nil {
		if err := m.opts.OwnerExists(ctx, owner); err != nil {
			return SubmitResult{}, err
		}
	}
	if owner.Kind == OwnerChat && m.chat != nil {
		if err := m.checkChatType(ctx, owner.ID, typ, canonical); err != nil {
			return SubmitResult{}, err
		}
		if typ == "party" {
			if err := m.checkPartyAction(ctx, owner.ID, canonical); err != nil {
				return SubmitResult{}, err
			}
		}
	}
	if m.opts.ValidateAction != nil {
		if err := m.opts.ValidateAction(ctx, owner, typ, payloadMap); err != nil {
			return SubmitResult{}, err
		}
	}
	if m.opts.PrepareAction != nil {
		prepared, perr := m.opts.PrepareAction(ctx, owner, typ, payloadMap)
		if perr != nil {
			return SubmitResult{}, perr
		}
		if prepared != nil {
			preparedCanonical, cerr := canonicalJSONMap(prepared)
			if cerr != nil {
				return SubmitResult{}, cerr
			}
			payloadMap = prepared
			canonical = preparedCanonical
		}
	}
	if spec.IsCancel {
		res, err := m.submitCancelLocked(ctx, owner, spec.CancelTarget, typ, key, hash, canonical, payloadMap)
		if err != nil {
			return SubmitResult{}, err
		}
		if !res.Replay {
			m.wake()
		}
		return res, nil
	}

	settings, err := m.currentProfileSettings(ctx)
	if err != nil {
		return SubmitResult{}, err
	}
	var profileCount int
	if isChatOwner(owner) {
		profileCount, err = m.profileActiveCount(ctx)
		if err != nil {
			return SubmitResult{}, err
		}
	}

	var (
		result SubmitResult
		rec    *actionRecord
	)
	err = m.ownerWrite(ctx, owner, func(tx storage.Tx) error {
		now := m.nowMs()
		if err := pruneExpiredActionsTx(ctx, tx, owner, now, m.actionRetention); err != nil {
			return err
		}
		existing, err := getActionByIdempotencyTx(ctx, tx, owner, key)
		if err != nil {
			return err
		}
		if existing != nil {
			if existing.BodyHash != hash {
				return idempotencyConflictError(existing.ID)
			}
			result = SubmitResult{Action: *existing, Replay: true, JobID: existing.JobID}
			return nil
		}

		// Queue limits.
		var globalCount int
		if isChatOwner(owner) {
			chatCount, err := countNonTerminalActionsTx(ctx, tx, owner)
			if err != nil {
				return err
			}
			if chatCount >= settings.MaxChatJobs {
				return queueFullError(settings.MaxChatJobs)
			}
			globalCount = profileCount + m.chatActiveTotalExcluding(owner) + chatCount
		} else {
			ownerCount, err := countAllOwnerActionsTx(ctx, tx)
			if err != nil {
				return err
			}
			globalCount = ownerCount + m.chatActiveTotal()
		}
		if globalCount >= settings.MaxGlobalJobs {
			return queueFullError(settings.MaxGlobalJobs)
		}

		// Canonical target lock computed inside the owner write tx.
		lock := spec.TargetLock
		if m.opts.TargetLockResolver != nil && !spec.IsCancel {
			resolved, handled, rerr := m.opts.TargetLockResolver(ctx, tx, owner, typ, payloadMap)
			if rerr != nil {
				return rerr
			}
			if handled {
				lock = resolved
			}
		}

		// Admission guards.
		rows, err := listNonTerminalActionsTx(ctx, tx, owner)
		if err != nil {
			return err
		}
		if typ == "image" && !slices.ContainsFunc(rows, func(r Action) bool { return isTextAction(r.Type) }) {
			if err := m.pinPictureTx(ctx, tx, payloadMap); err != nil {
				return err
			}
			if canonical, err = canonicalJSONMap(payloadMap); err != nil {
				return err
			}
		}
		if spec.TextAction {
			if err := m.pinWaitingPicturesTx(ctx, tx, owner); err != nil {
				return err
			}
		}
		// A draft answers the newest reply, so it waits for none in progress.
		if spec.TextAction || spec.Kind == KindDraft {
			if err := m.checkTextGuard(rows); err != nil {
				return err
			}
		}
		if !spec.TextAction && lock != (TargetLock{}) {
			if err := m.checkTargetLockGuard(ctx, tx, rows, owner, lock); err != nil {
				return err
			}
		}

		maxSeq, err := maxSeqTx(ctx, tx, owner)
		if err != nil {
			return err
		}
		createdAt := m.nowMs()
		act := Action{
			ID:             newActionID(),
			Owner:          owner,
			Type:           typ,
			Payload:        payloadMap,
			PayloadJSON:    append(json.RawMessage(nil), canonical...),
			State:          stateQueued,
			Seq:            maxSeq + 1,
			JobID:          "",
			IdempotencyKey: key,
			BodyHash:       hash,
			Outcome:        map[string]any{},
			CreatedAt:      createdAt,
			UpdatedAt:      createdAt,
			TerminalAt:     0,
			Revision:       1,
		}
		rec = &actionRecord{
			Action:     act,
			Kind:       spec.Kind,
			Work:       spec.Work,
			Priority:   spec.Priority,
			TextAction: spec.TextAction,
			IsCancel:   spec.IsCancel,
			TargetLock: lock,
			RequestID:  req.RequestID,
		}
		if err := insertActionTx(ctx, tx, owner, act); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return SubmitResult{}, err
	}
	if result.Replay {
		return result, nil
	}

	m.mu.Lock()
	m.actions[rec.ID] = rec
	if isChatOwner(owner) {
		m.chatActive[ownerKey(owner)]++
	}
	m.mu.Unlock()

	if spec.TextAction {
		m.stopRewordings(context.WithoutCancel(ctx), owner)
	}
	m.scheduleLocked(ctx)
	m.wake()

	m.mu.Lock()
	final := rec.Action
	final.Outcome = cloneMap(rec.Outcome)
	m.mu.Unlock()
	return SubmitResult{Action: final, JobID: final.JobID}, nil
}

func idempotencyConflictError(existingID string) error {
	return apperr.New(apperr.CodeIdempotencyConflict, "idempotency key conflicts with a different action", map[string]any{"action_id": existingID})
}

func queueFullError(limit int) error {
	return apperr.New(apperr.CodeQueueFull, "action queue is full", map[string]any{"limit": limit, "retry_after": 1})
}

// checkPartyAction refuses the party block of a chat whose party is off. Members
// the user asks for by name reply anyway; they only have to exist.
func (m *Manager) checkPartyAction(ctx context.Context, chatID string, canonical []byte) error {
	p, err := decodePartyPayload(canonical)
	if err != nil {
		return err
	}
	if len(p.MemberIDs) > 0 {
		if m.party == nil {
			return apperr.NotConfigured("party manager is not configured")
		}
		_, err := m.party.SelectAsked(ctx, chatID, p.MemberIDs)
		return err
	}
	settings, err := m.chat.GetSettings(ctx, chatID)
	if err != nil {
		return err
	}
	if p.World {
		if !chat.IsPartyChat(settings.Values) {
			return apperr.Validation("the world reacts on request only in a party chat", "world")
		}
		return nil
	}
	if !party.PartyEnabled(settings.Values) {
		return apperr.Validation("party is disabled for this chat", "party")
	}
	return nil
}

// checkChatType refuses in a party chat the actions that belong to a narrator:
// it has none.
func (m *Manager) checkChatType(ctx context.Context, chatID, typ string, canonical []byte) error {
	var fits bool
	switch typ {
	case "continue":
	case "party":
		p, err := decodePartyPayload(canonical)
		if err != nil {
			return err
		}
		fits = len(p.MemberIDs) > 0 || p.World
	case "regenerate":
		var p regeneratePayload
		if err := decodeStrict(canonical, &p); err != nil {
			return err
		}
		fits = p.RowID != ""
	default:
		return nil
	}
	if fits {
		return nil
	}
	settings, err := m.chat.GetSettings(ctx, chatID)
	if err != nil {
		return err
	}
	if chat.IsPartyChat(settings.Values) {
		return apperr.Validation("a party chat has only its members' replies; name a member or a reply", typ)
	}
	return nil
}

func isTextAction(typ string) bool {
	return typ == "send" || typ == "regenerate" || typ == "continue" || typ == "party"
}

// pinPictureTx names the newest turn in a picture's payload that names none, so
// a turn added while it waits or is made does not take it over.
func (m *Manager) pinPictureTx(ctx context.Context, tx storage.Tx, payload map[string]any) error {
	if turn, _ := payload["anchor_turn_id"].(string); m.chat == nil || strings.TrimSpace(turn) != "" {
		return nil
	}
	turn, err := m.chat.LatestBoundaryRowIDTx(ctx, tx)
	if err == nil && turn != nil {
		payload["anchor_turn_id"] = *turn
	}
	return err
}

// pinWaitingPicturesTx runs before a text action that may add a turn. Pictures
// asked for during the reply before it have no turn yet.
func (m *Manager) pinWaitingPicturesTx(ctx context.Context, tx storage.Tx, owner Owner) error {
	var waiting []*actionRecord
	m.mu.Lock()
	for _, rec := range m.actions {
		if rec.Owner == owner && rec.Type == "image" && rec.State == stateQueued {
			waiting = append(waiting, rec)
		}
	}
	m.mu.Unlock()
	for _, rec := range waiting {
		if err := m.pinPictureTx(ctx, tx, rec.Payload); err != nil {
			return err
		}
	}
	return nil
}

func (m *Manager) checkTextGuard(rows []Action) error {
	var textRows []Action
	// Side lanes are never ahead of a text action.
	rows = slices.DeleteFunc(slices.Clone(rows), func(r Action) bool {
		switch r.Type {
		case "speech", "draft", "reword", "music", "image", "image.regenerate":
			return true
		}
		return false
	})
	for _, r := range rows {
		if isTextAction(r.Type) {
			textRows = append(textRows, r)
		}
	}
	if len(textRows) == 0 {
		return nil
	}
	head := rows[0]
	active := textRows[0]
	if len(textRows) == 1 && active.ID == head.ID && m.isCancelApplied(active.ID) {
		return nil
	}
	live := active
	if len(textRows) > 1 && active.ID == head.ID {
		live = textRows[len(textRows)-1]
	}
	msg := fmt.Sprintf("chat has a live text action %q (job %q)", live.ID, live.JobID)
	return apperr.New(apperr.CodeConflict, msg, map[string]any{
		"action_id": live.ID,
		"job_id":    live.JobID,
		"kind":      live.Type,
	})
}

func (m *Manager) targetConflictError(liveID, jobID, kind string) error {
	msg := fmt.Sprintf("action target is locked by live action %q (job %q)", liveID, jobID)
	return apperr.New(apperr.CodeConflict, msg, map[string]any{
		"action_id": liveID,
		"job_id":    jobID,
		"kind":      kind,
	})
}

func (m *Manager) checkTargetLockGuard(ctx context.Context, tx storage.Tx, rows []Action, owner Owner, lock TargetLock) error {
	if lock == (TargetLock{}) {
		return nil
	}
	// Target locks cover every non-terminal action of the owner (queued and
	// running), so duplicate queued non-text targets (for example two queued
	// image actions for the same target) are refused with 409.
	for _, row := range rows {
		live := TargetLock{}
		m.mu.Lock()
		if rec := m.actions[row.ID]; rec != nil {
			live = rec.TargetLock
		}
		m.mu.Unlock()
		if live == (TargetLock{}) {
			spec, err := analyzeAction(owner, row.Type, row.PayloadJSON)
			if err != nil {
				continue
			}
			live = spec.TargetLock
			if m.opts.TargetLockResolver != nil && !spec.IsCancel {
				resolved, handled, rerr := m.opts.TargetLockResolver(ctx, tx, owner, row.Type, row.Payload)
				if rerr != nil {
					continue
				}
				if handled {
					live = resolved
				}
			}
		}
		if live == (TargetLock{}) {
			continue
		}
		if live == lock {
			return m.targetConflictError(row.ID, row.JobID, row.Type)
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, j := range m.jobs {
		if j.state != stateRunning || j.targetLock == (TargetLock{}) {
			continue
		}
		if j.targetLock == lock {
			return m.targetConflictError(j.actionIDValue, j.id, j.actionTypeValue)
		}
	}
	return nil
}

// submitCancelLocked cancels the action named by targetID, or the owner's
// oldest live action when it is empty. Nothing live to cancel is a no-op.
func (m *Manager) submitCancelLocked(ctx context.Context, owner Owner, targetID, typ, key, hash string, canonical []byte, payloadMap map[string]any) (SubmitResult, error) {
	var (
		result    SubmitResult
		target    *Action
		wasQueued bool
	)
	err := m.ownerWrite(ctx, owner, func(tx storage.Tx) error {
		now := m.nowMs()
		if err := pruneExpiredActionsTx(ctx, tx, owner, now, m.actionRetention); err != nil {
			return err
		}
		existing, err := getActionByIdempotencyTx(ctx, tx, owner, key)
		if err != nil {
			return err
		}
		if existing != nil {
			if existing.BodyHash != hash {
				return idempotencyConflictError(existing.ID)
			}
			result = SubmitResult{Action: *existing, Replay: true, JobID: existing.JobID}
			return nil
		}
		var row *Action
		if targetID == "" {
			row, err = headNonTerminalTx(ctx, tx, owner)
		} else {
			row, err = getActionByIDTx(ctx, tx, owner, targetID)
		}
		if err != nil {
			return err
		}
		if row != nil && isTerminalActionState(row.State) {
			row = nil
		}
		outcome := map[string]any{}
		if row == nil {
			outcome["noop"] = true
		} else if row.State == stateQueued {
			if _, err := markActionTerminalTx(ctx, tx, owner, row.ID, row.Revision, stateCancelled, "{}", now); err != nil {
				return err
			}
			outcome["action_id"] = row.ID
			outcome["cancelled_queued"] = true
			h := *row
			target = &h
			wasQueued = true
		} else {
			outcome["action_id"] = row.ID
			outcome["job_id"] = row.JobID
			outcome["cancel_requested"] = true
			h := *row
			target = &h
		}
		maxSeq, err := maxSeqTx(ctx, tx, owner)
		if err != nil {
			return err
		}
		cancelAct := Action{
			ID:             newActionID(),
			Owner:          owner,
			Type:           typ,
			Payload:        payloadMap,
			PayloadJSON:    append(json.RawMessage(nil), canonical...),
			State:          stateDone,
			Seq:            maxSeq + 1,
			JobID:          "",
			IdempotencyKey: key,
			BodyHash:       hash,
			Outcome:        outcome,
			CreatedAt:      now,
			UpdatedAt:      now,
			TerminalAt:     now,
			Revision:       1,
		}
		if err := insertActionTx(ctx, tx, owner, cancelAct); err != nil {
			return err
		}
		result = SubmitResult{Action: cancelAct}
		return nil
	})
	if err != nil {
		return SubmitResult{}, err
	}
	if result.Replay {
		return result, nil
	}

	var cancelFn context.CancelFunc
	if target != nil {
		if wasQueued {
			m.dropQueued(owner, target.ID)
			m.scheduleLocked(ctx)
		} else {
			m.mu.Lock()
			m.cancelApplied[target.ID] = true
			if j := m.jobsByAction[target.ID]; j != nil {
				cancelFn = j.cancel
			}
			m.mu.Unlock()
			if cancelFn != nil {
				cancelFn()
			}
		}
	}
	return result, nil
}

// dropQueued forgets a queued action whose stored row was just cancelled.
func (m *Manager) dropQueued(owner Owner, actionID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if rec, ok := m.actions[actionID]; ok {
		rec.State = stateCancelled
		delete(m.actions, actionID)
	}
	delete(m.cancelApplied, actionID)
	m.decrementChatActiveLocked(owner)
	m.notifyActionWaitLocked()
}

// GetAction returns one durable action for owner. Missing actions are
// apperr.NotFound; stale non-terminal rows are first reconciled to job_lost.
func (m *Manager) GetAction(ctx context.Context, owner Owner, actionID string) (Action, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := validateOwnerShape(owner); err != nil {
		return Action{}, err
	}
	id := strings.TrimSpace(actionID)
	if id == "" {
		return Action{}, apperr.Validation("invalid action id", "action id is required")
	}
	m.opMu.Lock()
	defer m.opMu.Unlock()
	if err := m.ensureOwnerReconciledLocked(ctx, owner); err != nil {
		return Action{}, err
	}
	var out Action
	err := m.ownerWrite(ctx, owner, func(tx storage.Tx) error {
		if err := pruneExpiredActionsTx(ctx, tx, owner, m.nowMs(), m.actionRetention); err != nil {
			return err
		}
		act, err := getActionByIDTx(ctx, tx, owner, id)
		if err != nil {
			return err
		}
		if act == nil {
			return apperr.NotFound("action not found")
		}
		out = *act
		return nil
	})
	if err != nil {
		return Action{}, err
	}
	return out, nil
}

// ListActiveActions returns queued/running actions for owner ordered by seq.
func (m *Manager) ListActiveActions(ctx context.Context, owner Owner) ([]Action, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := validateOwnerShape(owner); err != nil {
		return nil, err
	}
	m.opMu.Lock()
	defer m.opMu.Unlock()
	if err := m.ensureOwnerReconciledLocked(ctx, owner); err != nil {
		return nil, err
	}
	var out []Action
	err := m.ownerWrite(ctx, owner, func(tx storage.Tx) error {
		if err := pruneExpiredActionsTx(ctx, tx, owner, m.nowMs(), m.actionRetention); err != nil {
			return err
		}
		rows, err := listNonTerminalActionsTx(ctx, tx, owner)
		if err != nil {
			return err
		}
		out = rows
		return nil
	})
	if err != nil {
		return nil, err
	}
	if out == nil {
		out = []Action{}
	}
	return out, nil
}

// finishedLogRetention is how long a finished job keeps its whole event log for
// clients that reconnect; later ones get the snapshot and the terminal event.
const finishedLogRetention = 5 * time.Minute

// pruneJobsLocked evicts terminal in-memory jobs older than actionRetention and
// cuts the event log of finished ones to its terminal event. Caller holds m.mu.
func (m *Manager) pruneJobsLocked(now int64) {
	cutoff := now - m.actionRetention.Milliseconds()
	for id, j := range m.jobs {
		if isTerminalState(j.state) && j.finishedAt > 0 && j.finishedAt < cutoff {
			delete(m.jobs, id)
			if m.jobsByAction[j.actionIDValue] == j {
				delete(m.jobsByAction, j.actionIDValue)
			}
		} else if isTerminalState(j.state) && len(j.events) > 1 && j.finishedAt < now-finishedLogRetention.Milliseconds() {
			j.events = append([]logEvent(nil), j.events[len(j.events)-1])
		}
	}
}

// GetJob returns one job view; unknown or evicted jobs return job_lost.
func (m *Manager) GetJob(ctx context.Context, jobID string) (JobView, error) {
	id := strings.TrimSpace(jobID)
	m.mu.Lock()
	defer m.mu.Unlock()
	m.pruneJobsLocked(m.nowMs())
	j := m.jobs[id]
	if j == nil {
		return JobView{}, apperr.New(apperr.CodeJobLost, "job not found", nil)
	}
	return m.jobViewLocked(j), nil
}

// CancelJobsForOwner stops the running jobs of an owner that is gone, so a call
// at the provider is not paid for to its end. The jobs finish as cancelled.
func (m *Manager) CancelJobsForOwner(owner Owner) {
	m.mu.Lock()
	var cancels []context.CancelFunc
	for _, j := range m.jobs {
		if j.state == stateRunning && j.ownerValue == owner {
			m.cancelApplied[j.actionIDValue] = true
			cancels = append(cancels, j.cancel)
		}
	}
	m.mu.Unlock()
	for _, cancel := range cancels {
		cancel()
	}
}

// ActiveJobsForOwner returns the running in-memory job views for owner.
// Queued work is represented by action records (ListActiveActions), never as
// synthetic empty-id job views, so every returned job id is fetchable through
// GetJob and the job events stream.
func (m *Manager) ActiveJobsForOwner(owner Owner) []JobView {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]JobView, 0)
	for _, j := range m.jobs {
		if j.state != stateRunning || j.ownerValue != owner {
			continue
		}
		out = append(out, m.jobViewLocked(j))
	}
	sort.Slice(out, func(i, k int) bool {
		if out[i].CreatedAt != out[k].CreatedAt {
			return out[i].CreatedAt < out[k].CreatedAt
		}
		return out[i].ID < out[k].ID
	})
	return out
}
