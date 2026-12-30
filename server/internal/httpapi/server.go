package httpapi

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"runtime/debug"
	"sort"
	"strings"
	"time"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/auth"
	"chronicles-decree/server/internal/backup"
	"chronicles-decree/server/internal/companion"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/homeaccess"
	"chronicles-decree/server/internal/modelinfo"
	"chronicles-decree/server/internal/online"
	"chronicles-decree/server/internal/publiclink"
	"chronicles-decree/server/internal/space"
	"chronicles-decree/server/internal/statichost"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/syscontrol"
)

// APIVersion is the handshake API contract version.
const APIVersion = "1"

const (
	cookieAccess  = "cd_access"
	cookieRefresh = "cd_refresh"
	cookieDevice  = "cd_device"
	requestIDByte = 16
	// stepUpPath is the only session route exempt from the step-up gate and
	// the space pin: a drifted session must reach it to rebind signals even
	// when the profile space cannot open.
	stepUpPath = "/auth/step-up"
	// authStatusPath is the public route that may auto-enter the sole active
	// passwordless admin for loopback clients.
	authStatusPath = "/auth/status"
)

// ProxyTrust reports whether forwarded headers from the given remote peer IP
// are trusted. Nil means forwarded headers are never trusted.
type ProxyTrust func(remoteIP string) bool

// ValidateTrustedProxiesValue validates a resolved http.trusted_proxies value
// ([]any/[]string of IPs or CIDRs). nil/empty means never trust forwarded
// headers.
func ValidateTrustedProxiesValue(raw any) error {
	entries, err := trustedProxyEntries(raw)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if _, _, perr := parseProxyEntry(entry); perr != nil {
			return perr
		}
	}
	return nil
}

// ProxyTrustFromValues builds the trusted-proxy matcher from resolved
// application config values (http.trusted_proxies). Empty/no list returns nil
// (forwarded headers are never trusted); invalid entries fail validation.
func ProxyTrustFromValues(values map[string]any) (ProxyTrust, error) {
	raw, ok := config.GetPath(values, "http.trusted_proxies")
	if !ok || raw == nil {
		return nil, nil
	}
	entries, err := trustedProxyEntries(raw)
	if err != nil {
		return nil, err
	}
	if len(entries) == 0 {
		return nil, nil
	}
	type matcher struct {
		ip  net.IP
		net *net.IPNet
	}
	matchers := make([]matcher, 0, len(entries))
	for _, entry := range entries {
		ip, ipNet, perr := parseProxyEntry(entry)
		if perr != nil {
			return nil, perr
		}
		matchers = append(matchers, matcher{ip: ip, net: ipNet})
	}
	return func(remoteIP string) bool {
		ip := net.ParseIP(hostOnly(remoteIP))
		if ip == nil {
			return false
		}
		for _, m := range matchers {
			if m.net != nil {
				if m.net.Contains(ip) {
					return true
				}
				continue
			}
			if m.ip != nil && m.ip.Equal(ip) {
				return true
			}
		}
		return false
	}, nil
}

func trustedProxyEntries(raw any) ([]string, error) {
	switch list := raw.(type) {
	case []string:
		out := make([]string, 0, len(list))
		for _, item := range list {
			out = append(out, strings.TrimSpace(item))
		}
		return out, nil
	case []any:
		out := make([]string, 0, len(list))
		for i, item := range list {
			s, ok := item.(string)
			if !ok {
				return nil, apperr.Validation("invalid http.trusted_proxies entry",
					fmt.Sprintf("http.trusted_proxies[%d]: expected string", i))
			}
			out = append(out, strings.TrimSpace(s))
		}
		return out, nil
	default:
		return nil, apperr.Validation("invalid http.trusted_proxies entry",
			"http.trusted_proxies must be an array of IPs or CIDRs")
	}
}

func parseProxyEntry(entry string) (net.IP, *net.IPNet, error) {
	entry = strings.TrimSpace(entry)
	if entry == "" {
		return nil, nil, apperr.Validation("invalid http.trusted_proxies entry", "entries must not be empty")
	}
	if strings.Contains(entry, "/") {
		_, ipNet, err := net.ParseCIDR(entry)
		if err != nil {
			return nil, nil, apperr.Validation("invalid http.trusted_proxies entry", entry+": invalid CIDR")
		}
		return nil, ipNet, nil
	}
	ip := net.ParseIP(entry)
	if ip == nil {
		return nil, nil, apperr.Validation("invalid http.trusted_proxies entry", entry+": invalid IP")
	}
	return ip, nil, nil
}

