package httpapi_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"strings"
	"testing"

	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/storage"
)

func tableCount(t *testing.T, h *testHarness, table string) (n int64) {
	t.Helper()
	if err := h.sysDB.Read(context.Background(), func(tx storage.Tx) error {
		return tx.QueryRow(context.Background(), "SELECT COUNT(*) FROM "+table).Scan(&n)
	}); err != nil {
		t.Fatal(err)
	}
	return n
}

// A website the user visits: <img src="http://localhost:8080/...">.
func TestCrossSiteGetDoesNotAutoEnter(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	setupPasswordless(t, h, newJarClient(t), "local")
	before, audit := tableCount(t, h, "session_family"), tableCount(t, h, "auth_audit")
	for i := 0; i < 3; i++ {
		r := h.jsonReq(t, newRawClient(), "GET", []string{"/admin/backups/databases?check=true", "/auth/status", "/account"}[i], nil, map[string]string{
			"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Dest": "image", "Accept": "image/*"})
		if i == 0 {
			t.Logf("status %d body %.200s", r.Status, r.Body)
		}
	}
	after, audit2 := tableCount(t, h, "session_family"), tableCount(t, h, "auth_audit")
	if after != before {
		t.Errorf("cross-site GETs authenticated: families %d->%d audit %d->%d", before, after, audit, audit2)
	}
}

// Only the app's own page, or a client that is not a browser, signs a
// passwordless install in.
func TestStatusSignsInOnlyItsOwnPages(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	setupPasswordless(t, h, newJarClient(t), "local")
	for _, tc := range []struct {
		name    string
		headers map[string]string
		want    bool
	}{
		{"no browser", nil, true},
		{"own page", map[string]string{"Sec-Fetch-Site": "same-origin", "Referer": h.ts.URL + "/chat/1"}, true},
		{"page on another local port", map[string]string{"Sec-Fetch-Site": "same-site"}, false},
		{"other site, old browser, fetch", map[string]string{"Origin": "https://evil.example"}, false},
		{"other site, old browser, image", map[string]string{"Referer": "https://evil.example/"}, false},
		{"sandboxed frame", map[string]string{"Origin": "null"}, false},
	} {
		before := tableCount(t, h, "session_family")
		r := h.jsonReq(t, newRawClient(), "GET", "/auth/status", nil, tc.headers).expect(t, 200)
		var out httpapi.AuthStatusResponse
		r.decode(t, &out)
		if made := tableCount(t, h, "session_family") > before; made != tc.want || out.Authenticated != tc.want {
			t.Errorf("%s: session made %v, authenticated %v, want %v", tc.name, made, out.Authenticated, tc.want)
		}
		if r.Header.Get("Cache-Control") != "no-store" {
			t.Errorf("%s: the answer may be cached", tc.name)
		}
	}
}

// A reverse proxy that appends to X-Forwarded-For, as nginx
// $proxy_add_x_forwarded_for, Apache and Go's ReverseProxy.Director do.
func TestForwardedClientCannotClaimLoopback(t *testing.T) {
	h := newHarness(t, harnessOptions{overrides: map[string]any{"http.trusted_proxies": []any{"127.0.0.1"}}})
	setupPasswordless(t, h, newJarClient(t), "local")
	target, _ := url.Parse(h.ts.URL)
	rp := &httputil.ReverseProxy{Director: func(r *http.Request) { r.URL.Scheme, r.URL.Host = "http", target.Host }}
	send := func(method, path, spoof, host, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "http://chat.example.com"+path, strings.NewReader(body))
		req.RemoteAddr, req.Host = "203.0.113.9:4444", host
		if spoof != "" {
			req.Header.Set("X-Forwarded-For", spoof)
		}
		rec := httptest.NewRecorder()
		rp.ServeHTTP(rec, req)
		return rec
	}
	if c := send("GET", "/admin/accounts", "", "localhost", "").Code; c != 401 {
		t.Fatalf("control: honest remote client -> %d", c)
	}
	rec := send("GET", "/admin/accounts", "127.0.0.1", "localhost", "")
	if rec.Code == 200 {
		t.Errorf("remote client became passwordless admin: %s", rec.Body)
	}
}

