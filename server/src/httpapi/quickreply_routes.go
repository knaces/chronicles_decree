package httpapi

import (
	"context"
	"net/http"

	"chronicles-decree/server/src/quickreplies"
)

// listQuickReplies returns every profile snippet in display order.
func (h *handlers) listQuickReplies(w http.ResponseWriter, r *http.Request) {
	entries, err := h.deps.QuickReplies.List(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"quick_replies": entries})
}

// getQuickReply returns one entry by name (404 when missing).
func (h *handlers) getQuickReply(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if name == "" {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "quick reply name is required"})
		return
	}
	entry, err := h.deps.QuickReplies.Get(r.Context(), name)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, entry)
}

type putQuickReplyRequest struct {
	Text     string `json:"text"`
	Shortcut string `json:"shortcut"`
	Category string `json:"category"`
	// ExpectedUpdatedAt is the updated_at_token the caller last read; empty
	// means an unconditional write.
	ExpectedUpdatedAt string `json:"expected_updated_at"`
}

// putQuickReply upserts one entry by name (name-keyed resource).
func (h *handlers) putQuickReply(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if name == "" {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "quick reply name is required"})
		return
	}
	route(w, r, http.StatusOK, func(ctx context.Context, req putQuickReplyRequest) (any, error) {
		return h.deps.QuickReplies.Upsert(ctx, quickreplies.QuickReply{
			Name: name, Text: req.Text, Shortcut: req.Shortcut, Category: req.Category,
			ExpectedUpdatedAt: req.ExpectedUpdatedAt,
		})
	})
}

// deleteQuickReply removes one entry. Composer text is never rewritten.
func (h *handlers) deleteQuickReply(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if name == "" {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "quick reply name is required"})
		return
	}
	if err := h.deps.QuickReplies.Delete(r.Context(), name); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// reorderQuickReplies applies a new display order.
func (h *handlers) reorderQuickReplies(w http.ResponseWriter, r *http.Request) {
	route(w, r, http.StatusOK, func(ctx context.Context, req struct {
		Names []string `json:"names"`
	}) (any, error) {
		entries, err := h.deps.QuickReplies.Reorder(ctx, req.Names)
		if err != nil {
			return nil, err
		}
		return map[string]any{"quick_replies": entries}, nil
	})
}
