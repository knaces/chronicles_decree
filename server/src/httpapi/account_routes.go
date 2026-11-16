package httpapi

import (
	"errors"
	"net/http"
	"strings"

	"chronicles-decree/server/src/auth"
	"chronicles-decree/server/src/storage"
)

// mountAccountRoutes registers self-service password and session controls.
func mountAccountRoutes(mux *http.ServeMux, h *globalHandlers) {
	mux.HandleFunc("POST /account/password", h.accountOnly(h.accountPassword))
	mux.HandleFunc("GET /account/sessions", h.accountOnly(h.listAccountSessions))
	mux.HandleFunc("DELETE /account/sessions/{id}", h.accountOnly(h.revokeAccountSession))
	mux.HandleFunc("POST /account/sessions/revoke-others", h.accountOnly(h.revokeOtherSessions))
}

type accountPasswordRequest struct {
	CurrentPassword string `json:"current_password"`
	NewPassword     string `json:"new_password"`
	RevokeOthers    bool   `json:"revoke_others"`
}

func (h *globalHandlers) accountPassword(w http.ResponseWriter, r *http.Request) {
	acct, _ := accountFromContext(r.Context())
	var req accountPasswordRequest
	if !decodeBody(w, r, &req) {
		return
	}
	mode, err := h.deps.Auth.Mode(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	if acct.PasswordSet {
		if err := h.deps.Auth.VerifyPassword(r.Context(), acct.ID, req.CurrentPassword); err != nil {
			writeJSON(w, http.StatusUnauthorized, errorBody{Error: "current password is incorrect"})
			return
		}
	}
	if strings.TrimSpace(req.NewPassword) == "" {
		if mode != auth.ModeSingle {
			writeJSON(w, http.StatusBadRequest, errorBody{Error: "a password is required in multiuser mode"})
			return
		}
		if err := h.deps.Auth.ClearPassword(r.Context(), acct.ID); err != nil {
			writeError(w, err)
			return
		}
		if err := h.deps.Auth.DeleteAllSessions(r.Context(), acct.ID); err != nil {
			writeError(w, err)
			return
		}
		clearSessionCookie(w, r)
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if err := h.deps.Auth.SetPassword(r.Context(), acct.ID, req.NewPassword); err != nil {
		writeError(w, err)
		return
	}
	if !acct.PasswordSet {
		h.startSession(w, r, acct.ID)
	} else if req.RevokeOthers {
		if _, err := h.deps.Auth.RevokeOtherSessions(r.Context(), acct.ID, sessionToken(r)); err != nil {
			writeError(w, err)
			return
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *globalHandlers) listAccountSessions(w http.ResponseWriter, r *http.Request) {
	acct, _ := accountFromContext(r.Context())
	sessions, err := h.deps.Auth.ListSessions(r.Context(), acct.ID, sessionToken(r))
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"sessions": sessions})
}

func (h *globalHandlers) revokeAccountSession(w http.ResponseWriter, r *http.Request) {
	acct, _ := accountFromContext(r.Context())
	id := r.PathValue("id")
	if err := h.deps.Auth.RevokeSession(r.Context(), acct.ID, id); err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			writeJSON(w, http.StatusNotFound, errorBody{Error: "session not found"})
			return
		}
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *globalHandlers) revokeOtherSessions(w http.ResponseWriter, r *http.Request) {
	acct, _ := accountFromContext(r.Context())
	n, err := h.deps.Auth.RevokeOtherSessions(r.Context(), acct.ID, sessionToken(r))
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"revoked": n})
}
