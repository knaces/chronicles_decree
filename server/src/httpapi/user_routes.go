package httpapi

import (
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
	var req user.Profile
	if !decodeBody(w, r, &req) {
		return
	}
	p, err := h.deps.Users.Update(r.Context(), req)
	if err != nil {
		writeError(w, err)
		return
	}
	// Identity/promptbook refs feed the static block: rebuild open chats.
	h.deps.Chats.InvalidateAll()
	writeJSON(w, http.StatusOK, p)
}
