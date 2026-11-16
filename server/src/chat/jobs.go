package chat

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
)

// JobState is the lifecycle of one generation job.
type JobState string

const (
	JobQueued    JobState = "queued"
	JobRunning   JobState = "running"
	JobDone      JobState = "done"
	JobError     JobState = "error"
	JobCancelled JobState = "cancelled"
)

// Job priorities. Text (reply/regenerate/party) is highest; TTS is
// reserved; image is lowest and may be delayed by text.
const (
	PriorityImage = 0
	PriorityTTS   = 1
	PriorityText  = 2
)

// Operation types used by target locks and adaptive pools.
const (
	OpChat  = "chat"
	OpImage = "image"
	OpTTS   = "tts"
)

var (
	// ErrQueueFull reports a full global/per-chat generation queue.
	ErrQueueFull = apperr.ErrQueueFull
	// ErrJobNotFound reports an unknown job id.
	ErrJobNotFound = apperr.ErrJobNotFound
)

// QueueFullError carries which limit rejected the submission.
type QueueFullError struct {
	Limit      string
	RetryAfter time.Duration
}

func (e *QueueFullError) Error() string {
	return fmt.Sprintf("%s: %s", ErrQueueFull.Error(), e.Limit)
}
func (e *QueueFullError) Unwrap() error { return ErrQueueFull }

// LimitInfo exposes the rejecting limit to the transport layer without
// it depending on the concrete error type.
func (e *QueueFullError) LimitInfo() (string, time.Duration) {
	return e.Limit, e.RetryAfter
}

// JobView is the JSON-facing job state.
type JobView struct {
	ID           string   `json:"id"`
	ChatID       int64    `json:"chat_id"`
	Member       int64    `json:"member"`
	TurnID       int64    `json:"turn_id,omitempty"`
	DraftKey     string   `json:"draft_key,omitempty"`
	Kind         string   `json:"kind"`
	Operation    string   `json:"operation"`
	State        JobState `json:"state"`
	Phase        string   `json:"phase"`
	Priority     int      `json:"priority"`
	QueuePos     int      `json:"queue_position,omitempty"`
	Prompt       string   `json:"prompt_text,omitempty"`
	Attempt      int      `json:"attempt,omitempty"`
	MaxAttempts  int      `json:"max_attempts,omitempty"`
	RetryAfter   int64    `json:"retry_after,omitempty"`
	NetworkIssue bool     `json:"network_issue,omitempty"`
	CreatedAt    int64    `json:"created_at"`
	StartedAt    int64    `json:"started_at,omitempty"`
	FinishedAt   int64    `json:"finished_at,omitempty"`
	Error        string   `json:"error,omitempty"`
}

type targetKey struct {
	ChatID   int64
	Member   int64
	TurnID   int64
	DraftKey string
	Type     string
}

type generationConfig struct {
	GlobalQueueMax  int
	PerChatQueueMax int
	AdaptiveEnabled bool
	MinConcurrency  int
	PoolMax         int
	IncrementTimer  time.Duration
	InitialCooldown time.Duration
	MaxCooldown     time.Duration
	MaxRetryWait    time.Duration
	MaxAttempts     int
}

func defaultGenerationConfig() generationConfig {
	return generationConfig{
		GlobalQueueMax: 32, PerChatQueueMax: 32,
		AdaptiveEnabled: true, MinConcurrency: 1, PoolMax: 32,
		IncrementTimer:  60 * time.Second,
		InitialCooldown: 5 * time.Second,
		MaxCooldown:     60 * time.Second,
		MaxRetryWait:    60 * time.Second,
		MaxAttempts:     5,
	}
}

// Job is one in-memory generation request.
type Job struct {
	ID         string
	RequestID  string
	ChatID     int64
	Member     int64
	TurnID     int64
	DraftKey   string
	Kind       string // reply | regenerate | image
	Operation  string
	Priority   int
	Prompt     string
	State      JobState
	Phase      string
	QueuePos   int
	Attempt    int
	CreatedAt  time.Time
	StartedAt  time.Time
	FinishedAt time.Time
	Err        error

	ctx     context.Context
	cancel  context.CancelFunc
	done    chan struct{}
	gen     *generation
	pool    PoolKey
	apiID   int64
	connID  int64
	apiCap  int
	connCap int

	target    targetKey
	buffers   map[int64]string
	reasoning map[int64]string
	swipe     *SwipeInfo
	held      bool
	callHeld  bool
	heldPool  PoolKey
	heldAPI   int64
	heldConn  int64
	ImageID   int64
}

// JobManager owns generation jobs, scheduling, adaptive pools, and events.
type JobManager struct {
	m *Manager

	mu          sync.Mutex
	jobs        map[string]*Job
	byChat      map[int64][]*Job
	pending     []*Job
	targets     map[targetKey]string
	apiActive   map[int64]int
	connActive  map[int64]int
	pools       map[PoolKey]*adaptivePool
	requests    map[string]string // (chat/requestID) -> jobID
	requestedAt map[string]time.Time

	// Event log/subscribers are guarded by evMu.
	evMu sync.Mutex
	logs map[int64]*jobLog
	subs map[int64]map[chan JobEvent]struct{}

	wake chan struct{}
	stop chan struct{}
	now  func() time.Time

	// runners maps job kinds to their execution path. New media systems
	// (tts, asr) register a runner instead of adding switch cases.
	runners map[string]jobRunner

	stopOnce    sync.Once
	maxRetained int
	requestTTL  time.Duration
}

