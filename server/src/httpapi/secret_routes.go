package httpapi

import (
	"context"
	"net/http"
)

// listSecrets returns secret names/accounts only — values never leave the server.
func (h *handlers) listSecrets(w http.ResponseWriter, r *http.Request) {
	secrets, err := h.deps.Secrets.List(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"secrets": secrets})
}

type putSecretRequest struct {
	Value   string `json:"value"`
	Account string `json:"account"`
}

// putSecret upserts one secret by name (name-keyed resource: no ids).
func (h *handlers) putSecret(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if name == "" {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "secret name is required"})
		return
	}
	route(w, r, http.StatusNoContent, func(ctx context.Context, req putSecretRequest) (any, error) {
		return nil, h.deps.Secrets.Set(ctx, name, req.Value, req.Account)
	})
}

// deleteSecret removes one secret (409 while an api references it).
func (h *handlers) deleteSecret(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if name == "" {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "secret name is required"})
		return
	}
	if err := h.deps.Secrets.Delete(r.Context(), name); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// parseQueryID parses one numeric query parameter, replying 400.
func parseQueryID(w http.ResponseWriter, raw, name string) (int64, bool) {
	return queryInt(w, raw, name, 1)
}
