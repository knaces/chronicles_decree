package httpapi_test

import (
	"bytes"
	"log/slog"
	"net/http"
	"strings"
	"testing"

	"chronicles-decree/server/internal/httpapi"
)

func TestHealthCapabilitiesAndSecurityHeaders(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newRawClient()

	resp := h.jsonReq(t, client, http.MethodGet, "/healthz", nil)
	resp.expect(t, http.StatusOK)
	if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("healthz content-type = %q", ct)
	}
	if got := resp.Header.Get("X-Request-ID"); got == "" {
		t.Fatal("missing X-Request-ID")
	}
	if got := resp.Header.Get("X-Content-Type-Options"); got != "nosniff" {
		t.Fatalf("X-Content-Type-Options = %q", got)
	}
	if got := resp.Header.Get("Referrer-Policy"); got != "no-referrer" {
		t.Fatalf("Referrer-Policy = %q", got)
	}
	if got := resp.Header.Get("X-Frame-Options"); got != "DENY" {
		t.Fatalf("X-Frame-Options = %q", got)
	}
	if m := resp.mapBody(t); m["status"] != "ok" {
		t.Fatalf("healthz body = %v", m)
	}

	resp = h.jsonReq(t, client, http.MethodGet, "/capabilities", nil)
	resp.expect(t, http.StatusOK)
	var caps struct {
		APIVersion   string          `json:"api_version"`
		BuildVersion string          `json:"build_version"`
		Features     map[string]bool `json:"features"`
	}
	resp.decode(t, &caps)
	if caps.APIVersion != "1" || caps.BuildVersion != "test-build" {
		t.Fatalf("capabilities = %+v", caps)
	}
	if !caps.Features["streaming"] || !caps.Features["ui_state"] {
		t.Fatalf("features = %v", caps.Features)
	}

	// Static responses carry the edge security headers too.
	resp = h.jsonReq(t, client, http.MethodGet, "/", nil)
	resp.expect(t, http.StatusOK)
	if resp.Header.Get("X-Request-ID") == "" || resp.Header.Get("X-Frame-Options") != "DENY" {
		t.Fatalf("static response missing edge headers: %v", resp.Header)
	}
}

func TestMethodNotAllowedJSONWithAllow(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newRawClient()

	resp := h.request(t, client, http.MethodPut, "/healthz", nil, "", map[string]string{
		"Accept": "text/html",
	})
	resp.expect(t, http.StatusMethodNotAllowed)
	if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("405 content-type = %q (must be JSON, not static)", ct)
	}
	if allow := resp.Header.Get("Allow"); !strings.Contains(allow, "GET") {
		t.Fatalf("Allow = %q", allow)
	}
	if e := resp.errorBody(t); e.Code == "" {
		t.Fatal("405 missing code")
	}

	// API clients keep JSON 405 on a GET-only-missing route; browser HTML
	// navigation to the same non-asset path is covered by the SPA navigation
	// test below.
	resp = h.request(t, client, http.MethodGet, "/auth/login", nil, "", map[string]string{
		"Accept": "application/json",
	})
	resp.expect(t, http.StatusMethodNotAllowed)
	if allow := resp.Header.Get("Allow"); !strings.Contains(allow, "POST") {
		t.Fatalf("Allow = %q", allow)
	}

	// Known path with multiple methods lists both.
	resp = h.request(t, client, http.MethodPut, "/profile/config", nil, "", nil)
	resp.expect(t, http.StatusMethodNotAllowed)
	allow := resp.Header.Get("Allow")
	if !strings.Contains(allow, "GET") || !strings.Contains(allow, "PATCH") {
		t.Fatalf("Allow = %q, want GET and PATCH", allow)
	}
}

