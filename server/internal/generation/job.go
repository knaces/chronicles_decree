package generation

// job.go owns the in-memory execution record for one running job, its ordered
// event log, the snapshot rollup, delta coalescing, and terminal settlement.
//
// job field reference (same-package reply pipeline code reads these directly):
//   Immutable after construction:
//     m *Manager; handle *JobHandle
//     id string                  // job id
//     actionIDValue string
//     actionTypeValue string
//     kindValue JobKind
//     ownerValue Owner
//     chatIDValue string
//     requestIDValue string
//     payload map[string]any     // validated action payload copy
//     priority int
//     targetLock TargetLock
//     ctx context.Context        // job context (canceled by cancel action/Close)
//     cancel context.CancelFunc
//   Guarded by j.m.mu:
//     connBucket string          // connection concurrency bucket the job occupies
//     apiID string               // API whose cap the job counts against
//     poolKey string             // provider identity pool the job occupies
//     slotLent bool              // a phase call is using the job's own occupancy
//     state string               // running|done|cancelled|error
//     phase, turnID, imageID string
//     errMsg, errCode string
//     attemptErrors []AttemptError
//     retryAttempt int; retryAfter int64
//     createdAt, startedAt, updatedAt, finishedAt int64
//     events []logEvent; nextSeq, lastSeq, terminalSeq int64
//     terminalEvent string; terminalData []byte
//     wait chan struct{}         // closed and replaced on every event/terminal change
//     stageMap map[string]*stageRollup; stageOrder []string
//     committedMap map[string]EventRow; committedOrder []string
//     artifacts []ArtifactSnapshot; outcome map[string]any
//     pendingDeltas map[string]string; pendingOrder []string; deltaTimer *time.Timer
//     pendingReasoning map[string]string; pendingReasoningOrder []string
//
// Internal method seam used by the reply pipeline:
//   context, emit, emitStageStart, emitStageTerminal, emitCommit, emitDelta,
//   emitReasoning, emitRetract, emitThrottled, emitArtifact, flushDeltas,
//   setPhase, setTurnID, setImageID, setRetry, addAttemptError, actionID,
//   jobID, chatID, owner, kind, actionType, payloadMap, requestID, withJob,
//   jobFromContext.

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"time"
	"unicode/utf8"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/storage"
)

const (
	stateQueued    = "queued"
	stateRunning   = "running"
	stateDone      = "done"
	stateCancelled = "cancelled"
	stateError     = "error"
)

func isTerminalState(state string) bool {
	return state == stateDone || state == stateCancelled || state == stateError
}

func isTerminalStageState(state string) bool {
	return state == "done" || state == "remove" || state == "error"
}

func isTerminalActionState(state string) bool {
	return state == stateDone || state == stateCancelled || state == stateError
}

type logEvent struct {
	seq   int64
	event string
	data  []byte
}

type stageRollup struct {
	stage        string
	state        string
	errMsg       string
	code         string
	deltaSeq     int64
	provisional  string
	reasoningSeq int64
	reasoning    string
	committed    bool // at least one row was committed under the stage
}

type job struct {
	m               *Manager
	handle          *JobHandle
	id              string
	actionIDValue   string
	actionTypeValue string
	kindValue       JobKind
	work            string // guarded by m.mu
	ownerValue      Owner
	chatIDValue     string
	requestIDValue  string
	payload         map[string]any
	priority        int
	targetLock      TargetLock
	ctx             context.Context
	cancel          context.CancelFunc
	holdRelease     func()

	// Guarded by m.mu.
	connBucket            string
	apiID                 string
	poolKey               string
	home                  AdmissionHint // the connection the job was admitted on
	slotLent              bool
	state                 string
	phase                 string
	turnID                string
	imageID               string
	errMsg                string
	errCode               string
	attemptErrors         []AttemptError
	retryAttempt          int
	retryAfter            int64
	createdAt             int64
	startedAt             int64
	updatedAt             int64
	finishedAt            int64
	events                []logEvent
	nextSeq               int64
	lastSeq               int64
	terminalSeq           int64
	terminalEvent         string
	terminalData          []byte
	wait                  chan struct{}
	stageMap              map[string]*stageRollup
	stageOrder            []string
	sentProgress          StageProgress
	imagePercent          int
	imagesAhead           int
	extendRowID           string   // the committed reply a continue extends
	rewriteRowID          string   // the committed party reply that gets a new version
	messageID             string   // the user's message a send wrote
	plannedStages         []string // reserved stages, some of them not announced yet
	committedMap          map[string]EventRow
	committedOrder        []string
	artifacts             []ArtifactSnapshot
	outcome               map[string]any
	pendingDeltas         map[string]string
	pendingOrder          []string
	pendingReasoning      map[string]string
	pendingReasoningOrder []string
	deltaTimer            *time.Timer
}