// Job kinds. Kind selects the runner and target-lock type.
const (
	JobKindReply           = "reply"
	JobKindRegenerate      = "regenerate"
	JobKindRegenerateDraft = "regenerate_draft"
	JobKindContinue        = "continue"
	JobKindImage           = "image"
)

// jobRunner is one kind's execution path plus optional terminal hooks
// (image rows need status updates on cancel/error).
type jobRunner struct {
	run       func(ctx context.Context, job *Job) error
	cancelled func(job *Job)
	failed    func(job *Job, err error)
}

const (
	jobEventLimit = 2000
	// defaultJobRetention keeps the newest finished job views per chat
	// for the UI; older ones are pruned to bound memory.
	defaultJobRetention = 50
	// defaultRequestTTL bounds request-id dedupe entries.
	defaultRequestTTL = 10 * time.Minute
)

func newJobManager(m *Manager) *JobManager {
	jm := &JobManager{
		m:           m,
		jobs:        map[string]*Job{},
		byChat:      map[int64][]*Job{},
		targets:     map[targetKey]string{},
		apiActive:   map[int64]int{},
		connActive:  map[int64]int{},
		pools:       map[PoolKey]*adaptivePool{},
		requests:    map[string]string{},
		requestedAt: map[string]time.Time{},
		logs:        map[int64]*jobLog{},
		subs:        map[int64]map[chan JobEvent]struct{}{},
		wake:        make(chan struct{}, 1),
		stop:        make(chan struct{}),
		now:         time.Now,
		maxRetained: defaultJobRetention,
		requestTTL:  defaultRequestTTL,
	}
	if m != nil && m.now != nil {
		jm.now = m.now
	}
	jm.registerRunners()
	go jm.ticker()
	return jm
}

// registerRunners wires the kind → runner table. Runners are closures so
// they can use the job-scoped emit callback.
func (jm *JobManager) registerRunners() {
	jm.runners = map[string]jobRunner{
		JobKindReply: {run: jm.runReplyJob},
		JobKindRegenerate: {run: func(ctx context.Context, job *Job) error {
			return jm.m.RegenerateTurn(ctx, job.ChatID, job.TurnID, jm.emitFn(job))
		}},
		JobKindRegenerateDraft: {run: func(ctx context.Context, job *Job) error {
			return jm.m.RegenerateDraft(ctx, job.ChatID, job.DraftKey, jm.emitFn(job))
		}},
		JobKindContinue: {run: func(ctx context.Context, job *Job) error {
			return jm.m.Continue(ctx, job.ChatID, job.TurnID, jm.emitFn(job))
		}},
		JobKindImage: {
			run:       func(ctx context.Context, job *Job) error { return jm.m.runImageJob(ctx, job) },
			cancelled: func(job *Job) { jm.m.setImageStatus(job, "cancelled", "") },
			failed:    func(job *Job, err error) { jm.m.setImageStatus(job, "error", err.Error()) },
		},
	}
}

// emitFn adapts the job's reply events to the Reply pipeline callback.
func (jm *JobManager) emitFn(job *Job) func(ReplyEvent) error {
	return func(ev ReplyEvent) error {
		jm.emitReply(job, ev)
		return nil
	}
}

func (jm *JobManager) runReplyJob(ctx context.Context, job *Job) error {
	return jm.m.Reply(ctx, job.ChatID, job.Prompt, jm.emitFn(job))
}

func (jm *JobManager) ticker() {
	t := time.NewTicker(time.Second)
	defer t.Stop()
	for {
		select {
		case <-t.C:
			jm.tick()
		case <-jm.stop:
			return
		}
	}
}

func (jm *JobManager) tick() {
	now := jm.now()
	jm.mu.Lock()
	for _, pool := range jm.pools {
		if _, ok := jm.pools[pool.Key]; !ok {
			continue
		}
		if pool.SuccessPending && !now.Before(pool.IncrementNotBefore) {
			if pool.Memory < pool.Max {
				pool.Memory++
				pool.SuccessPending = false
				pool.IncrementNotBefore = now.Add(jm.genCfgLocked().IncrementTimer)
			} else {
				pool.SuccessPending = false
			}
		}
	}
	jm.pruneRequestsLocked(now)
	jm.mu.Unlock()
	jm.reconcile()
}

// Context key for the active job.
type jobContextKey struct{}

func jobFromContext(ctx context.Context) *Job {
	job, _ := ctx.Value(jobContextKey{}).(*Job)
	return job
}

// --- Submission ---

// JobView returns the JSON-facing view of a submitted job.
func (m *Manager) JobView(job *Job) JobView { return m.jobs.view(job) }

func (m *Manager) StartReply(ctx context.Context, chatID int64, text, requestID string) (*Job, error) {
	return m.jobs.submit(ctx, chatID, JobKindReply, 0, 0, "", text, requestID)
}

// StartRegenerate enqueues a regenerate job for a committed turn.
func (m *Manager) StartRegenerate(ctx context.Context, chatID, turnID int64, requestID string) (*Job, error) {
	turn, err := m.store.ChatTurnByID(ctx, chatID, turnID)
	if err != nil {
		return nil, err
	}
	member := int64(0)
	if turn.Meta.OwnerKind == "party" {
		member = turn.Meta.OwnerMember
	}
	return m.jobs.submit(ctx, chatID, JobKindRegenerate, member, turnID, "", "", requestID)
}