// Deps are the managers and configuration the HTTP edge serves. All fields are
// optional only for metadata collection (RegisterRoutes with zero Deps);
// serving requests requires the relevant managers to be wired.
type Deps struct {
	Auth         *auth.Manager
	Spaces       *space.Manager
	SystemConfig *config.SystemConfig
	Resolver     *config.Resolver
	Defaults     *defaults.Manager
	Static       *statichost.Host
	// ShippedUI is the interface folder this server came with, StartUI the one
	// a start option sets in place of the setting ui.start, or empty.
	ShippedUI    string
	StartUI      string
	ModelInfo    *modelinfo.Service
	Online       *online.Service
	Backup       *backup.Manager
	Links        *publiclink.Manager
	SysControl   *syscontrol.Manager
	Companion    *companion.Manager
	HomeAccess   *homeaccess.Manager
	Prompt       *PromptDeps
	Version      string
	Clock        func() time.Time
	Logger       *slog.Logger
	TrustedProxy ProxyTrust
	// ConfigEffects classifies system config changes into live vs
	// restart-required effects; nil uses DefaultAppConfigEffects.
	ConfigEffects *config.SystemConfigEffects
	// ListenAddress is the address to listen on with this run's options, and
	// ListenFixed what of it they set (ListenFixed* or "").
	ListenAddress func(context.Context) (string, error)
	ListenFixed   string
	// DataDir is the data folder the first setup names.
	DataDir string
	// Modules are domain route registration functions appended after the base
	// routes. Nil selects DefaultRouteModules; an explicit empty slice
	// registers only the base routes.
	Modules []RouteModule
}

// Server is the HTTP edge handler.
type Server struct {
	deps          Deps
	registry      *Registry
	handler       http.Handler
	apiFirstSegs  map[string]bool
	staticHandler http.Handler
	streams       openStreams
}

// NewServer builds the edge: middleware -> origin check -> router -> static.
func NewServer(deps Deps) *Server {
	reg := NewRegistry()
	RegisterRoutes(reg, deps)
	s := &Server{
		deps:         deps,
		registry:     reg,
		apiFirstSegs: map[string]bool{},
	}
	for _, rt := range reg.routes {
		if seg := firstSegment(rt.Path); seg != "" {
			s.apiFirstSegs[seg] = true
		}
	}
	if deps.Static != nil {
		s.staticHandler = deps.Static
	}
	s.handler = http.HandlerFunc(s.serve)
	return s
}

// Handler returns the http.Handler for the edge.
func (s *Server) Handler() http.Handler { return s.handler }

// ServeHTTP implements http.Handler.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.handler.ServeHTTP(w, r)
}

// Registry returns the route registry (for inspection/docs).
func (s *Server) Registry() *Registry { return s.registry }

// Routes returns the registered route metadata.
func (s *Server) Routes() []Route { return s.registry.Routes() }

func (s *Server) logger() *slog.Logger {
	if s.deps.Logger != nil {
		return s.deps.Logger
	}
	return slog.Default()
}

// Call carries the resolved request context for a handler.
type Call struct {
	Context        context.Context
	Auth           auth.AuthContext
	Authenticated  bool
	StepUpRequired bool
	Space          *space.Space
	Client         auth.ClientInfo
	RequestID      string
	Params         map[string]string
	ResponseWriter http.ResponseWriter
	Request        *http.Request

	srv *Server
}

// MaxBodyBytes resolves the effective http.max_body_bytes limit for raw-body
// route exceptions (bundles, archives, uploads).
func (c *Call) MaxBodyBytes() (int64, error) { return c.maxBodyBytes() }