func newJob(m *Manager, rec *actionRecord, jobID string, now int64) *job {
	jctx, cancel := context.WithCancel(m.ctx)
	payload := cloneMap(rec.Payload)
	j := &job{
		m:               m,
		id:              jobID,
		actionIDValue:   rec.ID,
		actionTypeValue: rec.Type,
		kindValue:       rec.Kind,
		work:            rec.Work,
		ownerValue:      rec.Owner,
		payload:         payload,
		priority:        rec.Priority,
		targetLock:      rec.TargetLock,
		requestIDValue:  rec.RequestID,
		ctx:             jctx,
		cancel:          cancel,
		state:           stateRunning,
		createdAt:       rec.CreatedAt,
		startedAt:       now,
		updatedAt:       now,
		nextSeq:         1,
		wait:            make(chan struct{}),
		stageMap:        make(map[string]*stageRollup),
		committedMap:    make(map[string]EventRow),
	}
	if rec.Owner.Kind == OwnerChat {
		j.chatIDValue = rec.Owner.ID
	}
	j.handle = &JobHandle{job: j}
	return j
}

// JobHandle is the exported executor-safe view of a running job. All methods
// are safe for concurrent use.
type JobHandle struct {
	job *job
}

func (h *JobHandle) ref() *job {
	if h == nil {
		return nil
	}
	return h.job
}

// ID returns the job id.
func (h *JobHandle) ID() string {
	if j := h.ref(); j != nil {
		return j.id
	}
	return ""
}

// ActionID returns the owning action id.
func (h *JobHandle) ActionID() string {
	if j := h.ref(); j != nil {
		return j.actionIDValue
	}
	return ""
}

// ActionType returns the action type string.
func (h *JobHandle) ActionType() string {
	if j := h.ref(); j != nil {
		return j.actionTypeValue
	}
	return ""
}

// Kind returns the job kind.
func (h *JobHandle) Kind() JobKind {
	if j := h.ref(); j != nil {
		return j.kindValue
	}
	return ""
}

// Owner returns the owning action owner.
func (h *JobHandle) Owner() Owner {
	if j := h.ref(); j != nil {
		return j.ownerValue
	}
	return Owner{}
}

// ChatID returns the chat id for chat-owned jobs ("" otherwise).
func (h *JobHandle) ChatID() string {
	if j := h.ref(); j != nil {
		return j.chatIDValue
	}
	return ""
}

// RequestID returns the caller request correlation id.
func (h *JobHandle) RequestID() string {
	if j := h.ref(); j != nil {
		return j.requestIDValue
	}
	return ""
}

// Payload returns a shallow copy of the validated action payload.
func (h *JobHandle) Payload() map[string]any {
	if j := h.ref(); j != nil {
		return cloneMap(j.payload)
	}
	return map[string]any{}
}

// Emit appends a custom or vocabulary event. Unknown event names are allowed;
// known vocabulary events are interpreted by the snapshot rollup.
func (h *JobHandle) Emit(event string, payload any) {
	if j := h.ref(); j != nil {
		j.emit(event, payload)
	}
}

// EmitThrottled emits a throttled retry event and applies pool throttling.
func (h *JobHandle) EmitThrottled(attempt int, retryAfter int64, network bool) {
	if j := h.ref(); j != nil {
		j.emitThrottled(attempt, retryAfter, network)
	}
}

// EmitArtifact emits an artifact event.
func (h *JobHandle) EmitArtifact(kind string, row any) {
	if j := h.ref(); j != nil {
		j.emitArtifact(kind, row)
	}
}

// EmitRow sends a committed row again, after something beside its text changed.
func (h *JobHandle) EmitRow(row chat.Row) {
	if j := h.ref(); j != nil {
		j.emitCommit("", []EventRow{RowToEventRow(row)})
	}
}

// SetPhase updates the job view phase.
func (h *JobHandle) SetPhase(phase string) {
	if j := h.ref(); j != nil {
		j.setPhase(phase)
	}
}

// SetImageProgress streams how far the job's picture is (0 to 1), or how many
// others are made before it.
func (h *JobHandle) SetImageProgress(done float64, ahead int) {
	if j := h.ref(); j != nil {
		j.setImageProgress(done, ahead)
	}
}

// SetTurnID updates the job view turn id.
func (h *JobHandle) SetTurnID(id string) {
	if j := h.ref(); j != nil {
		j.setTurnID(id)
	}
}

// SetImageID updates the job view image id.
func (h *JobHandle) SetImageID(id string) {
	if j := h.ref(); j != nil {
		j.setImageID(id)
	}
}

// SetRetry updates the job view retry fields.
func (h *JobHandle) SetRetry(attempt int, retryAfter int64) {
	if j := h.ref(); j != nil {
		j.setRetry(attempt, retryAfter)
	}
}