// StartContinue enqueues a continue job (new message after the tail).
func (m *Manager) StartContinue(ctx context.Context, chatID, turnID int64, requestID string) (*Job, error) {
	tail, err := m.tailTurn(ctx, chatID)
	if err != nil {
		return nil, err
	}
	if tail.Role != "assistant" {
		return nil, fmt.Errorf("%w: the newest turn is not an assistant reply", apperr.ErrValidation)
	}
	if turnID > 0 && tail.ID != turnID {
		return nil, fmt.Errorf("%w: only the newest turn can be continued", apperr.ErrValidation)
	}
	return m.jobs.submit(ctx, chatID, JobKindContinue, 0, tail.ID, "", "", requestID)
}

// StartRegenerateDraft enqueues a regenerate job for an active draft.
func (m *Manager) StartRegenerateDraft(ctx context.Context, chatID int64, key, requestID string) (*Job, error) {
	draft, ok := m.DraftView(ctx, chatID, key)
	if !ok {
		return nil, fmt.Errorf("chat: draft not found")
	}
	member := int64(0)
	if draft.OwnerKind == "party" {
		member = draft.OwnerMember
	}
	return m.jobs.submit(ctx, chatID, JobKindRegenerateDraft, member, 0, key, "", requestID)
}

func (jm *JobManager) submit(ctx context.Context, chatID int64, kind string, member, turnID int64, draftKey, text, requestID string) (*Job, error) {
	if member < 0 {
		return nil, fmt.Errorf("%w: member must be >= 0", apperr.ErrValidation)
	}
	requestID = strings.TrimSpace(requestID)
	jm.mu.Lock()
	if requestID != "" {
		key := fmt.Sprintf("%d:%s", chatID, requestID)
		if id, ok := jm.requests[key]; ok {
			if job := jm.jobs[id]; job != nil {
				jm.mu.Unlock()
				return job, nil
			}
		}
	}
	cfg := jm.genCfgLocked()
	queuedGlobal := 0
	queuedChat := 0
	for _, job := range jm.jobs {
		if job.State == JobQueued {
			queuedGlobal++
			if job.ChatID == chatID {
				queuedChat++
			}
		}
	}
	if queuedGlobal >= cfg.GlobalQueueMax {
		jm.mu.Unlock()
		return nil, &QueueFullError{Limit: "global_queue", RetryAfter: time.Second}
	}
	if queuedChat >= cfg.PerChatQueueMax {
		jm.mu.Unlock()
		return nil, &QueueFullError{Limit: "chat_queue", RetryAfter: time.Second}
	}
	jm.mu.Unlock()

	gen, err := jm.prepareResource(ctx, chatID, kind, member)
	if err != nil {
		return nil, err
	}
	aux := jm.jobAux(gen)
	op := OpChat
	priority := PriorityText
	if kind == JobKindImage {
		op = OpImage
		priority = PriorityImage
	}
	if member > 0 && kind == JobKindRegenerate {
		priority = PriorityText
	}
	now := jm.now()
	jobCtx, cancel := context.WithCancel(context.Background())
	jobCtx = api.WithClientInfo(jobCtx, api.ClientInfoFrom(ctx))
	job := &Job{
		ID: newJobID(), RequestID: requestID, ChatID: chatID, Member: member, TurnID: turnID, DraftKey: draftKey,
		Kind: kind, Operation: op, Priority: priority, Prompt: text,
		State: JobQueued, Phase: "queued", CreatedAt: now,
		ctx: jobCtx, cancel: cancel, done: make(chan struct{}),
		gen: gen, pool: aux.pool, apiID: aux.apiID, connID: aux.connID,
		apiCap: aux.apiCap, connCap: aux.connCap,
		target:    targetKey{ChatID: chatID, Member: member, TurnID: turnID, DraftKey: draftKey, Type: op},
		buffers:   map[int64]string{},
		reasoning: map[int64]string{},
	}
	jm.mu.Lock()
	jm.jobs[job.ID] = job
	jm.byChat[chatID] = append(jm.byChat[chatID], job)
	jm.pending = append(jm.pending, job)
	jm.poolLocked(job.pool)
	if requestID != "" {
		jm.requests[fmt.Sprintf("%d:%s", chatID, requestID)] = job.ID
		jm.requestedAt[fmt.Sprintf("%d:%s", chatID, requestID)] = now
	}
	jm.mu.Unlock()

	jm.publish(job, "queued", func(ev *JobEvent) {
		view := jm.view(job)
		ev.Job = &view
	})
	jm.signal()
	return job, nil
}

func (jm *JobManager) prepareResource(ctx context.Context, chatID int64, kind string, member int64) (*generation, error) {
	if kind == JobKindImage {
		return nil, fmt.Errorf("%w: image generation is not wired yet", apperr.ErrValidation)
	}
	if member > 0 {
		return jm.m.preparePartyGeneration(ctx, chatID, member)
	}
	return jm.m.prepareGenerationFor(ctx, chatID, 0)
}

type resourceAux struct {
	pool    PoolKey
	apiID   int64
	connID  int64
	apiCap  int
	connCap int
}

func (jm *JobManager) jobAux(gen *generation) resourceAux {
	rc := gen.rc
	apiID := rc.APIID
	connID := rc.ID
	pool := PoolKey{
		APIURL:   normalizeAPIURL(rc.Connection),
		Account:  jm.secretAccount(context.Background(), rc.SecretName),
		Model:    rc.Model,
		Provider: rc.Provider,
		Type:     rc.Type,
	}
	return resourceAux{
		pool: pool, apiID: apiID, connID: connID,
		apiCap:  jm.apiCap(context.Background(), apiID),
		connCap: jm.connCap(context.Background(), connID),
	}
}