// maxBodyBytes resolves the effective http.max_body_bytes limit through the
// single-key resolver read so strict body decoding stays available even when
// an unrelated stored config key is stale.
func (c *Call) maxBodyBytes() (int64, error) {
	srv := c.srv
	if srv == nil {
		return 0, apperr.Internal(errors.New("httpapi: call has no server"))
	}
	if srv.deps.Resolver == nil {
		return 0, apperr.Internal(errors.New("httpapi: resolver is not configured"))
	}
	raw, ok, err := srv.deps.Resolver.ApplicationValue(c.Context, "http.max_body_bytes")
	if err != nil {
		return 0, err
	}
	n, valid := anyInt64(raw)
	if !ok || !valid || n <= 0 {
		return 0, apperr.Internal(errors.New("httpapi: http.max_body_bytes is not configured"))
	}
	return n, nil
}

func anyInt64(v any) (int64, bool) {
	switch n := v.(type) {
	case int:
		return int64(n), true
	case int64:
		return n, true
	case float64:
		if math.IsNaN(n) || math.IsInf(n, 0) || math.Trunc(n) != n {
			return 0, false
		}
		return int64(n), true
	case json.Number:
		i, err := n.Int64()
		if err != nil {
			return 0, false
		}
		return i, true
	default:
		return 0, false
	}
}

// SetSessionCookies stores the session tokens and device id as HttpOnly
// SameSite=Lax cookies (Secure when the client connection is secure).
func (c *Call) SetSessionCookies(sess auth.Session) {
	c.setCookie(cookieAccess, sess.AccessToken, sess.AccessExpiresAt.UnixMilli())
	c.setCookie(cookieRefresh, sess.RefreshToken, sess.RefreshExpiresAt.UnixMilli())
	c.setCookie(cookieDevice, sess.DeviceID, sess.RefreshExpiresAt.UnixMilli())
}

func (c *Call) setCookie(name, value string, expiresAtMs int64) {
	cookie := &http.Cookie{
		Name:     name,
		Value:    value,
		Path:     "/",
		Expires:  time.UnixMilli(expiresAtMs).UTC(),
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   c.Client.Secure,
	}
	http.SetCookie(c.ResponseWriter, cookie)
}

// ClearSessionCookies expires all session cookies together.
func (c *Call) ClearSessionCookies() {
	for _, name := range []string{cookieAccess, cookieRefresh, cookieDevice} {
		http.SetCookie(c.ResponseWriter, &http.Cookie{
			Name:     name,
			Value:    "",
			Path:     "/",
			MaxAge:   -1,
			Expires:  time.Unix(0, 0).UTC(),
			HttpOnly: true,
			SameSite: http.SameSiteLaxMode,
			Secure:   c.Client.Secure,
		})
	}
}

func cookieValue(r *http.Request, name string) string {
	c, err := r.Cookie(name)
	if err != nil {
		return ""
	}
	return c.Value
}

// statusWriter records the response status and preserves streaming interfaces.
type statusWriter struct {
	http.ResponseWriter
	status int
	wrote  bool
}

func (w *statusWriter) WriteHeader(code int) {
	if w.wrote {
		return
	}
	w.status = code
	w.wrote = true
	w.ResponseWriter.WriteHeader(code)
}

func (w *statusWriter) Write(b []byte) (int, error) {
	if !w.wrote {
		w.status = http.StatusOK
		w.wrote = true
	}
	return w.ResponseWriter.Write(b)
}

