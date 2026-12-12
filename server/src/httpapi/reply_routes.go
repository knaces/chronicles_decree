package httpapi

import (
	"context"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"chronicles-decree/server/src/chat"
)

type replyRequest struct {
	Text      string `json:"text"`
	RequestID string `json:"request_id,omitempty"`
}

// wantsStream reports whether the caller asked for the legacy inline
// SSE response instead of a JSON job descriptor.
func wantsStream(r *http.Request) bool {
	if r.URL.Query().Get("stream") == "1" {
		return true
	}
	return strings.Contains(r.Header.Get("Accept"), "text/event-stream")
}

// startJob is the shared pathID→decode→start step of every job route. A
// required body always decodes; optional routes accept an empty body.
func startJob[TReq any](
	w http.ResponseWriter,
	r *http.Request,
	required bool,
	start func(context.Context, TReq) (*chat.Job, error),
) (*chat.Job, bool) {
	var req TReq
	if required || (r.Body != nil && r.ContentLength != 0) {
		if !decodeBody(w, r, &req) {
			return nil, false
		}
	}
	job, err := start(r.Context(), req)
	if err != nil {
		writeError(w, err)
		return nil, false
	}
	return job, true
}

// finishJob writes the legacy SSE stream (?stream=1) or the 202 descriptor.
func (h *handlers) finishJob(w http.ResponseWriter, r *http.Request, chatID int64, job *chat.Job) {
	if wantsStream(r) {
		h.streamJob(w, r, chatID, job.ID, 0)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"job": h.deps.Chats.JobView(job)})
}

// reply starts a user reply job.
func (h *handlers) reply(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	job, ok := startJob(w, r, true, func(ctx context.Context, req replyRequest) (*chat.Job, error) {
		return h.deps.Chats.StartReply(ctx, chatID, req.Text, req.RequestID)
	})
	if !ok {
		return
	}
	h.finishJob(w, r, chatID, job)
}

// regenerateRequest names the keep-through row and, optionally, the stages to
// narrow the entry's default mask.
type regenerateRequest struct {
	AfterTurnID int64    `json:"after_turn_id"`
	Stages      []string `json:"stages,omitempty"`
	RequestID   string   `json:"request_id,omitempty"`
}

// partyGenerateRequest selects the party-block entry (R3) for the current turn.
type partyGenerateRequest struct {
	RequestID string `json:"request_id,omitempty"`
}

// regenerate starts the destructive regenerate primitive for a keep-through
// row.
func (h *handlers) regenerate(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	var req regenerateRequest
	if !decodeBody(w, r, &req) {
		return
	}
	if req.AfterTurnID < 1 {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "after_turn_id is required"})
		return
	}
	stages, _, err := chat.ParseStages(req.Stages)
	if err != nil {
		writeError(w, err)
		return
	}
	job, err := h.deps.Chats.StartRegenerate(r.Context(), chatID, req.AfterTurnID, stages, req.RequestID)
	if err != nil {
		writeError(w, err)
		return
	}
	h.finishJob(w, r, chatID, job)
}

// continueRequest names the newest tail row to extend.
type continueRequest struct {
	TurnID    int64  `json:"turn_id"`
	RequestID string `json:"request_id,omitempty"`
}

// continueTurn starts a continue job: a new assistant message after the
// current tail, with the existing replies kept in context.
func (h *handlers) continueTurn(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	job, ok := startJob(w, r, true, func(ctx context.Context, req continueRequest) (*chat.Job, error) {
		return h.deps.Chats.StartContinue(ctx, chatID, req.TurnID, req.RequestID)
	})
	if !ok {
		return
	}
	h.finishJob(w, r, chatID, job)
}

// startParty enqueues the party-block regeneration (R3) for the current turn.
func (h *handlers) startParty(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	job, ok := startJob(w, r, true, func(ctx context.Context, req partyGenerateRequest) (*chat.Job, error) {
		return h.deps.Chats.StartParty(ctx, chatID, req.RequestID)
	})
	if !ok {
		return
	}
	h.finishJob(w, r, chatID, job)
}

