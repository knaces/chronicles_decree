package chat

import (
	"context"
	"fmt"
	"sync"
	"time"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/storage"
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
	ImageID      int64    `json:"image_id,omitempty"`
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
	// Code is the stable machine code for Error (see apperr.Code).
	Code string `json:"code,omitempty"`
}

type targetKey struct {
	ChatID int64
	Member int64
	TurnID int64
	Type   string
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

// defaultGenerationConfig is the single owner of adaptive/pool defaults; the
// profile's generation block overrides only the keys it sets.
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
	Kind       string // reply | regenerate | continue | image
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
	// stages selects the regenerate stages (the party route carries R3's
	// mask; the primary route carries the resolved request mask).
	stages StageMask

	ctx     context.Context
	cancel  context.CancelFunc
	done    chan struct{}
	gen     *generation
	pool    PoolKey
	apiID   int64
	connID  int64
	apiCap  int
	connCap int
	// imageSettings is the effective image config captured at submission so a
	// later settings change cannot make execution disagree with admission.
	imageSettings *ImageSettings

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

	// Entity gallery generation (character/universe Imagine). The request,
	// the admission-time settings snapshot, and the add target ride on the job
	// so the run stays in the shared queue and cannot re-read mutable profile
	// state mid-flight.
	EntityKind     string
	EntityID       int64
	EntityName     string
	EntityTags     []string
	EntityRequest  *EntityImageRequest
	EntitySettings *ImageSettings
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
	// inflight reserves a request id while its job is being prepared, so a
	// concurrent duplicate waits for the first submission instead of racing.
	inflight map[string]chan struct{}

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
	JobKindReply       = "reply"
	JobKindRegenerate  = "regenerate"
	JobKindContinue    = "continue"
	JobKindImage       = "image"
	JobKindEntityImage = "entity_image"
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
		inflight:    map[string]chan struct{}{},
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

// registerRunners wires the kind ΓåÆ runner table. Runners are closures so
// they can use the job-scoped emit callback.
func (jm *JobManager) registerRunners() {
	jm.runners = map[string]jobRunner{
		JobKindReply: {run: jm.runReplyJob},
		JobKindRegenerate: {run: func(ctx context.Context, job *Job) error {
			return jm.runRegenerateJob(ctx, job)
		}},
		JobKindContinue: {run: func(ctx context.Context, job *Job) error {
			return jm.m.Continue(ctx, job.ChatID, job.TurnID, jm.emitFn(job))
		}},
		JobKindImage: {
			run:       func(ctx context.Context, job *Job) error { return jm.m.runImageJob(ctx, job) },
			cancelled: func(job *Job) { jm.m.setImageStatus(job, "cancelled", "") },
			failed:    func(job *Job, err error) { jm.m.setImageStatus(job, "error", err.Error()) },
		},
		JobKindEntityImage: {
			run: func(ctx context.Context, job *Job) error { return jm.m.runEntityImageJob(ctx, job) },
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

// runRegenerateJob runs the destructive primitive. A missing turn id is the
// party route (R3): the current turn's primary is resolved first, and no
// primary is a generate-required error.
func (jm *JobManager) runRegenerateJob(ctx context.Context, job *Job) error {
	afterID := job.TurnID
	if afterID < 1 {
		primary, err := jm.m.currentPrimaryTurn(ctx, job.ChatID)
		if err != nil {
			return err
		}
		afterID = primary.ID
	}
	return jm.m.regenerate(ctx, job.ChatID, afterID, job.stages, jm.emitFn(job))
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
	jm.prunePoolsLocked(now)
	jm.mu.Unlock()
	jm.reconcile()
}

// Context key for the active job.
type jobContextKey struct{}

func jobFromContext(ctx context.Context) *Job {
	job, _ := ctx.Value(jobContextKey{}).(*Job)
	return job
}

// stampJobCorrelation records the job that produced a turn. The row
// commit copies the metadata onto the committed turn, so one field links a
// turn to its job view and debug capture entry.
func stampJobCorrelation(ctx context.Context, meta *storage.TurnMeta) {
	if meta.JobID != "" {
		return
	}
	if job := jobFromContext(ctx); job != nil {
		meta.JobID = job.ID
	}
}
