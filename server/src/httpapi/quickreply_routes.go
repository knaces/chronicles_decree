package httpapi

import (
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
}

// putQuickReply upserts one entry by name (name-keyed resource).
func (h *handlers) putQuickReply(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if name == "" {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "quick reply name is required"})
		return
	}
	var req putQuickReplyRequest
	if !decodeBody(w, r, &req) {
		return
	}
	entry, err := h.deps.QuickReplies.Upsert(r.Context(), quickreplies.QuickReply{
		Name: name, Text: req.Text, Shortcut: req.Shortcut, Category: req.Category,
	})
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, entry)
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
	var req struct {
		Names []string `json:"names"`
	}
	if !decodeBody(w, r, &req) {
		return
	}
	entries, err := h.deps.QuickReplies.Reorder(r.Context(), req.Names)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"quick_replies": entries})
}