// --- Queue / scheduling ---

func (jm *JobManager) signal() {
	select {
	case jm.wake <- struct{}{}:
	default:
	}
}

func (jm *JobManager) reconcile() {
	jm.mu.Lock()
	if len(jm.pending) == 0 {
		jm.mu.Unlock()
		return
	}
	sort.SliceStable(jm.pending, func(i, j int) bool {
		a, b := jm.pending[i], jm.pending[j]
		if a.Priority != b.Priority {
			return a.Priority > b.Priority
		}
		if !a.CreatedAt.Equal(b.CreatedAt) {
			return a.CreatedAt.Before(b.CreatedAt)
		}
		return a.ID < b.ID
	})
	var start []*Job
	now := jm.now()
	for _, job := range jm.pending {
		if job.State != JobQueued || !jm.canStartLocked(job, now) {
			continue
		}
		jm.startLocked(job, now)
		start = append(start, job)
	}
	if len(start) > 0 {
		remaining := jm.pending[:0]
		for _, job := range jm.pending {
			if job.State == JobQueued {
				remaining = append(remaining, job)
			}
		}
		jm.pending = remaining
	}
	jm.mu.Unlock()
	for _, job := range start {
		go jm.run(job)
	}
}

func (jm *JobManager) canStartLocked(job *Job, now time.Time) bool {
	if jm.targets[job.target] != "" {
		return false
	}
	if jm.apiActive[job.apiID] >= job.apiCap {
		return false
	}
	if jm.connActive[job.connID] >= job.connCap {
		return false
	}
	pool := jm.pools[job.pool]
	if pool == nil {
		return false
	}
	cfg := jm.genCfgLocked()
	if !cfg.AdaptiveEnabled {
		return true
	}
	if pool.Active >= pool.Memory {
		return false
	}
	if now.Before(pool.AdmissionCooldownUntil) {
		return false
	}
	return true
}

func (jm *JobManager) startLocked(job *Job, now time.Time) {
	job.State = JobRunning
	job.Phase = "starting"
	job.StartedAt = now
	job.held = true
	job.callHeld = true
	job.heldPool = job.pool
	job.heldAPI = job.apiID
	job.heldConn = job.connID
	jm.targets[job.target] = job.ID
	jm.apiActive[job.apiID]++
	jm.connActive[job.connID]++
	jm.poolLocked(job.pool).Active++
	jm.poolLocked(job.pool).LastActivity = now
}

// --- Running / events ---

func (jm *JobManager) run(job *Job) {
	jobCtx := context.WithValue(job.ctx, jobContextKey{}, job)
	runner, ok := jm.runners[job.Kind]
	if !ok {
		runner = jm.runners[JobKindReply]
	}
	var err error
	if runner.run != nil {
		err = runner.run(jobCtx, job)
	}
	jm.finish(job, err)
}

func (jm *JobManager) emitReply(job *Job, ev ReplyEvent) {
	jm.mu.Lock()
	switch ev.Kind {
	case ReplyEventStart:
		job.Phase = "streaming"
	case ReplyEventDelta:
		job.buffers[ev.Member] += ev.Text
	case ReplyEventReasoning:
		job.reasoning[ev.Member] += ev.Text
	case ReplyEventDone:
		job.buffers[ev.Member] = ev.Text
		job.swipe = ev.Swipe
	case ReplyEventPartyStart:
		job.Phase = "party"
	case ReplyEventPartyDelta:
		job.buffers[ev.Member] += ev.Text
	case ReplyEventPartyReasoning:
		job.reasoning[ev.Member] += ev.Text
	case ReplyEventPartyDone:
		job.buffers[ev.Member] = ev.Text
		if ev.Member == 0 {
			job.Phase = "universe"
		}
	case ReplyEventError:
		if ev.Err != nil {
			job.Err = ev.Err
		}
	}
	jm.mu.Unlock()

	switch ev.Kind {
	case ReplyEventStart:
		jm.publish(job, "start", func(e *JobEvent) { e.Member = ev.Member })
	case ReplyEventDelta:
		jm.publish(job, "delta", func(e *JobEvent) { e.Member = ev.Member; e.Text = ev.Text })
	case ReplyEventReasoning:
		jm.publish(job, "reasoning", func(e *JobEvent) { e.Member = ev.Member; e.Text = ev.Text })
	case ReplyEventDone:
		jm.publish(job, "done", func(e *JobEvent) {
			e.Member = ev.Member
			e.Text = ev.Text
			e.Turn = ev.Turn
			e.Swipe = ev.Swipe
		})
	case ReplyEventPartyStart:
		jm.publish(job, "party_start", func(e *JobEvent) { e.Member = ev.Member })
	case ReplyEventPartyDelta:
		jm.publish(job, "party_delta", func(e *JobEvent) { e.Member = ev.Member; e.Text = ev.Text })
	case ReplyEventPartyReasoning:
		jm.publish(job, "party_reasoning", func(e *JobEvent) { e.Member = ev.Member; e.Text = ev.Text })
	case ReplyEventPartyDone:
		jm.publish(job, "party_done", func(e *JobEvent) {
			e.Member = ev.Member
			e.Text = ev.Text
			e.Turn = ev.Turn
		})
	case ReplyEventPartyError:
		jm.publish(job, "party_error", func(e *JobEvent) {
			e.Member = ev.Member
			if ev.Err != nil {
				e.Err = ev.Err.Error()
			}
		})
	}
}

