package httpapi

import (
	"context"
	"net/http"

	"chronicles-decree/server/src/user"
)

// getUser returns the single local profile.
func (h *handlers) getUser(w http.ResponseWriter, r *http.Request) {
	p, err := h.deps.Users.Get(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, p)
}

// putUser upserts the profile (name required).
func (h *handlers) putUser(w http.ResponseWriter, r *http.Request) {
	route(w, r, http.StatusOK, func(ctx context.Context, req user.Profile) (any, error) {
		return h.deps.Users.Update(ctx, req)
	})
}

// patchUser applies a sparse profile update. Config keys merge server-side so
// concurrent windows/settings screens do not clobber each other.
func (h *handlers) patchUser(w http.ResponseWriter, r *http.Request) {
	route(w, r, http.StatusOK, func(ctx context.Context, req user.ProfilePatch) (any, error) {
		return h.deps.Users.Patch(ctx, req)
	})
}

// resetProfile clears profile-owned content. Connections/APIs/secrets stay
// unless the request explicitly clears them.
func (h *handlers) resetProfile(w http.ResponseWriter, r *http.Request) {
	if h.deps.ResetProfile == nil {
		writeJSON(w, http.StatusServiceUnavailable, errorBody{Error: "profile reset is not configured"})
		return
	}
	route(w, r, http.StatusOK, func(ctx context.Context, req struct {
		ClearConnections bool `json:"clear_connections"`
	}) (any, error) {
		return h.deps.ResetProfile(ctx, req.ClearConnections)
	})
}
