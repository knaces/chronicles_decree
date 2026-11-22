package httpapi

import (
	"context"
	"net/http"
	"strings"

	"chronicles-decree/server/src/auth"
)

// mountAuthRoutes registers login/setup/logout and the auth guards.
func mountAuthRoutes(mux *http.ServeMux, h *globalHandlers) {
	mux.HandleFunc("GET /auth/status", h.authStatus)
	mux.HandleFunc("POST /auth/setup", h.authSetup)
	mux.HandleFunc("POST /auth/login", h.authLogin)
	mux.HandleFunc("POST /auth/logout", h.authLogout)
	mux.HandleFunc("GET /auth/invite", h.validateInvite)
	mux.HandleFunc("POST /auth/accept-invite", h.acceptInvite)
}

type authStatusResponse struct {
	Mode          string        `json:"mode"`
	SetupRequired bool          `json:"setup_required"`
	Authenticated bool          `json:"authenticated"`
	Autologin     bool          `json:"autologin"`
	User          *auth.Account `json:"user,omitempty"`
}

func (h *globalHandlers) authStatus(w http.ResponseWriter, r *http.Request) {
	mode, err := h.deps.Auth.Mode(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	count, err := h.deps.Auth.Count(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	out := authStatusResponse{Mode: mode, SetupRequired: count == 0}
	if count == 0 {
		writeJSON(w, http.StatusOK, out)
		return
	}
	if mode == auth.ModeSingle {
		acct, err := h.deps.Auth.Get(r.Context(), 1)
		if err == nil {
			if !acct.PasswordSet {
				out.Authenticated = true
				out.Autologin = true
				out.User = &acct
			} else if token := sessionToken(r); token != "" {
				if sessionAcct, _, err := h.deps.Auth.SessionWithDevice(r.Context(), token, deviceInfo(w, r)); err == nil && sessionAcct.ID == acct.ID {
					out.Authenticated = true
					out.User = &sessionAcct
				}
			}
		}
	} else if token := sessionToken(r); token != "" {
		if acct, _, err := h.deps.Auth.SessionWithDevice(r.Context(), token, deviceInfo(w, r)); err == nil {
			out.Authenticated = true
			out.User = &acct
		}
	}
	writeJSON(w, http.StatusOK, out)
}

type setupRequest struct {
	Username string `json:"username"`
	Password string `json:"password"`
	Mode     string `json:"mode"`
}

func (h *globalHandlers) authSetup(w http.ResponseWriter, r *http.Request) {
	if !isLoopback(r) {
		writeJSON(w, http.StatusForbidden, errorBody{Error: "setup is only available from localhost"})
		return
	}
	if !sameOrigin(r) {
		writeJSON(w, http.StatusForbidden, errorBody{Error: "cross-origin request rejected"})
		return
	}
	count, err := h.deps.Auth.Count(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	if count > 0 {
		writeJSON(w, http.StatusConflict, errorBody{Error: "setup already completed"})
		return
	}
	var req setupRequest
	if !decodeBody(w, r, &req) {
		return
	}
	if req.Mode == "" {
		req.Mode = auth.ModeSingle
	}
	if req.Mode != auth.ModeSingle && req.Mode != auth.ModeMulti {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "mode must be single or multi"})
		return
	}
	acct, err := (func() (auth.Account, error) {
		if req.Mode == auth.ModeSingle && strings.TrimSpace(req.Password) == "" {
			return h.deps.Auth.CreateBootstrap(r.Context(), req.Username, auth.RoleAdmin)
		}
		return h.deps.Auth.Create(r.Context(), req.Username, req.Password, auth.RoleAdmin)
	})()
	if err != nil {
		writeError(w, err)
		return
	}
	if err := h.deps.Auth.SetMode(r.Context(), req.Mode); err != nil {
		writeError(w, err)
		return
	}
	if _, err := h.deps.Spaces.Get(r.Context(), acct.ID); err != nil {
		logError("space setup", err)
		writeJSON(w, http.StatusInternalServerError, errorBody{Error: "create profile"})
		return
	}
	if req.Mode == auth.ModeMulti || acct.PasswordSet {
		h.startSession(w, r, acct.ID)
	}
	writeJSON(w, http.StatusCreated, map[string]any{"user": acct, "mode": req.Mode})
}

type loginRequest struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

func (h *globalHandlers) authLogin(w http.ResponseWriter, r *http.Request) {
	if !sameOrigin(r) {
		writeJSON(w, http.StatusForbidden, errorBody{Error: "cross-origin request rejected"})
		return
	}
	var req loginRequest
	if !decodeBody(w, r, &req) {
		return
	}
	key := strings.ToLower(strings.TrimSpace(req.Username)) + "|" + clientIP(r)
	if !h.allowLogin(key) {
		writeJSON(w, http.StatusTooManyRequests, errorBody{Error: "too many login attempts"})
		return
	}
	acct, err := h.deps.Auth.Authenticate(r.Context(), req.Username, req.Password)
	if err != nil {
		h.failLogin(key)
		writeJSON(w, http.StatusUnauthorized, errorBody{Error: "invalid credentials"})
		return
	}
	mode, err := h.deps.Auth.Mode(r.Context())
	if err != nil {
		h.failLogin(key)
		writeError(w, err)
		return
	}
	if mode == auth.ModeSingle && acct.ID != 1 {
		h.failLogin(key)
		writeJSON(w, http.StatusUnauthorized, errorBody{Error: "invalid credentials"})
		return
	}
	h.clearLogin(key)
	h.startSession(w, r, acct.ID)
	writeJSON(w, http.StatusOK, map[string]any{"user": acct})
}

func (h *globalHandlers) authLogout(w http.ResponseWriter, r *http.Request) {
	_ = h.deps.Auth.Logout(r.Context(), sessionToken(r))
	clearSessionCookie(w, r)
	w.WriteHeader(http.StatusNoContent)
}

// authenticate resolves the request account: single-mode autologin while
// passwordless, otherwise a session cookie.
func (h *globalHandlers) authenticate(w http.ResponseWriter, r *http.Request) (auth.Account, bool) {
	mode, err := h.deps.Auth.Mode(r.Context())
	if err != nil {
		writeError(w, err)
		return auth.Account{}, false
	}
	if mode == auth.ModeSingle {
		count, err := h.deps.Auth.Count(r.Context())
		if err != nil {
			writeError(w, err)
			return auth.Account{}, false
		}
		if count == 0 {
			writeJSON(w, http.StatusUnauthorized, errorBody{Error: "setup required"})
			return auth.Account{}, false
		}
		acct, err := h.deps.Auth.Get(r.Context(), 1)
		if err != nil {
			writeJSON(w, http.StatusUnauthorized, errorBody{Error: "authentication required"})
			return auth.Account{}, false
		}
		if !acct.PasswordSet {
			return acct, true
		}
		sessionAcct, _, err := h.deps.Auth.SessionWithDevice(r.Context(), sessionToken(r), deviceInfo(w, r))
		if err != nil || sessionAcct.ID != acct.ID {
			writeJSON(w, http.StatusUnauthorized, errorBody{Error: "authentication required"})
			return auth.Account{}, false
		}
		return sessionAcct, true
	}
	acct, _, err := h.deps.Auth.SessionWithDevice(r.Context(), sessionToken(r), deviceInfo(w, r))
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, errorBody{Error: "authentication required"})
		return auth.Account{}, false
	}
	return acct, true
}

func (h *globalHandlers) adminOnly(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !safeMethod(r.Method) && !sameOrigin(r) {
			writeJSON(w, http.StatusForbidden, errorBody{Error: "cross-origin request rejected"})
			return
		}
		acct, ok := h.authenticate(w, r)
		if !ok {
			return
		}
		if !acct.IsAdmin() {
			writeJSON(w, http.StatusForbidden, errorBody{Error: "admin required"})
			return
		}
		next(w, r.WithContext(withAccount(r.Context(), acct)))
	}
}

func (h *globalHandlers) accountOnly(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !safeMethod(r.Method) && !sameOrigin(r) {
			writeJSON(w, http.StatusForbidden, errorBody{Error: "cross-origin request rejected"})
			return
		}
		acct, ok := h.authenticate(w, r)
		if !ok {
			return
		}
		next(w, r.WithContext(withAccount(r.Context(), acct)))
	}
}

type accountContextKey struct{}

func withAccount(ctx context.Context, acct auth.Account) context.Context {
	return context.WithValue(ctx, accountContextKey{}, acct)
}

func accountFromContext(ctx context.Context) (auth.Account, bool) {
	acct, ok := ctx.Value(accountContextKey{}).(auth.Account)
	return acct, ok
}