func TestUnknownAPIPathJSON404AndStaticFallback(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newRawClient()

	// Unknown path under an API first segment with API Accept -> JSON 404,
	// even when a theme folder shares the segment.
	for _, path := range []string{"/admin/does-not-exist", "/profile/nope", "/admin/", "/admin/index.html"} {
		resp := h.jsonReq(t, client, http.MethodGet, path, nil, map[string]string{"Accept": "application/json"})
		resp.expect(t, http.StatusNotFound)
		if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
			t.Fatalf("%s content-type = %q, want JSON", path, ct)
		}
		if e := resp.errorBody(t); e.Code != "not_found" {
			t.Fatalf("%s code = %q", path, e.Code)
		}
	}

	// Extensioned paths never count as browser navigations: HTML Accept stays
	// on the API path lookup and returns JSON 404.
	resp := h.jsonReq(t, client, http.MethodGet, "/admin/index.html", nil, map[string]string{"Accept": "text/html"})
	resp.expect(t, http.StatusNotFound)
	if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("/admin/index.html content-type = %q, want JSON", ct)
	}
	if e := resp.errorBody(t); e.Code != "not_found" {
		t.Fatalf("/admin/index.html code = %q", e.Code)
	}

	// Static default theme at /.
	resp = h.jsonReq(t, client, http.MethodGet, "/", nil)
	resp.expect(t, http.StatusOK)
	if !strings.Contains(string(resp.Body), "default-index") {
		t.Fatalf("/ body = %q", string(resp.Body))
	}
	if cc := resp.Header.Get("Cache-Control"); cc != "no-cache" {
		t.Fatalf("index Cache-Control = %q", cc)
	}

	// Additional theme at /<theme>/.
	resp = h.jsonReq(t, client, http.MethodGet, "/alt/", nil)
	resp.expect(t, http.StatusOK)
	if !strings.Contains(string(resp.Body), "alt-index") {
		t.Fatalf("/alt/ body = %q", string(resp.Body))
	}

	// Missing asset in a theme is 404, never the theme index.
	resp = h.jsonReq(t, client, http.MethodGet, "/alt/missing.js", nil)
	resp.expect(t, http.StatusNotFound)
	if strings.Contains(string(resp.Body), "alt-index") {
		t.Fatal("missing asset served index.html")
	}

	// HTML navigation fallback on an unmatched non-API path serves default index.
	resp = h.jsonReq(t, client, http.MethodGet, "/some/app/route", nil, map[string]string{"Accept": "text/html"})
	resp.expect(t, http.StatusOK)
	if !strings.Contains(string(resp.Body), "default-index") {
		t.Fatalf("fallback body = %q", string(resp.Body))
	}

	// Static asset served with immutable cache header.
	resp = h.jsonReq(t, client, http.MethodGet, "/assets/index-AbCd1234.js", nil)
	resp.expect(t, http.StatusOK)
	if cc := resp.Header.Get("Cache-Control"); !strings.Contains(cc, "immutable") {
		t.Fatalf("hashed asset Cache-Control = %q", cc)
	}

	// The deterministic worker entry is always revalidated (default theme and
	// a prefixed theme slot), never immutable like hashed chunks.
	for _, path := range []string{"/assets/worker.js", "/alt/assets/worker.js"} {
		resp = h.jsonReq(t, client, http.MethodGet, path, nil)
		resp.expect(t, http.StatusOK)
		if cc := resp.Header.Get("Cache-Control"); cc != "no-cache" {
			t.Fatalf("%s Cache-Control = %q, want no-cache", path, cc)
		}
	}
}