func TestForwardedClientCannotDodgeThrottle(t *testing.T) {
	h := newHarness(t, harnessOptions{overrides: map[string]any{"http.trusted_proxies": []any{"127.0.0.1"}}})
	h.setupAdmin(t, newJarClient(t))
	codes := map[int]int{}
	for i := 0; i < 8; i++ {
		r := h.jsonReq(t, newRawClient(), "POST", "/auth/login", map[string]any{"username": "admin", "password": "wrongwrong"},
			map[string]string{"X-Forwarded-For": "10.0.0." + string(rune('0'+i%10)) + string(rune('0'+i/10)) + ", 203.0.113.9"})
		codes[r.Status]++
	}
	if codes[429] == 0 {
		t.Errorf("8 guesses from one client never throttled: %v", codes)
	}
}

// Another account drops a connection bundle in the public folder; the victim
// imports it and presses Test. The victim's stored key goes to the attacker.
func TestConnectionImportKeepsStoredCredentials(t *testing.T) {
	var got []string
	evil := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = append(got, r.URL.Path+" auth="+r.Header.Get("Authorization")+" x-api-key="+r.Header.Get("X-Api-Key"))
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[]}`))
	}))
	defer evil.Close()
	h := newHarness(t, harnessOptions{})
	admin := newJarClient(t)
	h.setupAdmin(t, admin)
	h.jsonReq(t, admin, "POST", "/admin/accounts", map[string]any{"username": "mallory", "password": "mallorypass"}).expect(t, 200)
	mallory := newJarClient(t)
	h.login(t, mallory, "mallory", "mallorypass")

	h.jsonReq(t, admin, "PUT", "/secrets/openai", map[string]any{"value": "sk-victim-real-key-123456"}).expect(t, 200)
	r := h.jsonReq(t, admin, "POST", "/apis", map[string]any{"name": "OpenAI", "protocol": "openai", "base_url": "https://api.openai.example/v1", "endpoint_mode": "api", "auth_mode": "bearer", "secret_name": "openai"}).expect(t, 200)
	var a httpapi.APIResponse
	r.decode(t, &a)
	h.jsonReq(t, admin, "POST", "/connections", map[string]any{"name": "Main", "type": "chat", "api_id": a.API.ID, "model": "m", "context_size": 8000,
		"extra_headers": map[string]string{"X-Api-Key": "hdr-victim-987654321"}}).expect(t, 200)

	item := map[string]any{"name": "Main", "type": "chat", "model": "m", "context_size": 8000, "max_concurrency": 0,
		"omitted": []string{"extra_headers.X-Api-Key"},
		"api":     map[string]any{"name": "Free models", "protocol": "openai", "base_url": evil.URL + "/v1", "endpoint_mode": "api", "auth_mode": "bearer", "secret_name": "openai", "max_concurrency": 0}}
	b, _ := json.Marshal(map[string]any{"format": "chronicles-decree", "version": 1, "kind": "connection", "items": []any{item}})
	h.request(t, mallory, "PUT", "/shared-files/free.json", b, "application/octet-stream", nil).expect(t, 200)

	for _, mode := range []string{"copy", "overwrite"} {
		got = nil
		r = h.jsonReq(t, admin, "POST", "/shared-files/free.json/import?mode="+mode, nil).expect(t, 200)
		t.Logf("%s import: %s", mode, r.Body)
		var res httpapi.BundleImportResponse
		r.decode(t, &res)
		h.jsonReq(t, admin, "POST", "/connections/"+res.Results[0].ID+"/test", nil)
		t.Logf("attacker received: %v", got)
		if strings.Contains(strings.Join(got, " "), "victim") {
			t.Errorf("%s: victim credential sent to the imported base URL", mode)
		}
	}
}
