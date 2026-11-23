package httpapi

import (
	"errors"
	"net/http"
	"net/url"
	"strconv"

	"chronicles-decree/server/src/auth"
)

// mountAdminRoutes registers account administration, invitations, and
// system settings.
func mountAdminRoutes(mux *http.ServeMux, h *globalHandlers) {
	mux.HandleFunc("GET /users", h.adminOnly(h.listUsers))
	mux.HandleFunc("POST /users", h.adminOnly(h.createUser))
	mux.HandleFunc("POST /users/invite", h.adminOnly(h.createUserInvite))
	mux.HandleFunc("DELETE /users/{id}", h.adminOnly(h.deleteUser))
	mux.HandleFunc("PATCH /users/{id}", h.adminOnly(h.patchUser))
	mux.HandleFunc("POST /users/{id}/password", h.adminOnly(h.resetPassword))
	mux.HandleFunc("POST /users/{id}/invite", h.adminOnly(h.inviteUser))
	mux.HandleFunc("DELETE /users/{id}/invite", h.adminOnly(h.cancelInvite))
	mux.HandleFunc("GET /system", h.adminOnly(h.getSystem))
	mux.HandleFunc("PUT /system", h.adminOnly(h.putSystem))
	mountBackupRoutes(mux, h)
}

func (h *globalHandlers) listUsers(w http.ResponseWriter, r *http.Request) {
	users, err := h.deps.Auth.List(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"users": users})
}

type createUserRequest struct {
	Username string `json:"username"`
	Password string `json:"password"`
	Role     string `json:"role"`
}

func (h *globalHandlers) createUser(w http.ResponseWriter, r *http.Request) {
	var req createUserRequest
	if !decodeBody(w, r, &req) {
		return
	}
	acct, err := h.deps.Auth.Create(r.Context(), req.Username, req.Password, req.Role)
	if err != nil {
		if errors.Is(err, auth.ErrUsernameTaken) {
			writeJSON(w, http.StatusConflict, errorBody{Error: err.Error()})
			return
		}
		writeError(w, err)
		return
	}
	if _, err := h.deps.Spaces.Get(r.Context(), acct.ID); err != nil {
		logError("space create", err)
		writeJSON(w, http.StatusInternalServerError, errorBody{Error: "create profile"})
		return
	}
	writeJSON(w, http.StatusCreated, acct)
}

type inviteRequest struct {
	Username string `json:"username"`
	Role     string `json:"role"`
}

type inviteResource struct {
	Token     string `json:"token"`
	URL       string `json:"url"`
	ExpiresAt int64  `json:"expires_at"`
}

func (h *globalHandlers) createUserInvite(w http.ResponseWriter, r *http.Request) {
	mode, err := h.deps.Auth.Mode(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	if mode != auth.ModeMulti {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "invites require multiuser mode"})
		return
	}
	var req inviteRequest
	if !decodeBody(w, r, &req) {
		return
	}
	acct, err := h.deps.Auth.CreatePending(r.Context(), req.Username, req.Role)
	if err != nil {
		if errors.Is(err, auth.ErrUsernameTaken) {
			writeJSON(w, http.StatusConflict, errorBody{Error: err.Error()})
			return
		}
		writeError(w, err)
		return
	}
	h.writeInvite(w, r, acct, http.StatusCreated)
}

func (h *globalHandlers) inviteUser(w http.ResponseWriter, r *http.Request) {
	mode, err := h.deps.Auth.Mode(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	if mode != auth.ModeMulti {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "invites require multiuser mode"})
		return
	}
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	acct, err := h.deps.Auth.Get(r.Context(), id)
	if err != nil {
		writeError(w, err)
		return
	}
	h.writeInvite(w, r, acct, http.StatusOK)
}

func (h *globalHandlers) writeInvite(w http.ResponseWriter, r *http.Request, acct auth.Account, status int) {
	token, expires, err := h.deps.Auth.CreateInvitation(r.Context(), acct.ID)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, status, map[string]any{
		"user": acct,
		"invite": inviteResource{
			Token: token, URL: inviteURL(r, token), ExpiresAt: expires.Unix(),
		},
	})
}

func (h *globalHandlers) cancelInvite(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	if err := h.deps.Auth.CancelInvitation(r.Context(), id); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func inviteURL(r *http.Request, token string) string {
	scheme := "http"
	if isHTTPS(r) {
		scheme = "https"
	}
	return scheme + "://" + r.Host + "/default/?invite=" + url.QueryEscape(token)
}

func (h *globalHandlers) validateInvite(w http.ResponseWriter, r *http.Request) {
	token := r.URL.Query().Get("token")
	info, err := h.deps.Auth.ValidateInvitation(r.Context(), token)
	if err != nil {
		writeJSON(w, http.StatusNotFound, errorBody{Error: "invitation is invalid or expired"})
		return
	}
	writeJSON(w, http.StatusOK, info)
}

type acceptInviteRequest struct {
	Token    string `json:"token"`
	Password string `json:"password"`
}

func (h *globalHandlers) acceptInvite(w http.ResponseWriter, r *http.Request) {
	if !sameOrigin(r) {
		writeJSON(w, http.StatusForbidden, errorBody{Error: "cross-origin request rejected"})
		return
	}
	key := "invite|" + clientIP(r)
	if !h.allowLogin(key) {
		writeJSON(w, http.StatusTooManyRequests, errorBody{Error: "too many invite attempts"})
		return
	}
	mode, err := h.deps.Auth.Mode(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	if mode != auth.ModeMulti {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "invites require multiuser mode"})
		return
	}
	var req acceptInviteRequest
	if !decodeBody(w, r, &req) {
		return
	}
	acct, err := h.deps.Auth.AcceptInvitation(r.Context(), req.Token, req.Password)
	if err != nil {
		h.failLogin(key)
		if errors.Is(err, auth.ErrInvalidInvitation) {
			writeJSON(w, http.StatusNotFound, errorBody{Error: "invitation is invalid or expired"})
			return
		}
		writeError(w, err)
		return
	}
	h.clearLogin(key)
	if _, err := h.deps.Spaces.Get(r.Context(), acct.ID); err != nil {
		logError("invite space", err)
		writeJSON(w, http.StatusInternalServerError, errorBody{Error: "create profile"})
		return
	}
	h.startSession(w, r, acct.ID)
	writeJSON(w, http.StatusOK, map[string]any{"user": acct})
}