func (jm *JobManager) finish(job *Job, err error) {
	jm.mu.Lock()
	if job.State == JobDone || job.State == JobError || job.State == JobCancelled {
		jm.mu.Unlock()
		return
	}
	jm.releaseLocked(job)
	now := jm.now()
	job.FinishedAt = now
	if errors.Is(err, context.Canceled) || errors.Is(job.ctx.Err(), context.Canceled) {
		job.State = JobCancelled
		job.Phase = "cancelled"
		if runner := jm.runners[job.Kind]; runner.cancelled != nil {
			runner.cancelled(job)
		}
		job.buffers = nil
		job.reasoning = nil
		jm.pruneChatLocked(job.ChatID)
		jm.mu.Unlock()
		jm.publish(job, "cancelled", nil)
		jm.publish(job, "job_done", func(e *JobEvent) { view := jm.view(job); e.Job = &view })
		close(job.done)
		jm.signal()
		return
	}
	if err != nil {
		job.State = JobError
		job.Phase = "error"
		job.Err = err
		if runner := jm.runners[job.Kind]; runner.failed != nil {
			runner.failed(job, err)
		}
		job.buffers = nil
		job.reasoning = nil
		jm.pruneChatLocked(job.ChatID)
		jm.mu.Unlock()
		jm.publish(job, "error", func(e *JobEvent) { e.Err = err.Error() })
		jm.publish(job, "job_done", func(e *JobEvent) { view := jm.view(job); e.Job = &view })
		close(job.done)
		jm.signal()
		return
	}
	job.State = JobDone
	job.Phase = "done"
	job.buffers = nil
	job.reasoning = nil
	jm.pruneChatLocked(job.ChatID)
	jm.mu.Unlock()
	jm.publish(job, "job_done", func(e *JobEvent) { view := jm.view(job); e.Job = &view })
	close(job.done)
	jm.signal()
}

func (jm *JobManager) releaseLocked(job *Job) {
	if !job.held && !job.callHeld {
		return
	}
	job.held = false
	if jm.targets[job.target] == job.ID {
		delete(jm.targets, job.target)
	}
	if !job.callHeld {
		return
	}
	job.callHeld = false
	if jm.apiActive[job.apiID] > 0 {
		jm.apiActive[job.apiID]--
	}
	if jm.connActive[job.connID] > 0 {
		jm.connActive[job.connID]--
	}
	if pool := jm.pools[job.heldPool]; pool != nil {
		if pool.Active > 0 {
			pool.Active--
		}
		pool.LastActivity = jm.now()
	}
}

// --- Call resources and retry ---

// call streams through the managed transport, acquiring per-call
// resources for party/universe calls and retrying transient denials
// before any delta is emitted.
func (jm *JobManager) call(ctx context.Context, gen *generation, msgs []api.Message, member int64, targets []targetKey, onDelta func(api.Delta) error) (string, error) {
	job := jobFromContext(ctx)
	if job == nil {
		return jm.m.transport.Stream(ctx, gen.rc, gen.secret, msgs, gen.opts, onDelta)
	}
	aux := jm.auxFor(gen)
	attempt := 1
	cfg := jm.genConfig(ctx)
	for {
		jm.mu.Lock()
		job.Attempt = attempt
		jm.mu.Unlock()
		held, err := jm.acquireCall(ctx, job, aux, targets)
		if err != nil {
			return "", err
		}
		emitted := false
		wrapped := func(delta api.Delta) error {
			emitted = true
			return onDelta(delta)
		}
		final, callErr := jm.m.transport.Stream(ctx, gen.rc, gen.secret, msgs, gen.opts, wrapped)
		jm.releaseCall(job, held, aux)
		if callErr == nil {
			jm.reportSuccess(aux.pool)
			return final, nil
		}
		if ctx.Err() != nil || errors.Is(callErr, context.Canceled) {
			return "", ctx.Err()
		}
		class := classifyFailure(callErr)
		if class == failureAuth || class == failureValidation {
			jm.reportTerminal(aux.pool)
			return "", callErr
		}
		retryable := !emitted && attempt < cfg.MaxAttempts
		if class == failureConcurrency {
			jm.reportConcurrencyFailure(aux.pool, callErr)
		} else {
			jm.reportNetworkFailure(aux.pool)
		}
		if !retryable {
			return "", callErr
		}
		wait := jm.retryWait(cfg, attempt)
		jm.publish(job, "throttled", func(e *JobEvent) {
			e.Attempt = attempt
			e.MaxAttempts = cfg.MaxAttempts
			e.RetryAfter = int64(wait.Seconds())
			e.NetworkIssue = class == failureNetwork
		})
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-time.After(wait):
		}
		attempt++
	}
}

type callHold struct {
	apiID   int64
	connID  int64
	pool    PoolKey
	targets []targetKey
	held    bool
	main    bool
}

func (jm *JobManager) auxFor(gen *generation) resourceAux {
	return jm.jobAux(gen)
}