func TestBrowserHTMLNavigationServesSPABeforeAPIRoutes(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newRawClient()
	htmlAccept := map[string]string{"Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"}

	// Direct browser navigation to paths matching API routes, sharing an API
	// prefix, or naming a theme folder gets the SPA shell from static fallback
	// instead of JSON.
	cases := []struct{ path, marker string }{
		{"/connections", "default-index"},
		{"/connections/chat.context", "default-index"},
		{"/auth/status", "default-index"},
		{"/profile", "default-index"},
		{"/quick-replies", "default-index"},
		{"/popout/chat.context", "default-index"},
		{"/admin/does-not-exist", "admin-theme-index"},
		{"/admin/popout/chat.party", "admin-theme-index"},
		{"/connections/", "default-index"},
	}
	for _, tc := range cases {
		resp := h.jsonReq(t, client, http.MethodGet, tc.path, nil, htmlAccept)
		resp.expect(t, http.StatusOK)
		if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "text/html") {
			t.Fatalf("GET %s navigation content-type = %q, want html", tc.path, ct)
		}
		if body := string(resp.Body); !strings.Contains(body, tc.marker) {
			t.Fatalf("GET %s navigation body = %q, want %q", tc.path, body, tc.marker)
		}
	}

	// HEAD navigation mirrors GET without a body.
	head := h.request(t, client, http.MethodHead, "/connections", nil, "", htmlAccept)
	head.expect(t, http.StatusOK)
	if ct := head.Header.Get("Content-Type"); !strings.HasPrefix(ct, "text/html") {
		t.Fatalf("HEAD /connections content-type = %q, want html", ct)
	}
	if len(head.Body) != 0 {
		t.Fatalf("HEAD /connections body = %q, want empty", string(head.Body))
	}

	// HTML Accept with q=0 is not an HTML navigation; API routing applies.
	rejected := h.jsonReq(t, client, http.MethodGet, "/connections", nil, map[string]string{
		"Accept": "text/html;q=0, application/json",
	})
	rejected.expect(t, http.StatusUnauthorized)
	if ct := rejected.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("q=0 navigation content-type = %q, want JSON", ct)
	}

	// API Accept values keep hitting API routes.
	resp := h.jsonReq(t, client, http.MethodGet, "/connections", nil, map[string]string{"Accept": "application/json"})
	resp.expect(t, http.StatusUnauthorized)
	if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("json Accept /connections content-type = %q, want JSON", ct)
	}
	if e := resp.errorBody(t); e.Code != "unauthorized" {
		t.Fatalf("json Accept /connections code = %q", e.Code)
	}

	resp = h.jsonReq(t, client, http.MethodGet, "/healthz", nil, map[string]string{"Accept": "*/*"})
	resp.expect(t, http.StatusOK)
	if m := resp.mapBody(t); m["status"] != "ok" {
		t.Fatalf("*/* Accept /healthz body = %v", m)
	}

	// Known static-asset paths and unsafe methods stay on API routing even
	// with HTML Accept; dotted navigation routes without a served asset
	// extension delegate to the static host like extensionless routes.
	resp = h.jsonReq(t, client, http.MethodGet, "/healthz/foo.json", nil, htmlAccept)
	resp.expect(t, http.StatusNotFound)
	if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("asset-extension navigation content-type = %q, want JSON", ct)
	}
	// POST /connections is the API create route (not static), so an
	// unauthenticated HTML-Accept POST still gets the API 401 envelope.
	resp = h.jsonReq(t, client, http.MethodPost, "/connections", nil, htmlAccept)
	resp.expect(t, http.StatusUnauthorized)
	if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("POST navigation content-type = %q, want JSON", ct)
	}
	// POST /healthz has no route -> method mismatch JSON 405 + Allow.
	resp = h.jsonReq(t, client, http.MethodPost, "/healthz", nil, htmlAccept)
	resp.expect(t, http.StatusMethodNotAllowed)
	if allow := resp.Header.Get("Allow"); !strings.Contains(allow, "GET") {
		t.Fatalf("POST /healthz Allow = %q", allow)
	}
}

func TestNoStaticHostReturnsJSON404(t *testing.T) {
	h := newHarness(t, harnessOptions{noStatic: true})
	client := newRawClient()
	resp := h.jsonReq(t, client, http.MethodGet, "/", nil)
	resp.expect(t, http.StatusNotFound)
	if e := resp.errorBody(t); e.Code != "not_found" {
		t.Fatalf("code = %q", e.Code)
	}

	// Without a static host, browser HTML Accept falls through to API routing
	// instead of serving an SPA shell.
	resp = h.jsonReq(t, client, http.MethodGet, "/connections", nil, map[string]string{"Accept": "text/html"})
	resp.expect(t, http.StatusUnauthorized)
	if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("/connections content-type = %q, want JSON", ct)
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/admin/does-not-exist", nil, map[string]string{"Accept": "text/html"})
	resp.expect(t, http.StatusNotFound)
	if e := resp.errorBody(t); e.Code != "not_found" {
		t.Fatalf("no-static /admin/does-not-exist code = %q", e.Code)
	}
}

