package httpapi

import (
	"context"
	"net/http"

	"chronicles-decree/server/src/api"
)

// --- Apis ---

func (h *handlers) listAPIs(w http.ResponseWriter, r *http.Request) {
	apis, err := h.deps.APIs.ListAPIs(r.Context())
	if handleErr(w, err) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"apis": apis})
}

func (h *handlers) createAPI(w http.ResponseWriter, r *http.Request) {
	route(w, r, http.StatusCreated, func(ctx context.Context, req api.API) (any, error) {
		return h.deps.APIs.CreateAPI(ctx, req)
	})
}

func (h *handlers) getAPI(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	a, err := h.deps.APIs.GetAPI(r.Context(), id)
	if handleErr(w, err) {
		return
	}
	writeJSON(w, http.StatusOK, a)
}

func (h *handlers) patchAPI(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	route(w, r, http.StatusOK, func(ctx context.Context, req api.API) (any, error) {
		return h.deps.APIs.UpdateAPI(ctx, id, req)
	})
}

func (h *handlers) deleteAPI(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	if handleErr(w, h.deps.APIs.DeleteAPI(r.Context(), id)) {
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handlers) listAPIConnections(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	conns, err := h.deps.APIs.ListConnectionsForAPI(r.Context(), id)
	if handleErr(w, err) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"connections": conns})
}
