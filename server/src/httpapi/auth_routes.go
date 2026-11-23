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
	mux.HandleFunc("POST /auth/refresh", h.authRefresh)
	mux.HandleFunc("POST /auth/step-up", h.authStepUp)
	mux.HandleFunc("GET /auth/invite", h.validateInvite)
	mux.HandleFunc("POST /auth/accept-invite", h.acceptInvite)
}

type authStatusResponse struct {
	Mode          string        `json:"mode"`
	SetupRequired bool          `json:"setup_required"`
	Authenticated bool          `json:"authenticated"`
	Autologin     bool          `json:"autologin"`
	User          *auth.Account `json:"user,omitempty"`
	// Risk is a non-blocking device/UA/IP change signal; a write request
	// with a risk set requires a password step-up.
	Risk string `json:"risk,omitempty"`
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
			} else if sessionAcct, risk, ok := h.resolveSession(w, r); ok && sessionAcct.ID == acct.ID {
				out.Authenticated = true
				out.User = &sessionAcct
				out.Risk = risk
			}
		}
	} else if acct, risk, ok := h.resolveSession(w, r); ok {
		out.Authenticated = true
		out.User = &acct
		out.Risk = risk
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
	if !sameOrigin(r) {
		writeJSON(w, http.StatusForbidden, errorBody{Error: "cross-origin request rejected"})
		return
	}
	_ = h.deps.Auth.LogoutTokens(r.Context(), sessionToken(r), refreshToken(r))
	clearAuthCookies(w, r)
	w.WriteHeader(http.StatusNoContent)
}

// authRefresh rotates the refresh cookie explicitly. The normal request path
// also refreshes transparently when the access token expires.
func (h *globalHandlers) authRefresh(w http.ResponseWriter, r *http.Request) {
	if !sameOrigin(r) {
		writeJSON(w, http.StatusForbidden, errorBody{Error: "cross-origin request rejected"})
		return
	}
	tokens, _, _, err := h.deps.Auth.RefreshSession(r.Context(), refreshToken(r), deviceInfo(w, r))
	if err != nil {
		clearAuthCookies(w, r)
		writeJSON(w, http.StatusUnauthorized, errorBody{Error: "session expired", Code: "unauthorized"})
		return
	}
	setAuthCookies(w, r, tokens)
	w.WriteHeader(http.StatusNoContent)
}

type stepUpRequest struct {
	Password string `json:"password"`
}

// authStepUp clears the device/UA/IP risk flag after a password check. The
// risk never logs the user out by itself, but unsafe requests stay blocked
// until it is cleared (read-only mode).
func (h *globalHandlers) authStepUp(w http.ResponseWriter, r *http.Request) {
	if !sameOrigin(r) {
		writeJSON(w, http.StatusForbidden, errorBody{Error: "cross-origin request rejected"})
		return
	}
	acct, _, ok := h.authenticate(w, r)
	if !ok {
		return
	}
	var req stepUpRequest
	if !decodeBody(w, r, &req) {
		return
	}
	if acct.PasswordSet {
		if err := h.deps.Auth.VerifyPassword(r.Context(), acct.ID, req.Password); err != nil {
			writeJSON(w, http.StatusUnauthorized, errorBody{Error: "password is incorrect", Code: "unauthorized"})
			return
		}
	}
	if err := h.deps.Auth.ClearRiskTokens(r.Context(), sessionToken(r), refreshToken(r), deviceInfo(w, r)); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// authenticate resolves the request account: single-mode autologin while
// passwordless, otherwise an access token (or a transparent refresh).
func (h *globalHandlers) authenticate(w http.ResponseWriter, r *http.Request) (auth.Account, string, bool) {
	mode, err := h.deps.Auth.Mode(r.Context())
	if err != nil {
		writeError(w, err)
		return auth.Account{}, "", false
	}
	if mode == auth.ModeSingle {
		count, err := h.deps.Auth.Count(r.Context())
		if err != nil {
			writeError(w, err)
			return auth.Account{}, "", false
		}
		if count == 0 {
			writeJSON(w, http.StatusUnauthorized, errorBody{Error: "setup required"})
			return auth.Account{}, "", false
		}
		acct, err := h.deps.Auth.Get(r.Context(), 1)
		if err != nil {
			writeJSON(w, http.StatusUnauthorized, errorBody{Error: "authentication required"})
			return auth.Account{}, "", false
		}
		if !acct.PasswordSet {
			return acct, "", true
		}
		sessionAcct, risk, ok := h.resolveSession(w, r)
		if !ok || sessionAcct.ID != acct.ID {
			writeJSON(w, http.StatusUnauthorized, errorBody{Error: "authentication required"})
			return auth.Account{}, "", false
		}
		return sessionAcct, risk, true
	}
	acct, risk, ok := h.resolveSession(w, r)
	if !ok {
		writeJSON(w, http.StatusUnauthorized, errorBody{Error: "authentication required"})
		return auth.Account{}, "", false
	}
	return acct, risk, true
}

// stepUpBlocked puts a risky session into read-only mode: unsafe requests are
// rejected until the password is verified. Safe reads and the step-up/logout
// routes stay available.
func (h *globalHandlers) stepUpBlocked(w http.ResponseWriter, r *http.Request, acct auth.Account, risk string) bool {
	if risk == "" || !acct.PasswordSet || safeMethod(r.Method) {
		return false
	}
	switch r.URL.Path {
	case "/auth/step-up", "/auth/logout":
		return false
	}
	writeJSON(w, http.StatusForbidden, errorBody{
		Error: "verify your password to continue", Code: "step_up_required",
	})
	return true
}

func (h *globalHandlers) adminOnly(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !safeMethod(r.Method) && !sameOrigin(r) {
			writeJSON(w, http.StatusForbidden, errorBody{Error: "cross-origin request rejected"})
			return
		}
		acct, risk, ok := h.authenticate(w, r)
		if !ok {
			return
		}
		if h.stepUpBlocked(w, r, acct, risk) {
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
		acct, risk, ok := h.authenticate(w, r)
		if !ok {
			return
		}
		if h.stepUpBlocked(w, r, acct, risk) {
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
