package httpapi

import (
	"log"
	"net"
	"net/http"
	"net/url"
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

// GlobalDeps is the system-level HTTP dependency set.
type GlobalDeps struct {
	System     *storage.SystemStore
	Auth       *auth.Manager
	Spaces     *space.Manager
	Backups    *backup.Manager
	Catalog    *modelinfo.Service
	Defaults   defaults.Defaults
	StaticRoot string
	Version    string
	Listen     string
	Port       int
}

type globalHandlers struct {
	deps       GlobalDeps
	appMatcher *http.ServeMux
	static     http.Handler

	mu       sync.Mutex
	muxes    map[int64]*http.ServeMux
	attempts map[string]*loginAttempt
}

type loginAttempt struct {
	count int
	reset time.Time
}

// MountGlobal registers system/auth routes plus the app/static dispatcher.
func MountGlobal(mux *http.ServeMux, d GlobalDeps) {
	h := &globalHandlers{
		deps: d, static: http.FileServer(http.Dir(d.StaticRoot)),
		muxes: map[int64]*http.ServeMux{}, attempts: map[string]*loginAttempt{},
	}
	// Build a matcher with the same app route patterns. Handlers are never
	// invoked through it; it only tells dispatch whether a path is an app route.
	h.appMatcher = http.NewServeMux()
	MountApp(h.appMatcher, Deps{Client: api.NewClient()})

	mux.HandleFunc("GET /healthz", h.healthz)
	mux.HandleFunc("GET /defaults", h.getDefaults)
	mountAuthRoutes(mux, h)
	mountAccountRoutes(mux, h)
	mountAdminRoutes(mux, h)
	mux.Handle("/", h)
}

// ServeHTTP dispatches app routes to the authenticated user's space or
// serves the built UI for everything else.
func (h *globalHandlers) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	_, pattern := h.appMatcher.Handler(r)
	if pattern == "" {
		h.static.ServeHTTP(w, r)
		return
	}
	if !safeMethod(r.Method) && !sameOrigin(r) {
		writeJSON(w, http.StatusForbidden, errorBody{Error: "cross-origin request rejected"})
		return
	}
	acct, ok := h.authenticate(w, r)
	if !ok {
		return
	}
	sp, err := h.deps.Spaces.Get(r.Context(), acct.ID)
	if err != nil {
		logError("space open", err)
		writeJSON(w, http.StatusInternalServerError, errorBody{Error: "open user space"})
		return
	}
	h.muxFor(sp).ServeHTTP(w, r)
}

func (h *globalHandlers) muxFor(sp *space.Space) *http.ServeMux {
	h.mu.Lock()
	defer h.mu.Unlock()
	if mux := h.muxes[sp.ID]; mux != nil {
		return mux
	}
	mux := http.NewServeMux()
	deps := DepsFromSpace(sp)
	deps.ModelInfo = h.deps.Catalog
	MountApp(mux, deps)
	h.muxes[sp.ID] = mux
	return mux
}

func (h *globalHandlers) healthz(w http.ResponseWriter, r *http.Request) {
	out := map[string]string{"status": "ok"}
	if h.deps.Version != "" {
		out["version"] = h.deps.Version
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *globalHandlers) getDefaults(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, h.deps.Defaults)
}

func (h *globalHandlers) startSession(w http.ResponseWriter, r *http.Request, userID int64) {
	token, expires, err := h.deps.Auth.NewSession(r.Context(), userID)
	if err != nil {
		logError("session", err)
		return
	}
	http.SetCookie(w, &http.Cookie{
		Name: sessionCookie, Value: token, Path: "/", HttpOnly: true,
		SameSite: http.SameSiteLaxMode, Secure: isHTTPS(r), Expires: expires,
		MaxAge: int(time.Until(expires).Seconds()),
	})
}

func (h *globalHandlers) allowLogin(key string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	a := h.attempts[key]
	if a == nil || time.Now().After(a.reset) {
		return true
	}
	return a.count < 5
}

func (h *globalHandlers) failLogin(key string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	a := h.attempts[key]
	if a == nil || time.Now().After(a.reset) {
		a = &loginAttempt{reset: time.Now().Add(10 * time.Minute)}
		h.attempts[key] = a
	}
	a.count++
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

func clearSessionCookie(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{
		Name: sessionCookie, Value: "", Path: "/", HttpOnly: true,
		SameSite: http.SameSiteLaxMode, Secure: isHTTPS(r), MaxAge: -1,
	})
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
