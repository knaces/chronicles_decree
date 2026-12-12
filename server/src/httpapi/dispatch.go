package httpapi

import (
	"crypto/rand"
	"encoding/base64"
	"log"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/auth"
	"chronicles-decree/server/src/backup"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/modelinfo"
	"chronicles-decree/server/src/space"
	"chronicles-decree/server/src/storage"
)

const sessionCookie = "chronicles_session"
const refreshCookie = "chronicles_refresh"
const deviceCookie = "chronicles_device"

// Login abuse gate: five failures per username+IP inside the window. The map
// is capped so random usernames cannot grow it without bound; eviction is
// best-effort (auth remains the security boundary).
const (
	loginAttemptLimit  = 5
	loginAttemptWindow = 10 * time.Minute
	loginAttemptsMax   = 4096
)

// GlobalDeps is the system-level HTTP dependency set.
type GlobalDeps struct {
	System     *storage.SystemStore
	Auth       *auth.Manager
	Spaces     *space.Manager
	Backups    *backup.Manager
	Catalog    *modelinfo.Service
	Defaults   defaults.Defaults
	StaticRoot string
	UIDefault  string
	Version    string
	Listen     string
	Port       int
}

type globalHandlers struct {
	deps       GlobalDeps
	appMatcher *http.ServeMux
	static     http.Handler

	mu       sync.Mutex
	muxes    map[int64]cachedSpaceMux
	attempts map[string]*loginAttempt
}

type loginAttempt struct {
	count int
	reset time.Time
}

// MountGlobal registers system/auth routes plus the app/static dispatcher.
func MountGlobal(mux *http.ServeMux, d GlobalDeps) {
	h := &globalHandlers{
		deps: d, static: newStaticHandler(d.StaticRoot, d.UIDefault),
		muxes: map[int64]cachedSpaceMux{}, attempts: map[string]*loginAttempt{},
	}
	// Build a matcher with the same app route patterns. Handlers are never
	// invoked through it; it only tells dispatch whether a path is an app route.
	h.appMatcher = http.NewServeMux()
	MountApp(h.appMatcher, Deps{Client: api.NewClient()})

	mux.HandleFunc("GET /healthz", h.healthz)
	mux.HandleFunc("GET /ui-version", h.uiVersion)
	mux.HandleFunc("GET /defaults", h.getDefaults)
	mountAuthRoutes(mux, h)
	mountAccountRoutes(mux, h)
	mountAdminRoutes(mux, h)
	mux.Handle("/", h)
}

// appRouteMethods lists the methods an app path accepts. It is only called on
// the static fallback, where ServeMux returned no pattern (path or method
// miss), so the probe cannot loop.
func (h *globalHandlers) appRouteMethods(r *http.Request) []string {
	var methods []string
	for _, method := range []string{
		http.MethodGet, http.MethodHead, http.MethodPost, http.MethodPut,
		http.MethodPatch, http.MethodDelete, http.MethodOptions,
	} {
		probe := r.Clone(r.Context())
		probe.Method = method
		if _, pattern := h.appMatcher.Handler(probe); pattern != "" {
			methods = append(methods, method)
		}
	}
	return methods
}

// ServeHTTP dispatches app routes to the authenticated user's space or
// serves the built UI for everything else.
func (h *globalHandlers) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	_, pattern := h.appMatcher.Handler(r)
	if pattern == "" {
		// ServeMux reports an empty pattern for a method mismatch too. Probe
		// the app routes by method so a GET on a write-only path is a JSON 405
		// instead of falling through to the static file server.
		if methods := h.appRouteMethods(r); len(methods) > 0 {
			w.Header().Set("Allow", strings.Join(methods, ", "))
			writeJSON(w, http.StatusMethodNotAllowed, errorBody{Error: "method not allowed", Code: "method_not_allowed"})
			return
		}
		h.static.ServeHTTP(w, r)
		return
	}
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
	sp, err := h.deps.Spaces.Get(r.Context(), acct.ID)
	if err != nil {
		logError("space open", err)
		writeJSON(w, http.StatusInternalServerError, errorBody{Error: "open user space"})
		return
	}
	// Retry once if the idle reaper reserved this space for closing between
	// Get and BeginUse.
	if !sp.BeginUse() {
		if sp, err = h.deps.Spaces.Get(r.Context(), acct.ID); err != nil || !sp.BeginUse() {
			writeJSON(w, http.StatusServiceUnavailable, errorBody{Error: "profile is closing; retry"})
			return
		}
	}
	defer sp.EndUse()
	h.muxFor(sp).ServeHTTP(w, r)
}

