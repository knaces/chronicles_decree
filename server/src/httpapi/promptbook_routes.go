package httpapi

import (
	"context"
	"net/http"

	"chronicles-decree/server/src/promptbook"
	"chronicles-decree/server/src/promptscope"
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
	Text      string   `json:"text"`
	Note      string   `json:"note"`
	Placement string   `json:"placement"`
	Scope     []string `json:"scope"`
	CreatedBy string   `json:"created_by"`
	Version   string   `json:"version"`
}

// putPromptbook upserts one entry by name (name-keyed resource).
func (h *handlers) putPromptbook(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if name == "" {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "promptbook name is required"})
		return
	}
	route(w, r, http.StatusOK, func(ctx context.Context, req putPromptbookRequest) (any, error) {
		return h.deps.Promptbook.Upsert(ctx, promptbook.Entry{
			Name: name, Text: req.Text, Note: req.Note,
			Placement: req.Placement, Scope: promptscope.FromStrings(req.Scope),
			CreatedBy: req.CreatedBy, Version: req.Version,
		})
	})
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
	w.WriteHeader(http.StatusNoContent)
}