func (w *statusWriter) Flush() {
	if f, ok := w.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (w *statusWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

// Wrote reports whether response headers have been written.
func (w *statusWriter) Wrote() bool { return w.wrote }

// serve is the outer middleware: recover, request id, security headers,
// access log, client info, origin check, then dispatch.
func (s *Server) serve(w http.ResponseWriter, r *http.Request) {
	start := time.Now()
	requestID := newRequestID()
	w.Header().Set("X-Request-ID", requestID)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Frame-Options", "DENY")

	sw := &statusWriter{ResponseWriter: w}
	defer func() {
		if rec := recover(); rec != nil {
			s.logger().Error("http handler panic",
				"request_id", requestID,
				"method", r.Method,
				"path", loggedPath(r),
				"panic", fmt.Sprint(rec),
				"stack", string(debug.Stack()),
			)
			if !sw.wrote {
				s.writeError(sw, r, requestID, apperr.Internal(fmt.Errorf("panic: %v", rec)))
			}
		}
		status := sw.status
		if status == 0 {
			status = http.StatusOK
		}
		// Open clients poll the liveness check constantly; only its
		// failures are worth a line.
		if r.URL.Path == "/healthz" && status < http.StatusBadRequest {
			return
		}
		s.logger().Info("http request",
			"request_id", requestID,
			"method", r.Method,
			"path", loggedPath(r),
			"status", status,
			"duration", time.Since(start).String(),
		)
	}()

	if err := s.checkOrigin(r); err != nil {
		s.writeError(sw, r, requestID, err)
		return
	}
	ci := s.clientInfo(r)
	s.dispatch(sw, r, requestID, ci)
}

func newRequestID() string {
	b := make([]byte, requestIDByte)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("req-%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(b)
}

// checkOrigin rejects unsafe-method requests whose Origin or Referer header is
// present and not same-origin with the request host.
func (s *Server) checkOrigin(r *http.Request) error {
	switch r.Method {
	case http.MethodGet, http.MethodHead, http.MethodOptions, http.MethodTrace:
		return nil
	}
	if s.namesOtherOrigin(r) {
		return apperr.Forbidden("cross-origin request rejected")
	}
	return nil
}

// namesOtherOrigin reports whether a request's Origin or Referer is present and
// is not this server.
func (s *Server) namesOtherOrigin(r *http.Request) bool {
	scheme := s.requestScheme(r)
	for _, name := range []string{"Origin", "Referer"} {
		if from := r.Header.Get(name); from != "" && !sameOrigin(from, r.Host, scheme) {
			return true
		}
	}
	return false
}

func (s *Server) requestScheme(r *http.Request) string {
	if r.TLS != nil {
		return "https"
	}
	if s.trustForwarded(r) {
		if proto := strings.TrimSpace(firstHeaderToken(r.Header.Get("X-Forwarded-Proto"))); strings.EqualFold(proto, "https") {
			return "https"
		}
	}
	return "http"
}

func sameOrigin(raw, requestHost, expectedScheme string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return false
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != expectedScheme {
		return false
	}
	wantHost := normalizeHost(requestHost, scheme)
	gotHost := normalizeHost(u.Host, scheme)
	return wantHost != "" && wantHost == gotHost
}

func normalizeHost(host, scheme string) string {
	host = strings.ToLower(strings.TrimSpace(host))
	if host == "" {
		return ""
	}
	if h, port, err := net.SplitHostPort(host); err == nil {
		if (scheme == "http" && port == "80") || (scheme == "https" && port == "443") {
			host = h
			if strings.Contains(h, ":") {
				host = "[" + h + "]"
			}
		}
	}
	return host
}

func firstHeaderToken(v string) string {
	if i := strings.IndexByte(v, ','); i >= 0 {
		v = v[:i]
	}
	return strings.TrimSpace(v)
}

func hasForwardedHeaders(r *http.Request) bool {
	return strings.TrimSpace(r.Header.Get("X-Forwarded-For")) != "" ||
		strings.TrimSpace(r.Header.Get("X-Real-IP")) != "" ||
		strings.TrimSpace(r.Header.Get("Forwarded")) != ""
}

func (s *Server) trustForwarded(r *http.Request) bool {
	if s.deps.TrustedProxy == nil {
		return false
	}
	remote := hostOnly(r.RemoteAddr)
	return remote != "" && s.deps.TrustedProxy(remote)
}

// noteClientAddress lets an API on the user's own computer be reached
// (provider.ClientHost). The address comes from the connection, or from a
// trusted proxy; an untrusted proxy hides it.
func (s *Server) noteClientAddress(c *Call) {
	if c.Space == nil || c.Space.Providers == nil || (hasForwardedHeaders(c.Request) && !s.trustForwarded(c.Request)) {
		return
	}
	method := c.Request.Method
	c.Space.Providers.NoteClientAddress(c.Client.IP, method != http.MethodGet && method != http.MethodHead)
}

// clientInfo captures the client IP, user agent, loopback and secure verdicts
// used for throttling and signal binding.
func (s *Server) clientInfo(r *http.Request) auth.ClientInfo {
	remoteIP := hostOnly(r.RemoteAddr)
	forwarded := hasForwardedHeaders(r)
	trusted := s.trustForwarded(r)
	ip := remoteIP
	if trusted {
		if hops := r.Header.Values("X-Forwarded-For"); len(hops) > 0 {
			ip = s.forwardedClientIP(hops, remoteIP)
		} else if real := strings.TrimSpace(r.Header.Get("X-Real-IP")); real != "" {
			ip = hostOnly(real)
		}
	}
	// The peer address alone is not enough: a DNS-rebound website reaches a
	// local server under its own host name.
	loopback := isLoopbackIP(ip) && isLoopbackHost(r.Host)
	if forwarded && !trusted {
		// Untrusted forwarded headers mean the peer may be proxying an
		// external client; never treat it as a loopback client.
		loopback = false
	}
	secure := r.TLS != nil || (trusted && strings.EqualFold(strings.TrimSpace(firstHeaderToken(r.Header.Get("X-Forwarded-Proto"))), "https"))
	return auth.ClientInfo{
		IP:        ip,
		UserAgent: r.UserAgent(),
		Loopback:  loopback,
		Home:      (trusted || !forwarded) && s.fromHome(r, ip, trusted, secure),
		Secure:    secure,
	}
}

// fromHome reports a client in the home network or the owner's VPN. An address
// that is itself a trusted proxy says nothing: that proxy did not name its
// client, who may be anywhere. The host name keeps a DNS-rebound website out,
// as for loopback; over HTTPS the certificate already does.
func (s *Server) fromHome(r *http.Request, ip string, trusted, secure bool) bool {
	addr, err := netip.ParseAddr(ip)
	if err != nil || (s.deps.TrustedProxy != nil && s.deps.TrustedProxy(ip)) {
		return false
	}
	addr = addr.Unmap()
	if api.SharedAddress(addr) {
		// Such an address is a VPN machine only when it came in through the VPN;
		// internet providers use the range too.
		local, _ := r.Context().Value(http.LocalAddrContextKey).(net.Addr)
		if !trusted && (local == nil || !sharedIP(hostOnly(local.String()))) {
			return false
		}
	} else if !addr.IsPrivate() && !addr.IsLinkLocalUnicast() && !addr.IsLoopback() {
		return false
	}
	host := hostOnly(r.Host)
	return secure || (host != "" && api.LocalHost(host))
}

func sharedIP(raw string) bool {
	addr, err := netip.ParseAddr(raw)
	return err == nil && api.SharedAddress(addr.Unmap())
}

// forwardedClientIP returns the client address of a proxied request. Proxies
// append the peer they saw, so only the entries from the right are vouched
// for: the first one that is not a trusted proxy is the client, and anything to
// its left is the client's own claim.
func (s *Server) forwardedClientIP(headers []string, remoteIP string) string {
	hops := strings.Split(strings.Join(headers, ","), ",")
	ip := remoteIP
	for i := len(hops) - 1; i >= 0; i-- {
		hop := hostOnly(hops[i])
		if hop == "" {
			continue
		}
		ip = hop
		if !s.deps.TrustedProxy(hop) {
			break
		}
	}
	return ip
}

func hostOnly(addr string) string {
	addr = strings.TrimSpace(addr)
	if addr == "" {
		return ""
	}
	if host, _, err := net.SplitHostPort(addr); err == nil {
		return strings.Trim(host, "[]")
	}
	return strings.Trim(addr, "[]")
}

// isLoopbackHost reports whether a request Host names this machine:
// localhost, *.localhost, or a loopback IP literal, with or without a port.
func isLoopbackHost(host string) bool {
	name := strings.TrimSuffix(strings.ToLower(hostOnly(host)), ".")
	return name == "localhost" || strings.HasSuffix(name, ".localhost") || isLoopbackIP(name)
}

func isLoopbackIP(raw string) bool {
	ip := net.ParseIP(raw)
	if ip == nil {
		return false
	}
	return ip.IsLoopback()
}

// dispatch routes the request to an API route or the static host. Browser
// HTML navigations (GET/HEAD, non-asset path, explicit text/html Accept)
// delegate to the static host before API route lookup, so direct navigation
// to a path that matches or shares an API prefix receives the SPA shell when
// a static host is configured; API clients keep API routes and JSON errors.
// A public picture link opened in the address bar shows its picture.
func (s *Server) dispatch(w http.ResponseWriter, r *http.Request, requestID string, ci auth.ClientInfo) {
	if s.staticHandler != nil && isHTMLNavigation(r) && !strings.HasPrefix(r.URL.Path, publicMediaPrefix) {
		if s.toStartUI(w, r, requestID, ci) {
			return
		}
		s.staticHandler.ServeHTTP(w, r)
		return
	}
	match, allowed, knownPath := s.registry.lookup(r.Method, r.URL.Path)
	if match == nil {
		if knownPath {
			sort.Strings(allowed)
			w.Header().Set("Allow", strings.Join(allowed, ", "))
			s.writeError(w, r, requestID, newStatusError(http.StatusMethodNotAllowed,
				apperr.CodeValidation, "method not allowed", nil))
			return
		}
		if s.apiFirstSegs[firstSegment(r.URL.Path)] {
			s.writeError(w, r, requestID, apperr.NotFound("not found"))
			return
		}
		if s.staticHandler != nil {
			s.staticHandler.ServeHTTP(w, r)
			return
		}
		s.writeError(w, r, requestID, apperr.NotFound("not found"))
		return
	}

	rt := match.route
	c := &Call{
		Context:        r.Context(),
		Client:         ci,
		RequestID:      requestID,
		Params:         match.params,
		ResponseWriter: w,
		Request:        r,
		srv:            s,
	}

	// Answers are a profile's data: only the routes that say so may be kept.
	w.Header().Set("Cache-Control", "no-store")
	switch rt.Access {
	case AccessPublic:
		if rt.Path == authStatusPath {
			s.tryStatusSession(c)
		} else {
			s.tryAuthenticate(c)
		}
		if !c.Authenticated && !c.StepUpRequired && rt.Path == authStatusPath {
			if err := s.tryAutoEnter(c); err != nil {
				s.writeError(w, r, requestID, err)
				return
			}
		}
	case AccessSession:
		allowSignalDrift := rt.Path == stepUpPath
		if err := s.authenticate(c, allowSignalDrift); err != nil {
			s.writeError(w, r, requestID, err)
			return
		}
		if rt.Path == stepUpPath {
			// Step-up is space-less: a drifted or broken profile space must
			// still be able to rebind the session signals.
			break
		}
		sp, release, err := s.pinSpace(c)
		if err != nil {
			s.writeError(w, r, requestID, err)
			return
		}
		defer release()
		c.Space = sp
		s.noteClientAddress(c)
	case AccessAdmin:
		if err := s.authenticate(c, false); err != nil {
			s.writeError(w, r, requestID, err)
			return
		}
		if !c.Auth.Account.IsAdmin {
			s.writeError(w, r, requestID, apperr.Forbidden("admin required"))
			return
		}
	default:
		s.writeError(w, r, requestID, apperr.Internal(fmt.Errorf("httpapi: unknown route access %q", rt.Access)))
		return
	}

	if rt.Stream {
		if c.Authenticated {
			ctx, done := s.streams.track(c.Context, c.Auth.Account.ID, c.Auth.FamilyID)
			defer done()
			c.Context = ctx
		}
		if err := rt.invokeStream(c); err != nil {
			if c.wroteResponse() {
				s.logger().Error("http stream handler failed after response started",
					"request_id", requestID, "method", r.Method, "path", loggedPath(r), "error", err)
				return
			}
			s.writeError(w, r, requestID, err)
		}
		return
	}
	res, err := rt.invoke(c)
	if err != nil {
		s.writeError(w, r, requestID, err)
		return
	}
	if nc, ok := res.(interface{ NoContent() bool }); ok && nc.NoContent() {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	writeJSON(w, res)
}

// isHTMLNavigation reports whether r is a browser HTML navigation: GET or
// HEAD, a path without a static asset extension, and an Accept header
// explicitly accepting text/html with a non-zero quality value.
func isHTMLNavigation(r *http.Request) bool {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		return false
	}
	if statichost.IsStaticAssetPath(r.URL.Path) {
		return false
	}
	return statichost.AcceptsHTML(strings.Join(r.Header.Values("Accept"), ","))
}

// wroteResponse reports whether the status writer already sent headers.
func (c *Call) wroteResponse() bool {
	if w, ok := c.ResponseWriter.(interface{ Wrote() bool }); ok {
		return w.Wrote()
	}
	return false
}

// Flush pushes any buffered bytes to the client for streaming handlers.
func (c *Call) Flush() {
	if f, ok := c.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

// authenticate resolves the access + device cookies to an AuthContext. When
// the access cookie is missing or no longer valid but a refresh cookie is
// present, it transparently rotates the family through Auth.Refresh (honoring
// rotation, grace replay, device binding, and revocation rules), writes the
// replacement cookies, and resolves the new access token. When allowSignalDrift
// is set (step-up route) signal drift yields an identity instead of 403
// step_up_required; hard credential failures still reject. A refusal leaves the
// cookies alone: the browser may have signed in again while this request was
// under way, and clearing would take the new session's cookies.
func (s *Server) authenticate(c *Call, allowSignalDrift bool) error {
	if s.deps.Auth == nil {
		return apperr.Internal(errors.New("httpapi: auth manager is not configured"))
	}
	access := cookieValue(c.Request, cookieAccess)
	device := cookieValue(c.Request, cookieDevice)
	if access != "" {
		ac, stepUpRequired, err := s.deps.Auth.ResolveSession(c.Context, access, device, c.Client)
		if err == nil {
			if stepUpRequired && !allowSignalDrift {
				return apperr.StepUpRequired("session signals changed; password step-up required")
			}
			c.Auth = ac
			c.Authenticated = true
			return nil
		}
		if !apperr.Is(err, apperr.CodeUnauthorized) {
			return err
		}
	}
	return s.authenticateViaRefresh(c, allowSignalDrift, access != "")
}

func (s *Server) authenticateViaRefresh(c *Call, allowSignalDrift, hadAccess bool) error {
	refreshToken := cookieValue(c.Request, cookieRefresh)
	if refreshToken == "" {
		if hadAccess {
			return apperr.Unauthorized("invalid or expired access token")
		}
		return apperr.Unauthorized("authentication required")
	}
	ac, stepUpRequired, err := s.viaRefresh(c)
	if err != nil {
		return err
	}
	if stepUpRequired && !allowSignalDrift {
		return apperr.StepUpRequired("session signals changed; password step-up required")
	}
	c.Auth = ac
	c.Authenticated = true
	return nil
}

// viaRefresh rotates the caller's session family through the refresh cookie,
// writes the replacement cookies, and resolves the new access token, reporting
// signal drift. Callers decide whether drift rejects or only marks step-up.
func (s *Server) viaRefresh(c *Call) (auth.AuthContext, bool, error) {
	refreshToken := cookieValue(c.Request, cookieRefresh)
	deviceID := cookieValue(c.Request, cookieDevice)
	sess, err := s.deps.Auth.Refresh(c.Context, refreshToken, deviceID, c.Client)
	if err != nil {
		return auth.AuthContext{}, false, err
	}
	c.SetSessionCookies(sess)
	return s.deps.Auth.ResolveSession(c.Context, sess.AccessToken, sess.DeviceID, c.Client)
}

// tryAutoEnter asks the auth manager for an automatic session for
// the sole active passwordless admin and installs its cookies + caller
// identity. GET /auth/status is its only caller: it is the sign-in step of a
// passwordless install, so an ended session is refused everywhere else, as with
// a password.
func (s *Server) tryAutoEnter(c *Call) error {
	if s.deps.Auth == nil {
		return apperr.Internal(errors.New("httpapi: auth manager is not configured"))
	}
	// Another website, or another program's page on this computer (same-site), is
	// loading this URL; it must not act as the user. Browsers that do not send
	// Sec-Fetch-Site are judged by Origin and Referer.
	switch strings.ToLower(c.Request.Header.Get("Sec-Fetch-Site")) {
	case "", "same-origin", "none":
	default:
		return nil
	}
	if s.namesOtherOrigin(c.Request) {
		return nil
	}
	sess, entered, err := s.deps.Auth.AutoEnter(c.Context, c.Client)
	if err != nil {
		return err
	}
	if !entered {
		return nil
	}
	c.SetSessionCookies(sess)
	c.Auth = auth.AuthContext{Account: sess.Account, FamilyID: sess.FamilyID}
	c.Authenticated = true
	return nil
}

// tryStatusSession resolves the caller's own session cookies for GET
// /auth/status. A valid family whose UA/IP-prefix signals drifted sets
// Call.StepUpRequired without authenticating the caller or exposing account
// data, so the public status response can report step-up. When the access
// cookie is missing or expired but a valid refresh cookie exists, the family
// rotates like session routes (writing replacement cookies) and is resolved
// again so drift after access expiry still reports step-up. Failures leave the
// caller anonymous; passwordless auto-enter is handled by the dispatcher and never
// runs for a drifted family.
func (s *Server) tryStatusSession(c *Call) {
	if s.deps.Auth == nil {
		return
	}
	access := cookieValue(c.Request, cookieAccess)
	if access != "" {
		device := cookieValue(c.Request, cookieDevice)
		ac, stepUpRequired, err := s.deps.Auth.ResolveSession(c.Context, access, device, c.Client)
		if err == nil {
			if stepUpRequired {
				c.StepUpRequired = true
				return
			}
			c.Auth = ac
			c.Authenticated = true
			return
		}
		if !apperr.Is(err, apperr.CodeUnauthorized) {
			// Hard credential verdicts (for example device mismatch) stay
			// anonymous and never trigger refresh-side revocation here.
			return
		}
	}
	if cookieValue(c.Request, cookieRefresh) == "" {
		return
	}
	ac, stepUpRequired, err := s.viaRefresh(c)
	if err != nil {
		return
	}
	if stepUpRequired {
		c.StepUpRequired = true
		return
	}
	c.Auth = ac
	c.Authenticated = true
}

// tryAuthenticate populates Call.Auth when cookies resolve, ignoring failures.
func (s *Server) tryAuthenticate(c *Call) {
	if s.deps.Auth == nil {
		return
	}
	access := cookieValue(c.Request, cookieAccess)
	if access == "" {
		return
	}
	device := cookieValue(c.Request, cookieDevice)
	ac, err := s.deps.Auth.Authenticate(c.Context, access, device, c.Client)
	if err != nil {
		return
	}
	c.Auth = ac
	c.Authenticated = true
}

// pinSpace resolves and pins the caller's space, retrying once on a closing
// space and mapping a persistent busy verdict to 503.
func (s *Server) pinSpace(c *Call) (*space.Space, func(), error) {
	return s.pinAccountSpace(c.Context, c.Auth.Account.ID)
}

// pinAccountSpace pins one account's space until the returned release runs.
func (s *Server) pinAccountSpace(ctx context.Context, accountID string) (*space.Space, func(), error) {
	if s.deps.Spaces == nil {
		return nil, nil, apperr.Internal(errors.New("httpapi: space manager is not configured"))
	}
	var (
		sp      *space.Space
		release func()
		err     error
	)
	for attempt := 0; attempt < 2; attempt++ {
		sp, release, err = s.deps.Spaces.BeginUse(ctx, accountID)
		if err == nil {
			return sp, release, nil
		}
		if apperr.Is(err, apperr.CodeBusy) {
			continue
		}
		if errors.Is(err, storage.ErrSchemaTooOld) || errors.Is(err, storage.ErrSchemaTooNew) {
			return nil, nil, err
		}
		if errors.Is(err, space.ErrOpenFailed) {
			return nil, nil, newStatusError(http.StatusServiceUnavailable, apperr.CodeBusy,
				"profile space is unavailable", nil)
		}
		return nil, nil, err
	}
	if err != nil {
		return nil, nil, &statusError{
			status: http.StatusServiceUnavailable,
			err:    apperr.Busy("space is closing; retry shortly"),
		}
	}
	return sp, release, nil
}

// configString reads a string at a dotted path from resolved config values.
func configBool(values map[string]any, path string) bool {
	v, _ := config.GetPath(values, path)
	on, _ := v.(bool)
	return on
}

func configString(values map[string]any, path string) (string, bool) {
	v, ok := config.GetPath(values, path)
	if !ok || v == nil {
		return "", false
	}
	s, ok := v.(string)
	return s, ok
}
