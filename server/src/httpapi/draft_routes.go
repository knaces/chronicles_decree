package httpapi

import (
	"context"
	"net/http"
)

// --- Transient turn drafts ---

type draftSelectRequest struct {
	Index int `json:"index"`
}

type draftEditRequest struct {
	Index int    `json:"index"`
	Text  string `json:"text"`
}

type draftCommitRequest struct {
	Final bool `json:"final"`
}

func (h *handlers) listDraftGroups(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	groups, err := h.deps.Chats.ListDraftGroups(r.Context(), chatID)
	if handleErr(w, err) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"groups": groups})
}

func (h *handlers) listDrafts(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	drafts, err := h.deps.Chats.ListDrafts(r.Context(), chatID)
	if handleErr(w, err) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"drafts": drafts})
}

func (h *handlers) selectDraft(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	key := r.PathValue("draftKey")
	route(w, r, http.StatusOK, func(ctx context.Context, req draftSelectRequest) (any, error) {
		return h.deps.Chats.SelectDraftVariant(ctx, chatID, key, req.Index)
	})
}

func (h *handlers) patchDraft(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	key := r.PathValue("draftKey")
	route(w, r, http.StatusOK, func(ctx context.Context, req draftEditRequest) (any, error) {
		return h.deps.Chats.UpdateDraftVariant(ctx, chatID, key, req.Index, req.Text)
	})
}

// commitDraftGroup accepts an optional body ({"final":true}); an empty body
// means final=false.
func (h *handlers) commitDraftGroup(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	groupID := r.PathValue("groupID")
	var req draftCommitRequest
	if r.Body != nil && r.ContentLength != 0 {
		if !decodeBody(w, r, &req) {
			return
		}
	}
	if handleErr(w, h.deps.Chats.CommitGroup(r.Context(), chatID, groupID, req.Final)) {
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handlers) regenerateDraft(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	key := r.PathValue("draftKey")
	var req struct {
		RequestID string `json:"request_id,omitempty"`
	}
	if r.Body != nil && r.ContentLength != 0 {
		if !decodeBody(w, r, &req) {
			return
		}
	}
	job, err := h.deps.Chats.StartRegenerateDraft(r.Context(), chatID, key, req.RequestID)
	if handleErr(w, err) {
		return
	}
	if wantsStream(r) {
		h.streamJob(w, r, chatID, job.ID, 0)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"job": h.deps.Chats.JobView(job)})
}