// AddAttemptError records one non-fatal stage attempt error on the job view.
func (h *JobHandle) AddAttemptError(stage, code, message string) {
	if j := h.ref(); j != nil {
		j.addAttemptError(stage, code, message)
	}
}

// --- context seam ---

type jobContextKey struct{}

func withJob(ctx context.Context, j *job) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	return context.WithValue(ctx, jobContextKey{}, j)
}

func jobFromContext(ctx context.Context) *job {
	if ctx == nil {
		return nil
	}
	if j, ok := ctx.Value(jobContextKey{}).(*job); ok {
		return j
	}
	return nil
}

// --- internal accessors ---

func (j *job) context() context.Context { return j.ctx }
func (j *job) jobID() string            { return j.id }
func (j *job) actionID() string         { return j.actionIDValue }
func (j *job) chatID() string           { return j.chatIDValue }
func (j *job) payloadMap() map[string]any {
	return cloneMap(j.payload)
}

func cloneMap(m map[string]any) map[string]any {
	out := make(map[string]any, len(m))
	for k, v := range m {
		out[k] = v
	}
	return out
}

// --- notification helpers (caller holds m.mu) ---

func (m *Manager) notifyJobWaitLocked(j *job) {
	if j.wait != nil {
		close(j.wait)
	}
	j.wait = make(chan struct{})
}

func (m *Manager) notifyActionWaitLocked() {
	if m.actionWait != nil {
		close(m.actionWait)
	}
	m.actionWait = make(chan struct{})
}

// --- event log + rollup (caller holds m.mu) ---

func (m *Manager) ensureStageLocked(j *job, stage string) *stageRollup {
	if st := j.stageMap[stage]; st != nil {
		return st
	}
	st := &stageRollup{stage: stage}
	j.stageMap[stage] = st
	j.stageOrder = append(j.stageOrder, stage)
	return st
}

func (m *Manager) upsertCommittedLocked(j *job, row EventRow) {
	if row.ID == "" {
		return
	}
	if _, exists := j.committedMap[row.ID]; !exists {
		j.committedOrder = append(j.committedOrder, row.ID)
	}
	j.committedMap[row.ID] = row
}

func (m *Manager) applyRollupLocked(j *job, event string, data []byte) {
	switch event {
	case "start":
		var p StartPayload
		if json.Unmarshal(data, &p) != nil {
			return
		}
		j.extendRowID, j.rewriteRowID = p.ExtendRowID, p.RewriteRowID
		if p.Operation == "send" {
			j.messageID = p.BoundaryID
		}
		for _, spec := range p.Stages {
			m.ensureStageLocked(j, spec.Stage)
		}
	case "commit":
		var p CommitPayload
		if json.Unmarshal(data, &p) != nil {
			return
		}
		for _, row := range p.Rows {
			m.upsertCommittedLocked(j, row)
		}
		if p.Stage != "" {
			st := m.ensureStageLocked(j, p.Stage)
			st.provisional = ""
			st.reasoning = ""
			st.committed = st.committed || len(p.Rows) > 0
		}
	case "delta":
		var p DeltaPayload
		if json.Unmarshal(data, &p) != nil {
			return
		}
		st := m.ensureStageLocked(j, p.Stage)
		if p.Sequence > st.deltaSeq {
			st.deltaSeq = p.Sequence
		}
		st.provisional += p.Text
	case "reasoning":
		var p ReasoningPayload
		if json.Unmarshal(data, &p) != nil {
			return
		}
		st := m.ensureStageLocked(j, p.Stage)
		if p.Sequence > st.reasoningSeq {
			st.reasoningSeq = p.Sequence
		}
		st.reasoning += p.Text
	case "retract":
		var p RetractPayload
		if json.Unmarshal(data, &p) != nil {
			return
		}
		st := m.ensureStageLocked(j, p.Stage)
		remove := p.Runes
		if remove < 0 {
			remove = 0
		}
		runes := []rune(st.provisional)
		if remove > len(runes) {
			remove = len(runes)
		}
		st.provisional = string(runes[:len(runes)-remove])
	case "stage":
		var p StagePayload
		if json.Unmarshal(data, &p) != nil {
			return
		}
		st := m.ensureStageLocked(j, p.Stage)
		st.state = p.State
		if p.State == "error" {
			st.errMsg = p.Error
			st.code = p.Code
		} else {
			st.errMsg = ""
			st.code = ""
		}
		if isTerminalStageState(p.State) {
			st.provisional = ""
			st.reasoning = ""
		}
	case "artifact":
		var p ArtifactPayload
		if json.Unmarshal(data, &p) != nil {
			return
		}
		j.artifacts = append(j.artifacts, ArtifactSnapshot{Kind: p.Kind, Row: p.Row})
	case "throttled", "snapshot", "job_done", "cancelled", "error":
		// No rollup beyond the job view fields updated by the caller.
	}
}

