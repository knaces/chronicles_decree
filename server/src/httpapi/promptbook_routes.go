package httpapi

import (
	"net/http"

	"chronicles-decree/server/src/promptbook"
)

// listPromptbook returns every entry in display order.
func (h *handlers) listPromptbook(w http.ResponseWriter, r *http.Request) {
	entries, err := h.deps.Promptbook.List(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"entries": entries})
}

// getPromptbook returns one entry by name (404 when missing).
func (h *handlers) getPromptbook(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if name == "" {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "promptbook name is required"})
		return
	}
	entry, err := h.deps.Promptbook.Get(r.Context(), name)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, entry)
}

type putPromptbookRequest struct {
	Text string `json:"text"`
	Note string `json:"note"`
	// Owner is optional; '' = shared/public.
	Owner string `json:"owner"`
}

// putPromptbook upserts one entry by name (name-keyed resource).
func (h *handlers) putPromptbook(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if name == "" {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "promptbook name is required"})
		return
	}
	var req putPromptbookRequest
	if !decodeBody(w, r, &req) {
		return
	}
	entry, err := h.deps.Promptbook.Upsert(r.Context(), promptbook.Entry{
		Name: name, Text: req.Text, Note: req.Note, Owner: req.Owner,
	})
	if err != nil {
		writeError(w, err)
		return
	}
	// The static block changed: rebuild every open session.
	h.deps.Chats.InvalidateAll()
	writeJSON(w, http.StatusOK, entry)
}

// deletePromptbook removes one entry. References left in cards/config
// are allowed to dangle and are skipped at rebuild time.
func (h *handlers) deletePromptbook(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if name == "" {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "promptbook name is required"})
		return
	}
	if err := h.deps.Promptbook.Delete(r.Context(), name); err != nil {
		writeError(w, err)
		return
	}
	h.deps.Chats.InvalidateAll()
	w.WriteHeader(http.StatusNoContent)
}