// streamJob attaches to one job and writes its SSE stream.
func (h *handlers) streamJob(w http.ResponseWriter, r *http.Request, chatID int64, jobID string, after int64) {
	view, ok := h.deps.Chats.GetJob(chatID, jobID)
	if !ok {
		writeJSON(w, http.StatusNotFound, errorBody{Error: "job not found"})
		return
	}
	history, snapshot, live, cancel := h.deps.Chats.SubscribeJob(chatID, jobID, after)
	defer cancel()

	sseHeaders(w)
	w.WriteHeader(http.StatusOK)
	if snapshot != nil {
		_ = writeJobEvent(w, chat.JobEvent{
			ID: after, JobID: jobID, Name: "snapshot",
			Snapshot: snapshot,
		})
	}
	terminal := false
	for _, ev := range history {
		if ev.JobID != jobID {
			continue
		}
		if err := writeJobEvent(w, ev); err != nil {
			return
		}
		if ev.Name == "job_done" {
			terminal = true
		}
	}
	if terminal {
		return
	}
	if view.State == chat.JobDone || view.State == chat.JobError || view.State == chat.JobCancelled {
		_ = writeJobEvent(w, chat.JobEvent{ID: after, JobID: jobID, Name: "job_done", Job: &view})
		return
	}

	heartbeat := time.NewTicker(15 * time.Second)
	defer heartbeat.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-heartbeat.C:
			if _, err := fmt.Fprint(w, ": ping\n\n"); err != nil {
				return
			}
			if f, ok := w.(http.Flusher); ok {
				f.Flush()
			}
		case ev, open := <-live:
			if !open {
				return
			}
			if ev.JobID != jobID {
				continue
			}
			if err := writeJobEvent(w, ev); err != nil {
				return
			}
			if ev.Name == "job_done" {
				return
			}
		}
	}
}

// writeJobEvent serializes one JobEvent to the SSE wire.
func writeJobEvent(w http.ResponseWriter, ev chat.JobEvent) error {
	payload := map[string]any{"job_id": ev.JobID}
	if ev.Member != 0 {
		payload["member"] = ev.Member
	}
	if ev.TurnID != "" {
		payload["turn_id"] = ev.TurnID
	}
	if ev.TmpID != "" {
		payload["tmp_id"] = ev.TmpID
	}
	if ev.Slot != "" {
		payload["slot"] = ev.Slot
	}
	if ev.TargetID != 0 {
		payload["target_id"] = ev.TargetID
	}
	if ev.CandidateID != "" {
		payload["candidate_id"] = ev.CandidateID
	}
	if ev.StreamSeq != 0 {
		payload["stream_seq"] = ev.StreamSeq
	}
	if ev.Final {
		payload["final"] = true
	}
	if ev.Text != "" {
		payload["text"] = ev.Text
	}
	if ev.Turn != nil {
		payload["turn"] = ev.Turn
	}
	if ev.Swipe != nil {
		payload["swipe"] = ev.Swipe
	}
	if ev.Err != "" {
		payload["error"] = ev.Err
	}
	if ev.Code != "" {
		payload["code"] = ev.Code
	}
	if ev.Job != nil {
		payload["job"] = ev.Job
	}
	if ev.Snapshot != nil {
		payload["snapshot"] = ev.Snapshot
	}
	if ev.Image != nil {
		payload["image"] = ev.Image
	}
	if ev.RetryAfter != 0 {
		payload["retry_after"] = ev.RetryAfter
	}
	if ev.Attempt != 0 {
		payload["attempt"] = ev.Attempt
	}
	if ev.MaxAttempts != 0 {
		payload["max_attempts"] = ev.MaxAttempts
	}
	if ev.NetworkIssue {
		payload["network_issue"] = true
	}
	return writeSSE(w, sseEvent{ID: ev.ID, Event: ev.Name, Data: jsonData(payload)})
}

// jobs handlers.

func (h *handlers) generationLimits(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"pools": h.deps.Chats.GenerationLimits()})
}

func (h *handlers) listJobs(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	activeOnly := r.URL.Query().Get("state") == "active"
	jobs := h.deps.Chats.ListJobs(chatID, activeOnly)
	writeJSON(w, http.StatusOK, map[string]any{"jobs": jobs})
}

func (h *handlers) getJob(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	view, found := h.deps.Chats.GetJob(chatID, r.PathValue("jobID"))
	if !found {
		writeJSON(w, http.StatusNotFound, errorBody{Error: "job not found"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"job": view})
}

func (h *handlers) getJobByID(w http.ResponseWriter, r *http.Request) {
	view, found := h.deps.Chats.GetJobByID(r.PathValue("jobID"))
	if !found {
		writeJSON(w, http.StatusNotFound, errorBody{Error: "job not found"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"job": view})
}

func (h *handlers) jobEvents(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	after := int64(0)
	if raw := r.URL.Query().Get("after"); raw != "" {
		v, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || v < 0 {
			writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid after"})
			return
		}
		after = v
	} else if hdr := r.Header.Get("Last-Event-ID"); hdr != "" {
		if v, err := strconv.ParseInt(hdr, 10, 64); err == nil && v >= 0 {
			after = v
		}
	}
	h.streamJob(w, r, chatID, r.PathValue("jobID"), after)
}

func (h *handlers) cancelJob(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	if !h.deps.Chats.CancelJob(chatID, r.PathValue("jobID")) {
		writeJSON(w, http.StatusNotFound, errorBody{Error: "job not found or already terminal"})
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handlers) clearJobs(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, map[string]int{"cancelled": h.deps.Chats.ClearQueued(chatID)})
}

func (h *handlers) cancelActiveJobs(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, map[string]int{"cancelled": h.deps.Chats.CancelActive(chatID)})
}
