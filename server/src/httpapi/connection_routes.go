// Connection rows: one usable model configuration under an API. Provider
// endpoints and transport live on the API row (api_routes.go).
package httpapi

import (
	"context"
	"net/http"

	"chronicles-decree/server/src/api"
)

// --- Connections ---

func (h *handlers) listConnections(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	if raw := q.Get("api_id"); raw != "" {
		apiID, ok := parseQueryID(w, raw, "api_id")
		if !ok {
			return
		}
		conns, err := h.deps.APIs.ListConnectionsForAPI(r.Context(), apiID)
		if handleErr(w, err) {
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"connections": conns})
		return
	}
	conns, err := h.deps.APIs.ListConnections(r.Context(), q.Get("type"))
	if handleErr(w, err) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"connections": conns})
}

func (h *handlers) createConnection(w http.ResponseWriter, r *http.Request) {
	route(w, r, http.StatusCreated, func(ctx context.Context, req api.Connection) (any, error) {
		return h.deps.APIs.CreateConnection(ctx, req)
	})
}

func (h *handlers) getConnection(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	c, err := h.deps.APIs.GetConnection(r.Context(), id)
	if handleErr(w, err) {
		return
	}
	writeJSON(w, http.StatusOK, c)
}

func (h *handlers) patchConnection(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	route(w, r, http.StatusOK, func(ctx context.Context, req api.Connection) (any, error) {
		return h.deps.APIs.UpdateConnection(ctx, id, req)
	})
}

func (h *handlers) deleteConnection(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	if handleErr(w, h.deps.APIs.DeleteConnection(r.Context(), id)) {
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