type cachedSpaceMux struct {
	sp  *space.Space
	mux *http.ServeMux
}

func (h *globalHandlers) muxFor(sp *space.Space) *http.ServeMux {
	h.mu.Lock()
	defer h.mu.Unlock()
	// The idle reaper closes and replaces a Space; never keep routing to a
	// mux whose manager handles belong to the closed one.
	if cached, ok := h.muxes[sp.ID]; ok && cached.sp == sp {
		return cached.mux
	}
	mux := http.NewServeMux()
	deps := DepsFromSpace(sp)
	deps.ModelInfo = h.deps.Catalog
	deps.StaticRoot = h.deps.StaticRoot
	MountApp(mux, deps)
	h.muxes[sp.ID] = cachedSpaceMux{sp: sp, mux: mux}
	return mux
}

func (h *globalHandlers) healthz(w http.ResponseWriter, r *http.Request) {
	out := map[string]string{"status": "ok"}
	if h.deps.Version != "" {
		out["version"] = h.deps.Version
	}
	writeJSON(w, http.StatusOK, out)
}

// getDefaults exposes defaults/ (defines + configs) to the UI. It is the
// shipped/seed view for reset, diff, guided scaffolding, and provenance; it
// never reflects profile overrides. Normal reads use /profile/effective, and
// chats store overrides only.
func (h *globalHandlers) getDefaults(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, h.deps.Defaults)
}

func (h *globalHandlers) startSession(w http.ResponseWriter, r *http.Request, userID int64) {
	tokens, err := h.deps.Auth.NewSessionTokens(r.Context(), userID, deviceInfo(w, r))
	if err != nil {
		logError("session", err)
		return
	}
	setAuthCookies(w, r, tokens)
}

// setAuthCookies writes the access cookie and, when the pair rotated, the
// refresh cookie. A grace replay returns an access token only.
func setAuthCookies(w http.ResponseWriter, r *http.Request, tokens auth.Tokens) {
	if tokens.Access == "" {
		return
	}
	http.SetCookie(w, &http.Cookie{
		Name: sessionCookie, Value: tokens.Access, Path: "/", HttpOnly: true,
		SameSite: http.SameSiteLaxMode, Secure: isHTTPS(r), Expires: tokens.AccessExpires,
		MaxAge: int(time.Until(tokens.AccessExpires).Seconds()),
	})
	if tokens.Refresh == "" {
		return
	}
	http.SetCookie(w, &http.Cookie{
		Name: refreshCookie, Value: tokens.Refresh, Path: "/", HttpOnly: true,
		SameSite: http.SameSiteLaxMode, Secure: isHTTPS(r), Expires: tokens.RefreshExpires,
		MaxAge: int(time.Until(tokens.RefreshExpires).Seconds()),
	})
}

func (h *globalHandlers) allowLogin(key string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	a := h.attempts[key]
	if a == nil {
		return true
	}
	if time.Now().After(a.reset) {
		delete(h.attempts, key)
		return true
	}
	return a.count < loginAttemptLimit
}

func (h *globalHandlers) failLogin(key string) {
	now := time.Now()
	h.mu.Lock()
	defer h.mu.Unlock()
	a := h.attempts[key]
	if a == nil || now.After(a.reset) {
		a = &loginAttempt{reset: now.Add(loginAttemptWindow)}
		h.attempts[key] = a
	}
	a.count++
	if len(h.attempts) > loginAttemptsMax {
		h.pruneLoginAttemptsLocked(now)
	}
}