func (m *Manager) appendEventLocked(j *job, event string, data []byte, applyRollup bool, now int64) int64 {
	seq := j.nextSeq
	if seq <= 0 {
		seq = 1
	}
	j.nextSeq = seq + 1
	j.lastSeq = seq
	cp := append([]byte(nil), data...)
	j.events = append(j.events, logEvent{seq: seq, event: event, data: cp})
	capN := m.eventLogCap
	if capN < 1 {
		capN = 1
	}
	if len(j.events) > capN {
		j.events = append([]logEvent(nil), j.events[len(j.events)-capN:]...)
	}
	j.updatedAt = now
	switch event {
	case "delta", "reasoning", "commit", "artifact":
		// Output arrived, so the retry it waited for is over.
		j.retryAttempt, j.retryAfter = 0, 0
	}
	if applyRollup {
		m.applyRollupLocked(j, event, cp)
	}
	m.notifyJobWaitLocked(j)
	switch event {
	case "start", "stage", "commit":
		m.publishProgressLocked(j, now)
	}
	return seq
}

func (j *job) progressLocked() StageProgress {
	p := StageProgress{StagesTotal: len(j.stageOrder), ImagePercent: j.imagePercent, ImagesAhead: j.imagesAhead}
	for _, stage := range j.plannedStages {
		if j.stageMap[stage] == nil {
			p.StagesTotal++
		}
	}
	for _, st := range j.stageMap {
		if st.committed {
			p.StagesCommitted++
		}
	}
	return p
}

// publishProgressLocked streams the stage counts when they changed. A job with
// one reply has no progress to show.
func (m *Manager) publishProgressLocked(j *job, now int64) {
	p := j.progressLocked()
	if p.StagesTotal < 2 && p.ImagePercent == 0 && p.ImagesAhead == j.sentProgress.ImagesAhead || p == j.sentProgress {
		return
	}
	data, err := json.Marshal(p)
	if err != nil {
		return
	}
	j.sentProgress = p
	m.appendEventLocked(j, "progress", data, false, now)
}

func (m *Manager) flushDeltasLocked(j *job, now int64) {
	if j.deltaTimer != nil {
		j.deltaTimer.Stop()
		j.deltaTimer = nil
	}
	if len(j.pendingReasoning) > 0 {
		order := j.pendingReasoningOrder
		pending := j.pendingReasoning
		j.pendingReasoning = nil
		j.pendingReasoningOrder = nil
		for _, stage := range order {
			text := pending[stage]
			if text == "" {
				continue
			}
			m.appendReasoningLocked(j, stage, text, now)
		}
	}
	if len(j.pendingDeltas) == 0 {
		return
	}
	order := j.pendingOrder
	pending := j.pendingDeltas
	j.pendingDeltas = nil
	j.pendingOrder = nil
	for _, stage := range order {
		text := pending[stage]
		if text == "" {
			continue
		}
		m.appendDeltaLocked(j, stage, text, now)
	}
}

func (m *Manager) appendDeltaLocked(j *job, stage, text string, now int64) {
	if text == "" {
		return
	}
	seq := int64(1)
	if st := j.stageMap[stage]; st != nil {
		seq = st.deltaSeq + 1
	}
	data, err := json.Marshal(DeltaPayload{Stage: stage, Sequence: seq, Text: text})
	if err != nil {
		return
	}
	m.appendEventLocked(j, "delta", data, true, now)
}

func (m *Manager) appendReasoningLocked(j *job, stage, text string, now int64) {
	if text == "" {
		return
	}
	seq := int64(1)
	if st := j.stageMap[stage]; st != nil {
		seq = st.reasoningSeq + 1
	}
	data, err := json.Marshal(ReasoningPayload{Stage: stage, Sequence: seq, Text: text})
	if err != nil {
		return
	}
	m.appendEventLocked(j, "reasoning", data, true, now)
}

func (m *Manager) flushJobDeltas(j *job) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if j.deltaTimer != nil {
		j.deltaTimer.Stop()
		j.deltaTimer = nil
	}
	if j.state != stateRunning {
		return
	}
	m.flushDeltasLocked(j, m.nowMs())
}

// --- internal emit seam ---

func (j *job) emit(event string, payload any) {
	m := j.m
	data, err := json.Marshal(payload)
	if err != nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if j.state != stateRunning {
		return
	}
	now := m.nowMs()
	m.flushDeltasLocked(j, now)
	m.appendEventLocked(j, event, data, true, now)
}

func (j *job) emitStageStart(stage string) {
	j.emit("stage", StagePayload{Stage: stage, State: "start"})
}

func (j *job) emitStageTerminal(stage, state, code, message string) {
	j.emit("stage", StagePayload{Stage: stage, State: state, Error: message, Code: code})
}