func (jm *JobManager) acquireCall(ctx context.Context, job *Job, aux resourceAux, targets []targetKey) (callHold, error) {
	jm.mu.Lock()
	// Main call uses the reservation taken at dispatch.
	if job.held && job.callHeld && aux.apiID == job.apiID && aux.connID == job.connID {
		jm.mu.Unlock()
		return callHold{apiID: aux.apiID, connID: aux.connID, pool: aux.pool, held: true, main: true}, nil
	}
	jm.mu.Unlock()

	keys := append([]targetKey(nil), targets...)
	sort.Slice(keys, func(i, j int) bool {
		if keys[i].ChatID != keys[j].ChatID {
			return keys[i].ChatID < keys[j].ChatID
		}
		if keys[i].Member != keys[j].Member {
			return keys[i].Member < keys[j].Member
		}
		return keys[i].Type < keys[j].Type
	})
	for {
		jm.mu.Lock()
		now := jm.now()
		pool := jm.poolLocked(aux.pool)
		cfg := jm.genCfgLocked()
		ok := jm.apiActive[aux.apiID] < aux.apiCap &&
			jm.connActive[aux.connID] < aux.connCap
		if cfg.AdaptiveEnabled {
			ok = ok && pool.Active < pool.Memory && !now.Before(pool.AdmissionCooldownUntil)
		}
		for _, key := range keys {
			if jm.targets[key] != "" {
				ok = false
				break
			}
		}
		if ok {
			jm.apiActive[aux.apiID]++
			jm.connActive[aux.connID]++
			pool.Active++
			pool.LastActivity = now
			for _, key := range keys {
				jm.targets[key] = job.ID
			}
			jm.mu.Unlock()
			return callHold{apiID: aux.apiID, connID: aux.connID, pool: aux.pool, targets: keys, held: true}, nil
		}
		jm.mu.Unlock()
		select {
		case <-ctx.Done():
			return callHold{}, ctx.Err()
		case <-jm.wake:
		case <-time.After(250 * time.Millisecond):
		}
	}
}

func (jm *JobManager) releaseCall(job *Job, hold callHold, aux resourceAux) {
	if !hold.held {
		return
	}
	jm.mu.Lock()
	if hold.main {
		jm.releaseMainCallLocked(job)
		jm.mu.Unlock()
		jm.signal()
		return
	}
	if jm.apiActive[hold.apiID] > 0 {
		jm.apiActive[hold.apiID]--
	}
	if jm.connActive[hold.connID] > 0 {
		jm.connActive[hold.connID]--
	}
	if pool := jm.pools[hold.pool]; pool != nil {
		if pool.Active > 0 {
			pool.Active--
		}
		pool.LastActivity = jm.now()
	}
	for _, key := range hold.targets {
		if jm.targets[key] == job.ID {
			delete(jm.targets, key)
		}
	}
	jm.mu.Unlock()
	jm.signal()
}

// releaseMainCallLocked frees the dispatch reservation's API/connection
// slots but keeps the target lock for the rest of the job.
func (jm *JobManager) releaseMainCallLocked(job *Job) {
	if !job.callHeld {
		return
	}
	job.callHeld = false
	if jm.apiActive[job.apiID] > 0 {
		jm.apiActive[job.apiID]--
	}
	if jm.connActive[job.connID] > 0 {
		jm.connActive[job.connID]--
	}
	if pool := jm.pools[job.heldPool]; pool != nil {
		if pool.Active > 0 {
			pool.Active--
		}
		pool.LastActivity = jm.now()
	}
}

func (jm *JobManager) retryWait(cfg generationConfig, attempt int) time.Duration {
	d := cfg.InitialCooldown
	for i := 1; i < attempt; i++ {
		d *= 2
		if d >= cfg.MaxRetryWait {
			return cfg.MaxRetryWait
		}
	}
	if d > cfg.MaxRetryWait {
		return cfg.MaxRetryWait
	}
	return d
}

type failureClass int

const (
	failureUnknown failureClass = iota
	failureConcurrency
	failureNetwork
	failureAuth
	failureValidation
)

func classifyFailure(err error) failureClass {
	var he *api.HTTPError
	if errors.As(err, &he) {
		switch he.StatusCode {
		case 429, 503:
			return failureConcurrency
		case 401:
			return failureAuth
		case 403:
			if strings.Contains(strings.ToLower(he.Body), "quota") ||
				strings.Contains(strings.ToLower(he.Body), "rate limit") {
				return failureConcurrency
			}
			return failureAuth
		case 400, 404, 422:
			return failureValidation
		default:
			if he.StatusCode >= 500 {
				return failureNetwork
			}
		}
	}
	return failureNetwork
}

// view returns a consistent snapshot. It takes the manager lock, so it
// is safe to call from event publishers after a job transition.
func (jm *JobManager) view(job *Job) JobView {
	jm.mu.Lock()
	defer jm.mu.Unlock()
	return jm.viewLocked(job)
}

func (jm *JobManager) viewLocked(job *Job) JobView {
	v := JobView{
		ID: job.ID, ChatID: job.ChatID, Member: job.Member, TurnID: job.TurnID, DraftKey: job.DraftKey,
		Kind: job.Kind, Operation: job.Operation, State: job.State,
		Phase: job.Phase, Priority: job.Priority, QueuePos: job.QueuePos,
		Prompt: job.Prompt, Attempt: job.Attempt, MaxAttempts: jm.genCfgLocked().MaxAttempts,
		CreatedAt: job.CreatedAt.Unix(), StartedAt: unix(job.StartedAt), FinishedAt: unix(job.FinishedAt),
	}
	if job.Err != nil {
		v.Error = job.Err.Error()
	}
	if job.pool != (PoolKey{}) {
		if pool := jm.pools[job.pool]; pool != nil {
			now := jm.now()
			if now.Before(pool.AdmissionCooldownUntil) {
				v.RetryAfter = int64(pool.AdmissionCooldownUntil.Sub(now).Seconds())
			}
			v.NetworkIssue = pool.NetworkIssue
		}
	}
	return v
}

func unix(t time.Time) int64 {
	if t.IsZero() {
		return 0
	}
	return t.Unix()
}

