package httpapi

import (
	"encoding/json"
	"fmt"
	"io"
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

type swipeRequest struct {
	Index  int   `json:"index"`
	Member int64 `json:"member"`
}

type memberRequest struct {
	Member    int64  `json:"member"`
	RequestID string `json:"request_id,omitempty"`
}

// decodeOptionalMember decodes a body carrying only {"member":N}; an
// empty body means member 0.
func decodeOptionalMember(r *http.Request) (member int64, requestID string, ok bool) {
	if r.Body == nil || r.ContentLength == 0 {
		return 0, "", true
	}
	var req memberRequest
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		if err == io.EOF {
			return 0, "", true
		}
		return 0, "", false
	}
	if req.Member < 0 {
		return 0, "", false
	}
	return req.Member, req.RequestID, true
}

// wantsStream reports whether the caller asked for the legacy inline
// SSE response instead of a JSON job descriptor.
func wantsStream(r *http.Request) bool {
	if r.URL.Query().Get("stream") == "1" {
		return true
	}
	return strings.Contains(r.Header.Get("Accept"), "text/event-stream")
}

// reply starts a user reply job.
func (h *handlers) reply(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	var req replyRequest
	if !decodeBody(w, r, &req) {
		return
	}
	job, err := h.deps.Chats.StartReply(r.Context(), chatID, req.Text, req.RequestID)
	if err != nil {
		writeError(w, err)
		return
	}
	if wantsStream(r) {
		h.streamJob(w, r, chatID, job.ID, 0)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"job": h.deps.Chats.JobView(job)})
}

// regenerate starts a regenerate job.
func (h *handlers) regenerate(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	member, requestID, ok := decodeOptionalMember(r)
	if !ok {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid member"})
		return
	}
	job, err := h.deps.Chats.StartRegenerate(r.Context(), chatID, member, requestID)
	if err != nil {
		writeError(w, err)
		return
	}
	if wantsStream(r) {
		h.streamJob(w, r, chatID, job.ID, 0)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"job": h.deps.Chats.JobView(job)})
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
	if ev.Text != "" {
		payload["text"] = ev.Text
	}
	if ev.Turn != nil {
		payload["turn"] = turnFrom(*ev.Turn)
	}
	if ev.Swipe != nil {
		payload["swipe"] = ev.Swipe
	}
	if ev.Err != "" {
		payload["error"] = ev.Err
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

// getSwipe returns one member's variant mirror (empty state if none).
func (h *handlers) getSwipe(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	member := int64(0)
	if raw := r.URL.Query().Get("member"); raw != "" {
		v, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || v < 0 {
			writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid member"})
			return
		}
		member = v
	}
	state, found := h.deps.Chats.SwipeViewFor(chatID, member)
	if !found {
		writeJSON(w, http.StatusOK, chat.SwipeState{Variants: []string{}, Member: member})
		return
	}
	writeJSON(w, http.StatusOK, state)
}

// listSwipes returns every persisted member swipe state for resync.
func (h *handlers) listSwipes(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	states, err := h.deps.Chats.ListSwipeStates(r.Context(), chatID)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"swipes": states})
}

// putSwipe selects a variant index and resets the autosave timer.
func (h *handlers) putSwipe(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	var req swipeRequest
	if !decodeBody(w, r, &req) {
		return
	}
	state, err := h.deps.Chats.SelectSwipeFor(chatID, req.Member, req.Index)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, state)
}

// commitSwipe persists one member's selected variant now.
func (h *handlers) commitSwipe(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	member, _, ok := decodeOptionalMember(r)
	if !ok {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid member"})
		return
	}
	if err := h.deps.Chats.CommitSwipeFor(r.Context(), chatID, member); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
