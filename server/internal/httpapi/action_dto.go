package httpapi

import (
	"encoding/json"

	"chronicles-decree/server/internal/generation"
)

// ActionRequest is POST /chats/{id}/actions, POST /characters/{id}/actions,
// POST /universes/{id}/actions, and POST /guided/actions. Payload must be a
// JSON object validated by the generation manager.
type ActionRequest struct {
	Type    string          `json:"type"`
	Payload json.RawMessage `json:"payload"`
}

// ActionOwner is the action queue owner identity.
type ActionOwner struct {
	Kind string `json:"kind"`
	ID   string `json:"id"`
}

// ActionResponse is the durable action envelope returned by action submission
// (202 JSON or the response shape metadata for SSE). It is also embedded in the
// chat state snapshot's actions array.
type ActionResponse struct {
	ID             string          `json:"id"`
	Owner          ActionOwner     `json:"owner"`
	Type           string          `json:"type"`
	Payload        json.RawMessage `json:"payload"`
	State          string          `json:"state"`
	Seq            int64           `json:"seq"`
	JobID          string          `json:"job_id"`
	IdempotencyKey string          `json:"idempotency_key,omitempty"`
	BodyHash       string          `json:"body_hash,omitempty"`
	Outcome        map[string]any  `json:"outcome,omitempty"`
	CreatedAt      int64           `json:"created_at"`
	UpdatedAt      int64           `json:"updated_at"`
	TerminalAt     int64           `json:"terminal_at,omitempty"`
	Revision       int64           `json:"revision"`
}

// JobResponse is GET /jobs/{jobID} and one entry in the chat state snapshot's
// jobs array.
type JobResponse struct {
	ID       string `json:"id"`
	ActionID string `json:"action_id"`
	Kind     string `json:"kind"`
	// Work says what the job does where the kind alone would mislead:
	// party_reply, party, world, or message.
	Work            string                 `json:"work,omitempty"`
	Priority        int                    `json:"priority"`
	State           string                 `json:"state"`
	Phase           string                 `json:"phase,omitempty"`
	Owner           ActionOwner            `json:"owner"`
	ChatID          string                 `json:"chat_id,omitempty"`
	TurnID          string                 `json:"turn_id,omitempty"`
	ImageID         string                 `json:"image_id,omitempty"`
	RequestID       string                 `json:"request_id,omitempty"`
	Error           string                 `json:"error,omitempty"`
	Code            string                 `json:"code,omitempty"`
	AttemptErrors   []AttemptErrorResponse `json:"attempt_errors,omitempty"`
	StagesTotal     int                    `json:"stages_total,omitempty"`
	StagesCommitted int                    `json:"stages_committed,omitempty"`
	ImagePercent    int                    `json:"image_percent,omitempty"`
	ImagesAhead     int                    `json:"images_ahead,omitempty"`
	RetryAttempt    int                    `json:"retry_attempt,omitempty"`
	RetryAfter      int64                  `json:"retry_after,omitempty"`
	TargetLock      *JobTargetLockResponse `json:"target_lock,omitempty"`
	CreatedAt       int64                  `json:"created_at"`
	StartedAt       int64                  `json:"started_at,omitempty"`
	UpdatedAt       int64                  `json:"updated_at"`
	FinishedAt      int64                  `json:"finished_at,omitempty"`
}

// AttemptErrorResponse is one non-fatal or fatal job stage attempt failure.
type AttemptErrorResponse struct {
	Stage   string `json:"stage"`
	Code    string `json:"code,omitempty"`
	Message string `json:"message,omitempty"`
}

// JobTargetLockResponse is the admission lock identity of a job.
type JobTargetLockResponse struct {
	ChatID string `json:"chat_id,omitempty"`
	Member string `json:"member,omitempty"`
	Turn   string `json:"turn,omitempty"`
	Type   string `json:"type,omitempty"`
}

// JobEventResponse is one SSE job/action event frame shape (documentation
// metadata for GET /jobs/{jobID}/events).
type JobEventResponse struct {
	Seq   int64           `json:"seq"`
	Event string          `json:"event"`
	Data  json.RawMessage `json:"data"`
}

func actionOwnerDTO(owner generation.Owner) ActionOwner {
	return ActionOwner{Kind: string(owner.Kind), ID: owner.ID}
}

func actionPayloadDTO(raw json.RawMessage) json.RawMessage {
	if len(raw) == 0 {
		return json.RawMessage("{}")
	}
	return append(json.RawMessage(nil), raw...)
}

func actionDTO(act generation.Action) ActionResponse {
	var outcome map[string]any
	if act.Outcome != nil {
		outcome = act.Outcome
	}
	return ActionResponse{
		ID:             act.ID,
		Owner:          actionOwnerDTO(act.Owner),
		Type:           act.Type,
		Payload:        actionPayloadDTO(act.PayloadJSON),
		State:          act.State,
		Seq:            act.Seq,
		JobID:          act.JobID,
		IdempotencyKey: act.IdempotencyKey,
		BodyHash:       act.BodyHash,
		Outcome:        outcome,
		CreatedAt:      act.CreatedAt,
		UpdatedAt:      act.UpdatedAt,
		TerminalAt:     act.TerminalAt,
		Revision:       act.Revision,
	}
}

func actionDTOs(actions []generation.Action) []ActionResponse {
	out := make([]ActionResponse, 0, len(actions))
	for _, act := range actions {
		out = append(out, actionDTO(act))
	}
	return out
}

func jobTargetLockDTO(lock generation.TargetLock) *JobTargetLockResponse {
	if lock == (generation.TargetLock{}) {
		return nil
	}
	return &JobTargetLockResponse{
		ChatID: lock.ChatID,
		Member: lock.Member,
		Turn:   lock.Turn,
		Type:   lock.Type,
	}
}

func attemptErrorDTOs(errs []generation.AttemptError) []AttemptErrorResponse {
	if len(errs) == 0 {
		return nil
	}
	out := make([]AttemptErrorResponse, 0, len(errs))
	for _, e := range errs {
		out = append(out, AttemptErrorResponse{Stage: e.Stage, Code: e.Code, Message: e.Message})
	}
	return out
}

func jobDTO(view generation.JobView) JobResponse {
	return JobResponse{
		ID:              view.ID,
		ActionID:        view.ActionID,
		Kind:            string(view.Kind),
		Work:            view.Work,
		Priority:        view.Priority,
		State:           view.State,
		Phase:           view.Phase,
		Owner:           actionOwnerDTO(view.Owner),
		ChatID:          view.ChatID,
		TurnID:          view.TurnID,
		ImageID:         view.ImageID,
		RequestID:       view.RequestID,
		Error:           view.Error,
		Code:            view.Code,
		AttemptErrors:   attemptErrorDTOs(view.AttemptErrors),
		StagesTotal:     view.StagesTotal,
		StagesCommitted: view.StagesCommitted,
		ImagePercent:    view.ImagePercent,
		ImagesAhead:     view.ImagesAhead,
		RetryAttempt:    view.RetryAttempt,
		RetryAfter:      view.RetryAfter,
		TargetLock:      jobTargetLockDTO(view.TargetLock),
		CreatedAt:       view.CreatedAt,
		StartedAt:       view.StartedAt,
		UpdatedAt:       view.UpdatedAt,
		FinishedAt:      view.FinishedAt,
	}
}

func jobDTOs(views []generation.JobView) []JobResponse {
	out := make([]JobResponse, 0, len(views))
	for _, view := range views {
		out = append(out, jobDTO(view))
	}
	return out
}