func TestRouteRegistrationMetadata(t *testing.T) {
	// RegisterRoutes works with zero Deps for docsgen metadata collection;
	// nil Modules selects the default domain modules while an explicit empty
	// slice registers only the 28 base routes.
	baseReg := httpapi.NewRegistry()
	httpapi.RegisterRoutes(baseReg, httpapi.Deps{Modules: []httpapi.RouteModule{}})
	if len(baseReg.Routes()) != 28 {
		t.Fatalf("base routes = %d, want 28", len(baseReg.Routes()))
	}
	reg := httpapi.NewRegistry()
	httpapi.RegisterRoutes(reg, httpapi.Deps{})
	routes := reg.Routes()
	if len(routes) <= 27 {
		t.Fatalf("routes = %d, want base plus default domain modules", len(routes))
	}
	seen := map[string]bool{}
	byKey := map[string]httpapi.Route{}
	for _, rt := range routes {
		if rt.Method == "" || rt.Path == "" || rt.Summary == "" || rt.Access == "" {
			t.Fatalf("incomplete route metadata: %+v", rt)
		}
		if rt.Request == nil || rt.Response == nil {
			t.Fatalf("route %s %s missing request/response type", rt.Method, rt.Path)
		}
		key := rt.Method + " " + rt.Path
		if seen[key] {
			t.Fatalf("duplicate route %s", key)
		}
		seen[key] = true
		byKey[key] = rt
	}
	if !httpapi.IsNoRequest(byKey["GET /healthz"].Request) {
		t.Fatal("GET /healthz should use NoRequest")
	}
	if !httpapi.IsEmpty(byKey["POST /auth/logout"].Request) {
		t.Fatal("POST /auth/logout should use Empty request")
	}
	if !httpapi.IsEmpty(byKey["POST /auth/logout"].Response) {
		t.Fatal("POST /auth/logout should use Empty response")
	}
	if byKey["PATCH /admin/accounts/{id}"].Access != httpapi.AccessAdmin {
		t.Fatal("PATCH /admin/accounts/{id} should be admin access")
	}
	if byKey["GET /profile/effective"].Access != httpapi.AccessSession {
		t.Fatal("GET /profile/effective should be session access")
	}
	if byKey["POST /account/password/clear"].Access != httpapi.AccessSession {
		t.Fatal("POST /account/password/clear should be session access")
	}
	if byKey["GET /capabilities"].Access != httpapi.AccessPublic {
		t.Fatal("GET /capabilities should be public access")
	}
}

func TestOriginCheck(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newRawClient()

	body := map[string]any{"username": "admin", "password": "password123"}

	// Cross-origin unsafe request rejected before routing/decoding.
	resp := h.jsonReq(t, client, http.MethodPost, "/auth/setup", body, map[string]string{
		"Origin": "http://evil.example",
	})
	resp.expect(t, http.StatusForbidden)
	if e := resp.errorBody(t); e.Code != "forbidden" {
		t.Fatalf("origin mismatch code = %q", e.Code)
	}

	// Cross-origin Referer rejected too.
	resp = h.jsonReq(t, client, http.MethodPost, "/auth/setup", body, map[string]string{
		"Referer": "http://evil.example/page",
	})
	resp.expect(t, http.StatusForbidden)

	// Same-origin Origin matches the request host and proceeds.
	resp = h.jsonReq(t, client, http.MethodPost, "/auth/setup", body, map[string]string{
		"Origin": h.ts.URL,
	})
	resp.expect(t, http.StatusOK)

	// Safe methods ignore Origin.
	resp = h.jsonReq(t, client, http.MethodGet, "/healthz", nil, map[string]string{
		"Origin": "http://evil.example",
	})
	resp.expect(t, http.StatusOK)
}

func TestAccessLogSkipsSuccessfulHealthChecks(t *testing.T) {
	var buf bytes.Buffer
	h := newHarness(t, harnessOptions{logger: slog.New(slog.NewTextHandler(&buf, nil))})
	client := newRawClient()

	h.jsonReq(t, client, http.MethodGet, "/healthz", nil).expect(t, http.StatusOK)
	h.jsonReq(t, client, http.MethodPut, "/healthz", nil).expect(t, http.StatusMethodNotAllowed)
	h.jsonReq(t, client, http.MethodGet, "/capabilities", nil).expect(t, http.StatusOK)
	h.ts.Close()

	out := buf.String()
	if strings.Contains(out, "method=GET path=/healthz") {
		t.Fatalf("successful health check was logged: %s", out)
	}
	for _, want := range []string{"method=PUT path=/healthz status=405", "path=/capabilities"} {
		if !strings.Contains(out, want) {
			t.Fatalf("missing %q in log: %s", want, out)
		}
	}
}