// ListJobs returns jobs for a chat, active first then newest.
func (m *Manager) ListJobs(chatID int64, activeOnly bool) []JobView {
	return m.jobs.list(chatID, activeOnly)
}

func (jm *JobManager) list(chatID int64, activeOnly bool) []JobView {
	jm.mu.Lock()
	defer jm.mu.Unlock()
	jobs := append([]*Job(nil), jm.byChat[chatID]...)
	// assign queue positions from the current pending order
	pos := 0
	for _, job := range jm.pending {
		if job.ChatID == chatID {
			pos++
			job.QueuePos = pos
		}
	}
	out := make([]JobView, 0, len(jobs))
	for _, job := range jobs {
		if activeOnly && (job.State == JobDone || job.State == JobError || job.State == JobCancelled) {
			continue
		}
		out = append(out, jm.viewLocked(job))
	}
	sort.SliceStable(out, func(i, j int) bool {
		ai := out[i].State == JobQueued || out[i].State == JobRunning
		aj := out[j].State == JobQueued || out[j].State == JobRunning
		if ai != aj {
			return ai
		}
		return out[i].CreatedAt > out[j].CreatedAt
	})
	return out
}

// GetJob returns one job view.
func (m *Manager) GetJob(chatID int64, jobID string) (JobView, bool) {
	return m.jobs.get(chatID, jobID)
}

func (jm *JobManager) get(chatID int64, jobID string) (JobView, bool) {
	jm.mu.Lock()
	defer jm.mu.Unlock()
	job := jm.jobs[jobID]
	if job == nil || job.ChatID != chatID {
		return JobView{}, false
	}
	return jm.viewLocked(job), true
}

// CancelJob cancels one queued or running job.
func (m *Manager) CancelJob(chatID int64, jobID string) bool {
	return m.jobs.cancelJob(chatID, jobID)
}

func (jm *JobManager) cancelJob(chatID int64, jobID string) bool {
	jm.mu.Lock()
	job := jm.jobs[jobID]
	if job == nil || job.ChatID != chatID {
		jm.mu.Unlock()
		return false
	}
	if job.State == JobDone || job.State == JobError || job.State == JobCancelled {
		jm.mu.Unlock()
		return false
	}
	wasQueued := job.State == JobQueued
	if wasQueued {
		if runner := jm.runners[job.Kind]; runner.cancelled != nil {
			runner.cancelled(job)
		}
		job.State = JobCancelled
		job.Phase = "cancelled"
		job.FinishedAt = jm.now()
		job.buffers = nil
		job.reasoning = nil
		jm.releaseLocked(job)
		jm.pruneChatLocked(chatID)
	} else {
		job.Phase = "cancelling"
	}
	jm.mu.Unlock()
	if wasQueued {
		jm.publish(job, "cancelled", nil)
		jm.publish(job, "job_done", func(e *JobEvent) { view := jm.view(job); e.Job = &view })
		close(job.done)
		jm.signal()
		return true
	}
	if job.cancel != nil {
		job.cancel()
	}
	return true
}

// ClearQueued cancels every queued job for a chat.
func (m *Manager) ClearQueued(chatID int64) int {
	return m.jobs.clearQueued(chatID)
}

func (jm *JobManager) clearQueued(chatID int64) int {
	jm.mu.Lock()
	var ids []string
	for _, job := range jm.jobs {
		if job.ChatID == chatID && job.State == JobQueued {
			ids = append(ids, job.ID)
		}
	}
	jm.mu.Unlock()
	n := 0
	for _, id := range ids {
		if jm.cancelJob(chatID, id) {
			n++
		}
	}
	return n
}

// CancelActive cancels every running job for a chat.
func (m *Manager) CancelActive(chatID int64) int {
	return m.jobs.cancelActive(chatID)
}

func (jm *JobManager) cancelActive(chatID int64) int {
	jm.mu.Lock()
	var ids []string
	for _, job := range jm.jobs {
		if job.ChatID == chatID && job.State == JobRunning {
			ids = append(ids, job.ID)
		}
	}
	jm.mu.Unlock()
	n := 0
	for _, id := range ids {
		if jm.cancelJob(chatID, id) {
			n++
		}
	}
	return n
}

// CancelChat cancels all active/queued work for a chat and waits.
func (m *Manager) CancelChat(ctx context.Context, chatID int64) {
	m.jobs.cancelChat(ctx, chatID)
}

func (jm *JobManager) cancelChat(ctx context.Context, chatID int64) {
	jm.mu.Lock()
	var jobs []*Job
	for _, job := range jm.jobs {
		if job.ChatID == chatID && (job.State == JobQueued || job.State == JobRunning) {
			jobs = append(jobs, job)
		}
	}
	jm.mu.Unlock()
	for _, job := range jobs {
		jm.cancelJob(chatID, job.ID)
	}
	for _, job := range jobs {
		select {
		case <-job.done:
		case <-ctx.Done():
			return
		case <-time.After(5 * time.Second):
			return
		}
	}
}

// --- Helpers ---

func newJobID() string {
	b := make([]byte, 12)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("job_%d", time.Now().UnixNano())
	}
	return "job_" + hex.EncodeToString(b)
}

func normalizeAPIURL(s string) string {
	return strings.TrimRight(strings.TrimSpace(s), "/")
}