func (j *job) emitCommit(stage string, rows []EventRow) {
	cp := append([]EventRow(nil), rows...)
	if cp == nil {
		cp = []EventRow{}
	}
	j.emit("commit", CommitPayload{Rows: cp, Stage: stage})
}

func (j *job) emitDelta(stage, text string) {
	if text == "" {
		return
	}
	m := j.m
	m.mu.Lock()
	defer m.mu.Unlock()
	if j.state != stateRunning {
		return
	}
	now := m.nowMs()
	if m.deltaFlushInterval <= 0 {
		m.appendDeltaLocked(j, stage, text, now)
		return
	}
	if j.pendingDeltas == nil {
		j.pendingDeltas = make(map[string]string)
	}
	if _, ok := j.pendingDeltas[stage]; !ok {
		j.pendingOrder = append(j.pendingOrder, stage)
	}
	j.pendingDeltas[stage] += text
	if j.deltaTimer == nil {
		j.deltaTimer = time.AfterFunc(m.deltaFlushInterval, func() { m.flushJobDeltas(j) })
	}
}

func (j *job) emitReasoning(stage, text string) {
	if text == "" {
		return
	}
	m := j.m
	m.mu.Lock()
	defer m.mu.Unlock()
	if j.state != stateRunning {
		return
	}
	now := m.nowMs()
	if m.deltaFlushInterval <= 0 {
		m.appendReasoningLocked(j, stage, text, now)
		return
	}
	if j.pendingReasoning == nil {
		j.pendingReasoning = make(map[string]string)
	}
	if _, ok := j.pendingReasoning[stage]; !ok {
		j.pendingReasoningOrder = append(j.pendingReasoningOrder, stage)
	}
	j.pendingReasoning[stage] += text
	if j.deltaTimer == nil {
		j.deltaTimer = time.AfterFunc(m.deltaFlushInterval, func() { m.flushJobDeltas(j) })
	}
}

func (j *job) emitRetract(stage string, runes int) {
	if runes <= 0 {
		return
	}
	m := j.m
	m.mu.Lock()
	defer m.mu.Unlock()
	if j.state != stateRunning {
		return
	}
	now := m.nowMs()
	m.flushDeltasLocked(j, now)
	st := j.stageMap[stage]
	actual := runes
	if st != nil {
		available := utf8.RuneCountInString(st.provisional)
		if actual > available {
			actual = available
		}
	} else {
		actual = 0
	}
	if actual <= 0 {
		return
	}
	data, err := json.Marshal(RetractPayload{Stage: stage, Runes: actual})
	if err != nil {
		return
	}
	m.appendEventLocked(j, "retract", data, true, now)
}

// emitThrottled records the throttled job retry fields and appends the event.
// Pool throttle accounting is owned by the caller's shared pre-delta helper
// (NoteThrottle once per throttle), never by the event sink.
func (j *job) emitThrottled(attempt int, retryAfter int64, network bool) {
	m := j.m
	m.mu.Lock()
	if j.state != stateRunning {
		m.mu.Unlock()
		return
	}
	now := m.nowMs()
	m.flushDeltasLocked(j, now)
	j.retryAttempt = attempt
	j.retryAfter = retryAfter
	data, err := json.Marshal(ThrottledPayload{JobID: j.id, Attempt: attempt, RetryAfter: retryAfter, Network: network})
	if err != nil {
		m.mu.Unlock()
		return
	}
	m.appendEventLocked(j, "throttled", data, true, now)
	m.mu.Unlock()
}

func (j *job) emitArtifact(kind string, row any) {
	j.emit("artifact", ArtifactPayload{Kind: kind, Row: row})
}

func (j *job) flushDeltas() {
	m := j.m
	m.mu.Lock()
	defer m.mu.Unlock()
	if j.state != stateRunning {
		return
	}
	m.flushDeltasLocked(j, m.nowMs())
}

func (j *job) setPhase(p string) {
	m := j.m
	m.mu.Lock()
	defer m.mu.Unlock()
	if j.state != stateRunning {
		return
	}
	j.phase = p
	j.updatedAt = m.nowMs()
}

func (j *job) setImageProgress(done float64, ahead int) {
	m := j.m
	m.mu.Lock()
	defer m.mu.Unlock()
	if j.state != stateRunning {
		return
	}
	// In steps of five, so that a picture with many steps does not fill the
	// job's event log.
	j.imagePercent, j.imagesAhead = int(done*20)*5, ahead
	j.updatedAt = m.nowMs()
	m.publishProgressLocked(j, j.updatedAt)
}

func (j *job) setWork(work string) {
	j.m.mu.Lock()
	defer j.m.mu.Unlock()
	j.work = work
}

// emitStart announces the job's work, naming what it does.
func (j *job) emitStart(p StartPayload) {
	j.m.mu.Lock()
	p.Work = j.work
	j.m.mu.Unlock()
	j.emit("start", p)
}