// pruneLoginAttemptsLocked drops expired entries and, if the map is still
// over the cap, evicts the entries closest to expiry down to three quarters of
// the cap so a flood does not trigger a full sort on every attempt. Caller
// holds h.mu.
func (h *globalHandlers) pruneLoginAttemptsLocked(now time.Time) {
	for key, a := range h.attempts {
		if now.After(a.reset) {
			delete(h.attempts, key)
		}
	}
	if len(h.attempts) <= loginAttemptsMax {
		return
	}
	target := loginAttemptsMax * 3 / 4
	type entry struct {
		key   string
		reset time.Time
	}
	entries := make([]entry, 0, len(h.attempts))
	for key, a := range h.attempts {
		entries = append(entries, entry{key: key, reset: a.reset})
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].reset.Before(entries[j].reset) })
	for _, evict := range entries[:len(entries)-target] {
		delete(h.attempts, evict.key)
	}
}

func (h *globalHandlers) clearLogin(key string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.attempts, key)
}

func sessionToken(r *http.Request) string {
	c, err := r.Cookie(sessionCookie)
	if err != nil {
		return ""
	}
	return c.Value
}

func refreshToken(r *http.Request) string {
	c, err := r.Cookie(refreshCookie)
	if err != nil {
		return ""
	}
	return c.Value
}

// resolveSession accepts a live access token or rotates the refresh token.
// Rotated cookies are written before the request continues.
func (h *globalHandlers) resolveSession(w http.ResponseWriter, r *http.Request) (auth.Account, string, bool) {
	acct, tokens, risk, err := h.deps.Auth.ResolveSession(r.Context(),
		sessionToken(r), refreshToken(r), deviceInfo(w, r))
	if err != nil {
		return auth.Account{}, "", false
	}
	if tokens != nil {
		setAuthCookies(w, r, *tokens)
	}
	return acct, risk, true
}

// deviceInfo returns the browser's device token (creating and persisting one
// when absent) plus the request's risk signals.
func deviceInfo(w http.ResponseWriter, r *http.Request) auth.DeviceInfo {
	token := ""
	if c, err := r.Cookie(deviceCookie); err == nil {
		token = strings.TrimSpace(c.Value)
	}
	if token == "" {
		var raw [32]byte
		if _, err := rand.Read(raw[:]); err == nil {
			token = base64.RawURLEncoding.EncodeToString(raw[:])
			http.SetCookie(w, &http.Cookie{
				Name: deviceCookie, Value: token, Path: "/", HttpOnly: true,
				SameSite: http.SameSiteLaxMode, Secure: isHTTPS(r),
				MaxAge: int((365 * 24 * time.Hour).Seconds()),
			})
		}
	}
	return auth.DeviceInfo{Token: token, UserAgent: r.UserAgent(), IP: clientIP(r)}
}

func clearAuthCookies(w http.ResponseWriter, r *http.Request) {
	for _, name := range []string{sessionCookie, refreshCookie} {
		http.SetCookie(w, &http.Cookie{
			Name: name, Value: "", Path: "/", HttpOnly: true,
			SameSite: http.SameSiteLaxMode, Secure: isHTTPS(r), MaxAge: -1,
		})
	}
}

func isHTTPS(r *http.Request) bool {
	return r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
}

func isLoopback(r *http.Request) bool {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	ip := net.ParseIP(strings.Trim(host, "[]"))
	return ip != nil && ip.IsLoopback()
}

func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func safeMethod(method string) bool {
	switch method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return true
	default:
		return false
	}
}

func sameOrigin(r *http.Request) bool {
	raw := r.Header.Get("Origin")
	if raw == "" {
		raw = r.Header.Get("Referer")
	}
	if raw == "" {
		return true
	}
	u, err := url.Parse(raw)
	if err != nil {
		return false
	}
	return strings.EqualFold(u.Host, r.Host)
}

func logError(what string, err error) {
	log.Printf("httpapi: %s: %v", what, err)
}
