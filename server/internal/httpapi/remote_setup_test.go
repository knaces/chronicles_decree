package httpapi_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// A published container port: the browser asks for localhost, the server sees
// the bridge gateway as the peer.
func TestFirstSetupThroughContainerPort(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	do := func(ip, method, path string, body map[string]any) (int, map[string]any) {
		t.Helper()
		var raw []byte
		if body != nil {
			raw, _ = json.Marshal(body)
		}
		req := httptest.NewRequest(method, path, bytes.NewReader(raw))
		req.RemoteAddr = ip + ":40000"
		req.Host = "localhost:8080"
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		h.edge.Handler().ServeHTTP(rec, req)
		var out map[string]any
		decodeRec(t, rec, &out)
		return rec.Code, out
	}
	const gateway = "172.17.0.1"
	status := func(ip string, allowed, code bool) {
		t.Helper()
		if _, got := do(ip, http.MethodGet, "/auth/status", nil); got["setup_allowed"] != allowed || (got["setup_code_required"] == true) != code {
			t.Fatalf("status from %s = %v", ip, got)
		}
	}
	status("127.0.0.1", true, false)
	status(gateway, true, true)

	setup := func(ip, code, password string, want int) {
		t.Helper()
		body := map[string]any{"username": "admin", "setup_code": code, "password": password}
		if got, out := do(ip, http.MethodPost, "/auth/setup", body); got != want {
			t.Fatalf("setup with code %q = %d %v, want %d", code, got, out, want)
		}
	}
	code := h.authMgr.SetupCode()
	setup(gateway, "", "correct horse", http.StatusForbidden)
	setup(gateway, "WRONG", "correct horse", http.StatusForbidden)
	setup("203.0.113.9", code, "", http.StatusBadRequest)
	for range 20 { // guessing locks the address out, even for the right code
		do("172.17.0.9", http.MethodPost, "/auth/setup", map[string]any{"username": "x", "password": "correct horse", "setup_code": "GUESS"})
	}
	setup("172.17.0.9", code, "correct horse", http.StatusTooManyRequests)
	setup(gateway, strings.ToLower(code[:4]+"-"+code[4:]), "correct horse", http.StatusOK)
	status(gateway, false, false)
	setup(gateway, code, "correct horse", http.StatusConflict)
	if got, out := do(gateway, http.MethodPost, "/auth/login", map[string]any{"username": "admin", "password": "correct horse"}); got != http.StatusOK {
		t.Fatalf("login = %d %v", got, out)
	}
}