func (j *job) setTurnID(id string) {
	m := j.m
	m.mu.Lock()
	defer m.mu.Unlock()
	if j.state != stateRunning {
		return
	}
	j.turnID = id
	j.updatedAt = m.nowMs()
}

func (j *job) setImageID(id string) {
	m := j.m
	m.mu.Lock()
	defer m.mu.Unlock()
	if j.state != stateRunning {
		return
	}
	j.imageID = id
	j.updatedAt = m.nowMs()
}

func (j *job) setRetry(attempt int, retryAfter int64) {
	m := j.m
	m.mu.Lock()
	defer m.mu.Unlock()
	if j.state != stateRunning {
		return
	}
	j.retryAttempt = attempt
	j.retryAfter = retryAfter
	j.updatedAt = m.nowMs()
}

// planStages records the stages a phase is about to run, so progress counts
// include those that still wait for their turn.
func (j *job) planStages(stages []string) {
	j.m.mu.Lock()
	defer j.m.mu.Unlock()
	if j.state != stateRunning {
		return
	}
	j.plannedStages = stages
	now := j.m.nowMs()
	j.updatedAt = now
	j.m.flushDeltasLocked(j, now)
	j.m.publishProgressLocked(j, now)
}

func (j *job) addAttemptError(stage, code, message string) {
	m := j.m
	m.mu.Lock()
	defer m.mu.Unlock()
	if j.state != stateRunning {
		return
	}
	j.attemptErrors = append(j.attemptErrors, AttemptError{Stage: stage, Code: code, Message: message})
	j.updatedAt = m.nowMs()
}

// --- snapshot + view (caller holds m.mu) ---

func (m *Manager) buildSnapshotLocked(j *job) SnapshotPayload {
	sp := SnapshotPayload{
		JobID:   j.id,
		State:   j.state,
		LastSeq: j.lastSeq,
		Stages:  make([]StageSnapshot, 0, len(j.stageOrder)),

		StageProgress: j.progressLocked(),
		ExtendRowID:   j.extendRowID,
		RewriteRowID:  j.rewriteRowID,
		MessageID:     j.messageID,
	}
	for _, name := range j.stageOrder {
		st := j.stageMap[name]
		if st == nil {
			continue
		}
		sp.Stages = append(sp.Stages, StageSnapshot{
			Stage: st.stage,
			State: st.state,
			Error: st.errMsg,
			Code:  st.code,
		})
		// Terminal stages and terminal jobs never expose provisional text or
		// reasoning in a snapshot (mirrors the rollup clear and client reducer).
		if !isTerminalState(j.state) && !isTerminalStageState(st.state) {
			if st.provisional != "" {
				if sp.Provisional == nil {
					sp.Provisional = make(map[string]string)
				}
				sp.Provisional[st.stage] = st.provisional
			}
			if st.reasoning != "" {
				if sp.Reasoning == nil {
					sp.Reasoning = make(map[string]string)
				}
				sp.Reasoning[st.stage] = st.reasoning
			}
		}
	}
	if len(j.committedOrder) > 0 {
		sp.CommittedRows = make([]EventRow, 0, len(j.committedOrder))
		for _, id := range j.committedOrder {
			if row, ok := j.committedMap[id]; ok {
				sp.CommittedRows = append(sp.CommittedRows, row)
			}
		}
	}
	if len(j.artifacts) > 0 {
		sp.Artifacts = append([]ArtifactSnapshot(nil), j.artifacts...)
	}
	if len(j.outcome) > 0 {
		sp.Outcome = cloneMap(j.outcome)
	}
	sp.Error = j.errMsg
	sp.Code = j.errCode
	return sp
}

func (m *Manager) snapshotEventLocked(j *job) (int64, []byte) {
	payload := m.buildSnapshotLocked(j)
	data, _ := json.Marshal(payload)
	return j.lastSeq, data
}

func (m *Manager) jobViewLocked(j *job) JobView {
	v := JobView{
		ID:           j.id,
		ActionID:     j.actionIDValue,
		Kind:         j.kindValue,
		Work:         j.work,
		Priority:     j.priority,
		State:        j.state,
		Phase:        j.phase,
		Owner:        j.ownerValue,
		ChatID:       j.chatIDValue,
		TurnID:       j.turnID,
		ImageID:      j.imageID,
		RequestID:    j.requestIDValue,
		Error:        j.errMsg,
		Code:         j.errCode,
		RetryAttempt: j.retryAttempt,
		RetryAfter:   j.retryAfter,
		TargetLock:   j.targetLock,
		CreatedAt:    j.createdAt,
		StartedAt:    j.startedAt,
		UpdatedAt:    j.updatedAt,
		FinishedAt:   j.finishedAt,
	}
	v.StageProgress = j.progressLocked()
	if len(j.attemptErrors) > 0 {
		v.AttemptErrors = append([]AttemptError(nil), j.attemptErrors...)
	}
	return v
}

