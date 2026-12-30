// Package generation owns owner action queues, jobs, scheduling, event logs,
// and (in reply.go) the reply pipeline. This file defines the stable contract
// shared with httpapi, space, and job executors (images, guided).
//
// Internal notes for the reply pipeline implementor:
//   - Manager fields: chat *chat.Manager, chats *chat.Store, db *storage.DB,
//     party *party.Manager, scroll *scroll.ScrollEngine, promptSource
//     PromptSource, commands *commands.Registry, actionTags
//     *commands.ActionRegistry, providers *provider.Manager.
//   - A job (*job, see job.go) carries the action record copy in the
//     runReplyJob(j *job, act actionRecord) call. job.go documents every job
//     field and internal method (emitStageStart/emitCommit/emitDelta/...).
//   - actionRecord embeds Action, so act.Type, act.Payload, act.PayloadJSON,
//     act.ID, act.Owner are directly available; internal fields are Kind,
//     Priority, TextAction, TargetLock, RequestID.
package generation

import (
	"context"
	"encoding/json"
	"time"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

// OwnerKind names the action queue owner family.
type OwnerKind string

const (
	OwnerChat      OwnerKind = "chat"
	OwnerCharacter OwnerKind = "character"
	OwnerUniverse  OwnerKind = "universe"
	OwnerGuided    OwnerKind = "guided"
)

// Owner identifies one ordered action queue. Guided owners carry an empty ID.
type Owner struct {
	Kind OwnerKind `json:"kind"`
	ID   string    `json:"id"`
}

// Action is the durable action envelope stored in chat_action/owner_action.
type Action struct {
	ID             string          `json:"id"`
	Owner          Owner           `json:"owner"`
	Type           string          `json:"type"`
	Payload        map[string]any  `json:"payload"`
	PayloadJSON    json.RawMessage `json:"-"`
	State          string          `json:"state"` // queued|running|done|cancelled|error
	Seq            int64           `json:"seq"`
	JobID          string          `json:"job_id"`
	IdempotencyKey string          `json:"idempotency_key"`
	BodyHash       string          `json:"body_hash"`
	Outcome        map[string]any  `json:"outcome,omitempty"`
	CreatedAt      int64           `json:"created_at"`
	UpdatedAt      int64           `json:"updated_at"`
	TerminalAt     int64           `json:"terminal_at,omitempty"`
	Revision       int64           `json:"revision"`
}

// actionRecord is the manager's live in-memory view of a non-terminal action.
// It embeds Action so reply pipeline code can read the durable envelope and
// adds the validated job mapping computed at submit time.
type actionRecord struct {
	Action
	Kind       JobKind    // mapped job kind ("" for cancel)
	Work       string     // JobView.Work
	Priority   int        // scheduler priority
	TextAction bool       // chat text action (reply pipeline)
	IsCancel   bool       // cancel control action
	TargetLock TargetLock // target lock for admission; zero skips locking
	RequestID  string     // caller-supplied job correlation id
}

// JobKind names the executable work created when an action starts.
type JobKind string

const (
	KindReply       JobKind = "reply"
	KindContinue    JobKind = "continue"
	KindRegenerate  JobKind = "regenerate"
	KindImage       JobKind = "image"
	KindEntityImage JobKind = "entity_image"
	KindGuided      JobKind = "guided"
	KindTTS         JobKind = "tts"
	KindMusic       JobKind = "music"
	KindDraft       JobKind = "draft"
	KindReword      JobKind = "reword"
)

// What a job does where its kind alone would be misleading; empty otherwise.
const (
	WorkPartyReply = "party_reply" // named members reply
	WorkParty      = "party"       // the whole party replies again
	WorkWorld      = "world"       // the universe takes a turn in a party chat
	WorkMessage    = "message"     // only the user's message is written
)

// JobView is the read-only job view exposed to transports and state snapshots.
type JobView struct {
	ID            string         `json:"id"`
	ActionID      string         `json:"action_id"`
	Kind          JobKind        `json:"kind"`
	Work          string         `json:"work,omitempty"`
	Priority      int            `json:"priority"`
	State         string         `json:"state"`
	Phase         string         `json:"phase"`
	Owner         Owner          `json:"owner"`
	ChatID        string         `json:"chat_id"`
	TurnID        string         `json:"turn_id"`
	ImageID       string         `json:"image_id"`
	RequestID     string         `json:"request_id"`
	Error         string         `json:"error,omitempty"`
	Code          string         `json:"code,omitempty"`
	AttemptErrors []AttemptError `json:"attempt_errors,omitempty"`
	StageProgress
	RetryAttempt int        `json:"retry_attempt"`
	RetryAfter   int64      `json:"retry_after"`
	TargetLock   TargetLock `json:"target_lock"`
	CreatedAt    int64      `json:"created_at"`
	StartedAt    int64      `json:"started_at"`
	UpdatedAt    int64      `json:"updated_at"`
	FinishedAt   int64      `json:"finished_at"`
}

// StageProgress counts a job's reply stages. It is also the payload of the
// progress event. StagesTotal counts the stages known so far, StagesCommitted
// those with a committed row; silent, failed, and suppressed stages stay out.
type StageProgress struct {
	StagesTotal     int `json:"stages_total,omitempty"`
	StagesCommitted int `json:"stages_committed,omitempty"`
	// ImagePercent is how far a picture is and ImagesAhead how many others are
	// made before it, from a program that tells.
	ImagePercent int `json:"image_percent,omitempty"`
	ImagesAhead  int `json:"images_ahead,omitempty"`
}

// AttemptError is one non-fatal or fatal stage attempt failure.
type AttemptError struct {
	Stage   string `json:"stage"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

// TargetLock is the admission lock identity (equal non-zero locks conflict).
type TargetLock struct {
	ChatID string `json:"chat_id"`
	Member string `json:"member"`
	Turn   string `json:"turn"`
	Type   string `json:"type"`
}

// SubmitRequest is one action submission. Payload must be a JSON object.
type SubmitRequest struct {
	Owner          Owner
	Type           string
	Payload        json.RawMessage
	IdempotencyKey string
	RequestID      string
}

// SubmitResult is the result of Submit; Replay is true for idempotent replays.
type SubmitResult struct {
	Action Action `json:"action"`
	Replay bool   `json:"replay"`
	JobID  string `json:"job_id"`
}

// ProfileSettings is the effective generation scheduling configuration.
type ProfileSettings struct {
	APISlots        int
	ConnectionSlots int
	MaxGlobalJobs   int
	MaxChatJobs     int
	Adaptive        AdaptiveSettings
}

// AdaptiveSettings is the per-pool adaptive concurrency configuration.
type AdaptiveSettings struct {
	Enabled             bool
	MinConcurrency      int
	PoolMax             int
	IncrementTimerSecs  int
	InitialCooldownSecs int
	MaxCooldownSecs     int
	MaxRetryWaitSecs    int
	MaxAttempts         int
}

// CallKind names one connection-precedence call kind.
type CallKind string

const (
	CallScene              CallKind = "scene"
	CallPartyMember        CallKind = "party_member"
	CallPartyGroup         CallKind = "party_group"
	CallUniverseIndividual CallKind = "universe_individual"
	CallUniverseGrouped    CallKind = "universe_grouped"
	CallUniverseUser       CallKind = "universe_user"
	CallReword             CallKind = "reword"
)

// ConnectionQuery is the admission connection hint query.
type ConnectionQuery struct {
	ChatID             string
	CallKind           CallKind
	MemberConnectionID string
	MemberOverrides    map[string]any
}

// ResolvedConnection is the admission connection hint result.
type ResolvedConnection struct {
	// Instruction is what the profile asks of the model of a CallReword.
	Instruction  string
	ConnectionID string
	Snapshot     provider.ConnectionSnapshot
	Scroll       scroll.ConnectionSnapshot
	Profile      scroll.ProfileKind
	Grouping     scroll.Grouping
	Specialize   bool
}

// Executor runs one non-text job kind (image, entity_image, guided, future tts).
// The core emits the generic start event before calling Run; executors must not
// emit start themselves. Run returns the outcome map for job_done.
type Executor interface {
	Run(ctx context.Context, job *JobHandle) (map[string]any, error)
}

// PromptSource reads a chat for a prompt, whole or as if some rows were not
// there yet.
type PromptSource interface {
	scroll.PromptSource
	SnapshotWithout(ctx context.Context, chatID string, rowIDs []string) (scroll.Snapshot, error)
}

// Options configures a generation Manager.
type Options struct {
	Clock              func() time.Time
	DB                 *storage.DB
	Chats              *chat.Store
	Chat               *chat.Manager
	Party              *party.Manager
	Scroll             *scroll.ScrollEngine
	PromptSource       PromptSource
	Commands           *commands.Registry
	ActionTags         *commands.ActionRegistry
	Providers          *provider.Manager
	ProfileSettings    func(ctx context.Context) (ProfileSettings, error)
	ConnectionResolver func(ctx context.Context, q ConnectionQuery) (ResolvedConnection, error)
	// AdmissionHint resolves the connection/pool admission identity for one
	// scheduled job kind (image, entity_image, guided) from its stored payload
	// through existing provider/profile resolution; it performs no provider
	// call. Text actions fall back to ConnectionResolver CallScene when the
	// hook returns no hint. A hook error or empty hint starts the job with no
	// connection/pool cap (executor surfaces typed errors).
	AdmissionHint func(ctx context.Context, req AdmissionHintRequest) (AdmissionHint, error)
	OwnerExists   func(ctx context.Context, owner Owner) error
	// ValidateAction, when non-nil, validates an action after owner/payload
	// checks and idempotency replay resolution, before queue limits, admission
	// guards, and action insertion. It receives the canonical decoded payload
	// map read-only, must be quick, and must not call Manager methods. A
	// non-nil error aborts the submission with no action row, job, or turn.
	// Duplicate replays never invoke it.
	ValidateAction func(ctx context.Context, owner Owner, typ string, payload map[string]any) error
	// PrepareAction, when non-nil, runs after ValidateAction and before queue
	// limits/insertion. A non-nil returned payload replaces the stored action
	// and job payload (for example an admission settings snapshot); the body
	// hash remains derived from the caller's original canonical payload. Nil
	// keeps the validated payload unchanged. Duplicate replays never invoke it.
	PrepareAction func(ctx context.Context, owner Owner, typ string, payload map[string]any) (map[string]any, error)
	// TargetLockResolver, when non-nil, canonicalizes the admission target lock
	// for one action inside the owner write transaction (chat DB tx for chat
	// owners, profile DB tx otherwise). handled=false keeps the static analyzed
	// lock. Must be quick and must not call Manager methods.
	TargetLockResolver func(ctx context.Context, tx storage.Tx, owner Owner, typ string, payload map[string]any) (TargetLock, bool, error)
	DeltaFlushInterval time.Duration // default 40ms; negative means immediate
	EventLogCap        int           // default 4096
	ActionRetention    time.Duration // default 168h
	// TextRun is a test seam for text actions; nil uses runReplyJob.
	TextRun func(ctx context.Context, job *JobHandle) (map[string]any, error)
	// JobHold, when non-nil, is called before a job starts and returns an
	// idempotent release function called after the job's terminal state is
	// published (ok=false means the owning resource is closing and the job
	// must not run). The profile space uses it to pin itself for the lifetime
	// of async jobs so idle sweeps and account deletion wait.
	JobHold func() (release func(), ok bool)
	// FollowExpression runs for each committed reply row after its commands.
	FollowExpression func(ctx context.Context, chatID, rowID string) error
	// AutoPicture decides on a picture a reply asked for (a card's rule or the
	// model): the image payload to queue, or nil when it is held back. Nil
	// queues every one.
	AutoPicture func(ctx context.Context, chatID, replyRowID, mode, prompt string) (json.RawMessage, error)
	// AfterReply runs once a reply action committed its main reply without an
	// error, or any reply of a free-form party; replyRowID is the newest one.
	// Its own error is noted on the job and never fails the reply.
	AfterReply func(ctx context.Context, job *JobHandle, replyRowID string) error
	// AuxCall is a test seam for the auxiliary lane's provider call; nil uses
	// the provider manager's non-stream call.
	AuxCall func(ctx context.Context, req provider.OpenChatRequest) (provider.ChatResult, error)
}

// jobResult is the internal execution result consumed by finishJob.
type jobResult struct {
	Canceled      bool
	Outcome       map[string]any
	Err           error
	AttemptErrors []AttemptError
}

// EventRow is the canonical committed chat row shape carried by commit events.
type EventRow struct {
	ID           string   `json:"id"`
	Position     int64    `json:"position"`
	Parent       string   `json:"parent"`
	Role         string   `json:"role"`
	Author       string   `json:"author"`
	MemberID     string   `json:"member_id"`
	Text         string   `json:"text"`
	Origin       string   `json:"origin"`
	Meta         RowMeta  `json:"meta"`
	TurnOrdinal  int      `json:"turn_ordinal"`
	Variants     []string `json:"variants"`
	VariantIndex int      `json:"variant_index"`
	CreatedAt    int64    `json:"created_at"`
	UpdatedAt    int64    `json:"updated_at"`
	Revision     int64    `json:"revision"`
}

// RowMeta mirrors chat.RowMeta for event payloads.
type RowMeta struct {
	Phase      string           `json:"phase,omitempty"`
	JobID      string           `json:"job_id,omitempty"`
	Expression string           `json:"expression,omitempty"`
	Choices    []string         `json:"choices,omitempty"`
	CutOff     bool             `json:"cut_off,omitempty"`
	Pictures   []string         `json:"pictures,omitempty"`
	Background *chat.Background `json:"background,omitempty"`
	Music      *chat.Music      `json:"music,omitempty"`
	Hidden     bool             `json:"hidden,omitempty"`
	Asked      bool             `json:"asked,omitempty"`
	Renames    []chat.Rename    `json:"renames,omitempty"`
}

// RowToEventRow converts a committed chat row to its event projection.
func RowToEventRow(r chat.Row) EventRow {
	return EventRow{
		ID:           r.ID,
		Position:     r.Position,
		Parent:       r.Parent,
		Role:         r.Role,
		Author:       r.Author,
		MemberID:     r.MemberID,
		Text:         r.Text,
		Origin:       r.Origin,
		Meta:         RowMeta(r.Meta),
		TurnOrdinal:  r.TurnOrdinal,
		Variants:     append([]string{}, r.Variants...),
		VariantIndex: r.VariantIndex,
		CreatedAt:    r.CreatedAt,
		UpdatedAt:    r.UpdatedAt,
		Revision:     r.Revision,
	}
}

// StageSpec is one planned stage announced by the start event.
type StageSpec struct {
	Stage    string `json:"stage"`
	Kind     string `json:"kind,omitempty"`
	Role     string `json:"role,omitempty"`
	Author   string `json:"author,omitempty"`
	MemberID string `json:"member_id,omitempty"`
	Origin   string `json:"origin,omitempty"`
	Position int64  `json:"position"`
}

// ReservedTarget is one reserved stage slot announced by the start event.
type ReservedTarget struct {
	Stage    string `json:"stage"`
	RowID    string `json:"row_id"`
	Member   string `json:"member"`
	Position int64  `json:"position"`
}

// StartPayload is the start event payload.
type StartPayload struct {
	JobID            string           `json:"job_id"`
	ActionID         string           `json:"action_id"`
	ChatID           string           `json:"chat_id,omitempty"`
	Operation        string           `json:"operation"`
	Work             string           `json:"work,omitempty"` // JobView.Work
	Stages           []StageSpec      `json:"stages"`
	Reserved         []ReservedTarget `json:"reserved,omitempty"`
	BoundaryID       string           `json:"boundary_id,omitempty"`
	BoundaryPosition int64            `json:"boundary_position,omitempty"`
	PrimaryPosition  int64            `json:"primary_position,omitempty"`
	KeepThroughRowID string           `json:"keep_through_row_id,omitempty"`
	TailRowID        string           `json:"tail_row_id,omitempty"`
	// ExtendRowID is the committed reply a continue extends: deltas carry only
	// the new text, and the commit replaces that row.
	ExtendRowID string `json:"extend_row_id,omitempty"`
	// RewriteRowID is the committed party reply that gets a new version, or the
	// reply a rewording is about: the commit replaces that row, and no other
	// row changes.
	RewriteRowID string `json:"rewrite_row_id,omitempty"`
}

// CommitPayload is the commit event payload.
type CommitPayload struct {
	Rows  []EventRow `json:"rows"`
	Stage string     `json:"stage,omitempty"`
}

// StagePayload is the stage event payload (state start|done|remove|error).
type StagePayload struct {
	Stage string `json:"stage"`
	State string `json:"state"`
	Error string `json:"error,omitempty"`
	Code  string `json:"code,omitempty"`
}

// DeltaPayload is the delta event payload.
type DeltaPayload struct {
	Stage    string `json:"stage"`
	Sequence int64  `json:"sequence"`
	Text     string `json:"text"`
}

// ReasoningPayload is the provisional reasoning increment event payload.
// Sequence is per-stage monotonic for reasoning dedupe, independent of delta.
type ReasoningPayload struct {
	Stage    string `json:"stage"`
	Sequence int64  `json:"sequence"`
	Text     string `json:"text"`
}

// RetractPayload is the retract event payload.
type RetractPayload struct {
	Stage string `json:"stage"`
	Runes int    `json:"runes"`
}

// ThrottledPayload is the throttled event payload.
type ThrottledPayload struct {
	JobID      string `json:"job_id,omitempty"` // lets a client follow a job that has not started
	Attempt    int    `json:"attempt"`
	RetryAfter int64  `json:"retry_after"`
	Network    bool   `json:"network"`
}

// ArtifactPayload is the artifact event payload.
type ArtifactPayload struct {
	Kind string `json:"kind"`
	Row  any    `json:"row"`
}

// StageSnapshot is one stage state inside a snapshot.
type StageSnapshot struct {
	Stage string `json:"stage"`
	State string `json:"state"`
	Error string `json:"error,omitempty"`
	Code  string `json:"code,omitempty"`
}

// ArtifactSnapshot is one artifact inside a snapshot.
type ArtifactSnapshot struct {
	Kind string `json:"kind"`
	Row  any    `json:"row"`
}

// SnapshotPayload is the snapshot event payload (job-local current state).
type SnapshotPayload struct {
	JobID   string          `json:"job_id"`
	State   string          `json:"state"`
	LastSeq int64           `json:"last_seq"`
	Stages  []StageSnapshot `json:"stages"`
	StageProgress
	// ExtendRowID repeats StartPayload.ExtendRowID: provisional text continues
	// that committed row.
	ExtendRowID string `json:"extend_row_id,omitempty"`
	// RewriteRowID repeats StartPayload.RewriteRowID.
	RewriteRowID string `json:"rewrite_row_id,omitempty"`
	// MessageID is the user's message a send wrote. Without it the job wrote
	// none, whatever its state.
	MessageID     string             `json:"message_id,omitempty"`
	Provisional   map[string]string  `json:"provisional,omitempty"`
	Reasoning     map[string]string  `json:"reasoning,omitempty"`
	CommittedRows []EventRow         `json:"committed_rows,omitempty"`
	Artifacts     []ArtifactSnapshot `json:"artifacts,omitempty"`
	Outcome       map[string]any     `json:"outcome,omitempty"`
	Error         string             `json:"error,omitempty"`
	Code          string             `json:"code,omitempty"`
}

// JobDonePayload is the terminal job_done event payload.
type JobDonePayload struct {
	JobID   string         `json:"job_id"`
	Outcome map[string]any `json:"outcome,omitempty"`
}

// CancelledPayload is the terminal cancelled event payload.
type CancelledPayload struct {
	JobID string `json:"job_id"`
}

// ErrorPayload is the terminal error event payload.
type ErrorPayload struct {
	JobID   string         `json:"job_id"`
	Error   string         `json:"error"`
	Code    string         `json:"code"`
	Details map[string]any `json:"details,omitempty"`
}