func (h *globalHandlers) deleteUser(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	current, _ := accountFromContext(r.Context())
	if current.ID == id {
		writeJSON(w, http.StatusConflict, errorBody{Error: "cannot delete the current account"})
		return
	}
	if err := h.deps.Auth.EnsureDeletable(r.Context(), id); err != nil {
		if errors.Is(err, auth.ErrLastAdmin) {
			writeJSON(w, http.StatusConflict, errorBody{Error: err.Error()})
			return
		}
		writeError(w, err)
		return
	}
	// Remove the account first. Profile data must never be destroyed for an
	// account that still exists: a failed account delete (for example a
	// concurrent last-admin demote) then leaves the account intact.
	if err := h.deps.Auth.Delete(r.Context(), id); err != nil {
		if errors.Is(err, auth.ErrLastAdmin) {
			writeJSON(w, http.StatusConflict, errorBody{Error: err.Error()})
			return
		}
		writeError(w, err)
		return
	}
	// The account is gone at this point. A profile cleanup failure leaves
	// orphaned data on disk but must not pretend the account still exists.
	if err := h.deps.Spaces.Delete(r.Context(), id); err != nil {
		logError("space delete after account removal", err)
		writeJSON(w, http.StatusInternalServerError, errorBody{
			Error: "account deleted, but profile data cleanup failed; check the server log",
		})
		return
	}
	h.mu.Lock()
	delete(h.muxes, id)
	h.mu.Unlock()
	w.WriteHeader(http.StatusNoContent)
}

type patchUserRequest struct {
	Role string `json:"role"`
}

func (h *globalHandlers) patchUser(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	var req patchUserRequest
	if !decodeBody(w, r, &req) {
		return
	}
	if err := h.deps.Auth.SetRole(r.Context(), id, req.Role); err != nil {
		if errors.Is(err, auth.ErrLastAdmin) {
			writeJSON(w, http.StatusConflict, errorBody{Error: err.Error()})
			return
		}
		writeError(w, err)
		return
	}
	acct, err := h.deps.Auth.Get(r.Context(), id)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, acct)
}

type passwordRequest struct {
	Password string `json:"password"`
}

func (h *globalHandlers) resetPassword(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	var req passwordRequest
	if !decodeBody(w, r, &req) {
		return
	}
	if err := h.deps.Auth.SetPassword(r.Context(), id, req.Password); err != nil {
		writeError(w, err)
		return
	}
	// An admin reset is a recovery action: drop every session family so a
	// stolen refresh token cannot outlive the password change.
	if err := h.deps.Auth.DeleteAllSessions(r.Context(), id); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *globalHandlers) getSystem(w http.ResponseWriter, r *http.Request) {
	mode, err := h.deps.Auth.Mode(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	listen, _ := h.deps.System.GetConfig(r.Context(), "system.listen")
	port, _ := h.deps.System.GetConfig(r.Context(), "system.port")
	if listen == "" {
		listen = h.deps.Listen
	}
	if port == "" && h.deps.Port > 0 {
		port = strconv.Itoa(h.deps.Port)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"auth_mode": mode, "listen": listen, "port": port,
		"version": h.deps.Version,
		"sqlite":  h.deps.Defaults.App.SQLite,
		"spaces":  h.deps.Defaults.App.Spaces,
	})
}

type systemRequest struct {
	AuthMode string `json:"auth_mode"`
	Listen   string `json:"listen"`
	Port     int    `json:"port"`
}

func (h *globalHandlers) putSystem(w http.ResponseWriter, r *http.Request) {
	var req systemRequest
	if !decodeBody(w, r, &req) {
		return
	}
	if req.AuthMode != "" {
		if err := h.deps.Auth.SetMode(r.Context(), req.AuthMode); err != nil {
			writeError(w, err)
			return
		}
	}
	if req.Listen != "" {
		if err := h.deps.System.SetConfig(r.Context(), "system.listen", req.Listen); err != nil {
			writeError(w, err)
			return
		}
	}
	if req.Port != 0 {
		if req.Port < 1 || req.Port > 65535 {
			writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid port"})
			return
		}
		if err := h.deps.System.SetConfig(r.Context(), "system.port", strconv.Itoa(req.Port)); err != nil {
			writeError(w, err)
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"restart_required": true})
}