// --- execution + terminal settlement ---

func (m *Manager) executeJob(j *job, rec actionRecord) {
	defer m.wg.Done()
	if j.holdRelease != nil {
		defer j.holdRelease()
	}
	var res jobResult
	if rec.TextAction {
		if m.opts.TextRun != nil {
			out, err := m.opts.TextRun(j.context(), j.handle)
			res = jobResult{Outcome: out, Err: err}
		} else {
			res = m.runReplyJob(j, rec)
		}
	} else {
		m.mu.Lock()
		exec := m.executors[rec.Kind]
		m.mu.Unlock()
		if exec == nil {
			res = jobResult{Err: apperr.NotConfigured("no executor registered for job kind " + string(rec.Kind))}
		} else {
			start := StartPayload{
				JobID:     j.id,
				ActionID:  j.actionIDValue,
				ChatID:    j.chatIDValue,
				Operation: string(j.kindValue),
				Stages:    []StageSpec{},
			}
			if j.kindValue == KindReword {
				start.RewriteRowID = rec.TargetLock.Turn
			}
			j.emitStart(start)
			out, err := exec.Run(j.context(), j.handle)
			res = jobResult{Outcome: out, Err: err}
		}
	}
	// Capture whether cancellation was observed before execution returned. A
	// cancel applied afterwards (for example while finishJob waits on opMu)
	// must not relabel a successfully completed job as cancelled.
	if !res.Canceled && res.Err == nil && j.context().Err() != nil {
		res.Canceled = true
	}
	m.mu.Lock()
	hook := m.beforeFinishHook
	m.mu.Unlock()
	if hook != nil {
		hook()
	}
	m.finishJob(j, res)
}

func (m *Manager) finishJob(j *job, res jobResult) {
	m.opMu.Lock()
	defer m.opMu.Unlock()

	m.mu.Lock()
	ownAttempts := append([]AttemptError(nil), j.attemptErrors...)
	rec := m.actions[j.actionIDValue]
	now := m.nowMs()
	m.mu.Unlock()

	// Reconcile the terminal outcome with the winning transactional state: a
	// job whose work completed successfully (no error and not reported
	// canceled) stays done even if a cancel action set cancelApplied while
	// finishJob waited for opMu. Only a result that observed cancellation or
	// failed with context.Canceled becomes cancelled.
	canceled := res.Canceled || errors.Is(res.Err, context.Canceled)

	attemptErrors := append([]AttemptError(nil), ownAttempts...)
	if len(res.AttemptErrors) > 0 {
		attemptErrors = append(attemptErrors, res.AttemptErrors...)
	}

	terminalState := stateDone
	terminalEvent := "job_done"
	outcome := cloneNonNilMap(res.Outcome)
	errMsg := ""
	errCode := ""
	var terminalData []byte

	if canceled {
		terminalState = stateCancelled
		terminalEvent = "cancelled"
		terminalData, _ = json.Marshal(CancelledPayload{JobID: j.id})
	} else if res.Err != nil {
		terminalState = stateError
		terminalEvent = "error"
		ae, ok := apperr.From(res.Err)
		if !ok {
			ae = apperr.Internal(res.Err)
		}
		errMsg = ae.Message
		if errMsg == "" {
			errMsg = ae.Error()
		}
		errCode = string(ae.Code)
		outcome = map[string]any{"code": errCode, "error": errMsg}
		if len(ae.Details) > 0 {
			outcome["details"] = ae.Details
		}
		if len(attemptErrors) > 0 {
			outcome["attempt_errors"] = attemptErrors
		}
		terminalData, _ = json.Marshal(ErrorPayload{JobID: j.id, Error: errMsg, Code: errCode, Details: ae.Details})
	} else {
		if len(attemptErrors) > 0 {
			outcome["attempt_errors"] = attemptErrors
		}
		terminalData, _ = json.Marshal(JobDonePayload{JobID: j.id, Outcome: outcome})
	}

	m.mu.Lock()
	if j.messageID != "" {
		// Kept with the action: a later replay has no job to ask whether a
		// failed or stopped send left its message in the chat.
		outcome[outcomeMessageID] = j.messageID
	}
	m.mu.Unlock()

	// Durable terminal action update before memory/event finalization.
	outcomeJSON, _ := marshalOutcomeJSON(outcome)
	persistFailed := false
	if rec != nil {
		if !m.persistTerminalAction(j.ownerValue, j.actionIDValue, rec.Revision, terminalState, outcomeJSON, now) {
			// Deterministic reconciliation: never report job_done/cancelled in
			// memory while the durable action row failed to terminalize. Memory
			// terminal state is error internal now; the durable row stays
			// non-terminal only until the owner is next used, when
			// reconciliation marks it job_lost.
			persistFailed = true
			terminalState = stateError
			terminalEvent = "error"
			errMsg = "generation: persist action terminal state failed"
			errCode = string(apperr.CodeInternal)
			outcome = map[string]any{"code": errCode, "error": errMsg}
			if len(attemptErrors) > 0 {
				outcome["attempt_errors"] = attemptErrors
			}
			terminalData, _ = json.Marshal(ErrorPayload{JobID: j.id, Error: errMsg, Code: errCode})
		}
	}

	m.mu.Lock()
	m.flushDeltasLocked(j, now)
	if rec != nil {
		rec.State = terminalState
		rec.Outcome = outcome
		rec.UpdatedAt = now
		rec.TerminalAt = now
		rec.Revision++
	}
	delete(m.actions, j.actionIDValue)
	delete(m.cancelApplied, j.actionIDValue)
	if persistFailed {
		delete(m.ownersReconciled, ownerKey(j.ownerValue))
	}
	if j.ownerValue.Kind == OwnerChat {
		m.decrementChatActiveLocked(j.ownerValue)
	}
	j.outcome = cloneNonNilMap(outcome)
	j.errMsg = errMsg
	j.errCode = errCode
	j.attemptErrors = append([]AttemptError(nil), attemptErrors...)
	j.updatedAt = now
	j.finishedAt = now
	// Append the terminal event while state is still running; late emits are
	// ignored once state flips below.
	seq := m.appendEventLocked(j, terminalEvent, terminalData, true, now)
	j.terminalSeq = seq
	j.terminalEvent = terminalEvent
	j.terminalData = append([]byte(nil), terminalData...)
	j.state = terminalState
	if j.deltaTimer != nil {
		j.deltaTimer.Stop()
		j.deltaTimer = nil
	}
	j.cancel()
	m.pruneJobsLocked(now)
	m.notifyActionWaitLocked()
	m.notifyCapacityLocked()
	poolKey := j.poolKey
	m.mu.Unlock()

	// Release the chat live action only after the durable terminal action write
	// and terminal event/state are published; the scheduler (still under
	// opMu) starts any queued successor after this release.
	if m.chat != nil && j.ownerValue.Kind == OwnerChat && j.chatIDValue != "" {
		m.chat.ReleaseLiveAction(j.chatIDValue, j.actionIDValue)
	}
	settings, err := m.currentProfileSettings(context.Background())
	if err != nil {
		settings = defaultProfileSettings()
	}
	if poolKey != "" {
		m.mu.Lock()
		m.poolReleaseLocked(poolKey, settings, now, terminalState == stateDone)
		m.mu.Unlock()
	}
	m.scheduleLocked(context.Background())
	m.wake()
}