func (jm *JobManager) secretAccount(ctx context.Context, name string) string {
	if jm.m == nil || jm.m.secrets == nil || name == "" {
		return ""
	}
	if lookup, ok := jm.m.secrets.(interface {
		Account(context.Context, string) (string, error)
	}); ok {
		if account, err := lookup.Account(ctx, name); err == nil {
			return strings.ToLower(strings.TrimSpace(account))
		}
	}
	return ""
}

func (jm *JobManager) apiCap(ctx context.Context, apiID int64) int {
	if jm.m.apis != nil {
		if a, err := jm.m.apis.GetAPI(ctx, apiID); err == nil && a.Config != nil && a.Config.MaxConcurrency > 0 {
			return a.Config.MaxConcurrency
		}
	}
	return 2
}

func (jm *JobManager) connCap(ctx context.Context, connID int64) int {
	if jm.m.apis != nil {
		if c, err := jm.m.apis.GetConnection(ctx, connID); err == nil && c.Config != nil && c.Config.MaxConcurrency > 0 {
			return c.Config.MaxConcurrency
		}
	}
	return 1
}

func (jm *JobManager) genConfig(ctx context.Context) generationConfig {
	cfg := defaultGenerationConfig()
	if jm.m == nil || jm.m.users == nil {
		return cfg
	}
	profile, err := jm.m.users.Get(ctx)
	if err != nil || profile.Config == nil {
		return cfg
	}
	raw, ok := profile.Config["generation"].(map[string]any)
	if !ok {
		return cfg
	}
	if v := intValue(raw["global_queue_max"]); v > 0 {
		cfg.GlobalQueueMax = v
	}
	if v := intValue(raw["per_chat_queue_max"]); v > 0 {
		cfg.PerChatQueueMax = v
	}
	ad, _ := raw["adaptive"].(map[string]any)
	if ad == nil {
		return cfg
	}
	if v, ok := ad["enabled"].(bool); ok {
		cfg.AdaptiveEnabled = v
	}
	if v := intValue(ad["min_concurrency"]); v > 0 {
		cfg.MinConcurrency = v
	}
	if v := intValue(ad["pool_max"]); v > 0 {
		cfg.PoolMax = v
	}
	if v := intValue(ad["increment_timer_secs"]); v > 0 {
		cfg.IncrementTimer = time.Duration(v) * time.Second
	}
	if v := intValue(ad["initial_cooldown_secs"]); v > 0 {
		cfg.InitialCooldown = time.Duration(v) * time.Second
	}
	if v := intValue(ad["max_cooldown_secs"]); v > 0 {
		cfg.MaxCooldown = time.Duration(v) * time.Second
	}
	if v := intValue(ad["max_retry_wait_secs"]); v > 0 {
		cfg.MaxRetryWait = time.Duration(v) * time.Second
	}
	if v := intValue(ad["max_attempts"]); v > 0 {
		cfg.MaxAttempts = v
	}
	return cfg
}

func (jm *JobManager) genCfgLocked() generationConfig {
	return jm.genConfig(context.Background())
}

// pruneChatLocked keeps active jobs plus the newest maxRetained
// finished jobs for one chat, deleting older views from the maps.
func (jm *JobManager) pruneChatLocked(chatID int64) {
	jobs := jm.byChat[chatID]
	if len(jobs) == 0 {
		return
	}
	keep := make([]*Job, 0, len(jobs))
	drop := make([]string, 0, 4)
	kept := 0
	for i := len(jobs) - 1; i >= 0; i-- {
		job := jobs[i]
		if job.State == JobQueued || job.State == JobRunning {
			keep = append(keep, job)
			continue
		}
		if kept < jm.maxRetained {
			kept++
			keep = append(keep, job)
			continue
		}
		drop = append(drop, job.ID)
	}
	if len(drop) == 0 {
		return
	}
	for i, j := 0, len(keep)-1; i < j; i, j = i+1, j-1 {
		keep[i], keep[j] = keep[j], keep[i]
	}
	jm.byChat[chatID] = keep
	for _, id := range drop {
		delete(jm.jobs, id)
	}
}

// pruneRequestsLocked drops dedupe entries that are expired or point at
// a pruned job.
func (jm *JobManager) pruneRequestsLocked(now time.Time) {
	for key, at := range jm.requestedAt {
		id := jm.requests[key]
		if now.Sub(at) > jm.requestTTL || jm.jobs[id] == nil {
			delete(jm.requests, key)
			delete(jm.requestedAt, key)
		}
	}
}

// Close stops the scheduler, cancels active work, and clears job state.
// Safe to call more than once.
func (jm *JobManager) Close(ctx context.Context) {
	jm.stopOnce.Do(func() { close(jm.stop) })
	jm.mu.Lock()
	var active []*Job
	for _, job := range jm.jobs {
		if job.State == JobQueued || job.State == JobRunning {
			active = append(active, job)
		}
	}
	jm.mu.Unlock()
	for _, job := range active {
		jm.cancelJob(job.ChatID, job.ID)
	}
	for _, job := range active {
		select {
		case <-job.done:
		case <-ctx.Done():
			return
		case <-time.After(5 * time.Second):
		}
	}
	jm.mu.Lock()
	jm.jobs = map[string]*Job{}
	jm.byChat = map[int64][]*Job{}
	jm.pending = nil
	jm.targets = map[targetKey]string{}
	jm.apiActive = map[int64]int{}
	jm.connActive = map[int64]int{}
	jm.requests = map[string]string{}
	jm.requestedAt = map[string]time.Time{}
	jm.mu.Unlock()
	jm.evMu.Lock()
	jm.logs = map[int64]*jobLog{}
	jm.evMu.Unlock()
}