// persistTerminalAction writes the durable terminal action state with bounded
// retries. It reports false when the terminal state could not be persisted: a
// persistent write error, or a CAS miss while the row still exists
// non-terminal (caller then reconciles memory to error). A CAS miss because the
// row was removed (profile reset/entity delete/chat delete) is benign and
// reports true.
func (m *Manager) persistTerminalAction(owner Owner, actionID string, revision int64, state, outcomeJSON string, now int64) bool {
	const attempts = 3
	var lastErr error
	for attempt := 0; attempt < attempts; attempt++ {
		var matched bool
		if m.terminalWriteHook != nil {
			matched, lastErr = m.terminalWriteHook(context.Background(), owner, actionID, revision, state, outcomeJSON, now)
		} else {
			lastErr = m.ownerWrite(context.Background(), owner, func(tx storage.Tx) error {
				ok, err := markActionTerminalTx(context.Background(), tx, owner, actionID, revision, state, outcomeJSON, now)
				matched = ok
				return err
			})
		}
		if lastErr == nil {
			if matched {
				return true
			}
			return !m.actionRowExistsNonTerminal(owner, actionID)
		}
		if apperr.Is(lastErr, apperr.CodeNotFound) {
			return true // the chat was deleted, and its actions with it
		}
	}
	log.Printf("generation: persist terminal action %s after %d attempts: %v", actionID, attempts, lastErr)
	return false
}

func (m *Manager) actionRowExistsNonTerminal(owner Owner, actionID string) bool {
	exists := false
	err := m.ownerRead(context.Background(), owner, func(tx storage.Tx) error {
		act, err := getActionByIDTx(context.Background(), tx, owner, actionID)
		if err != nil {
			return err
		}
		if act != nil && !isTerminalActionState(act.State) {
			exists = true
		}
		return nil
	})
	if err != nil {
		log.Printf("generation: read terminal action %s after CAS miss: %v", actionID, err)
		return true
	}
	return exists
}

func cloneNonNilMap(m map[string]any) map[string]any {
	if m == nil {
		return map[string]any{}
	}
	out := make(map[string]any, len(m))
	for k, v := range m {
		out[k] = v
	}
	return out
}
