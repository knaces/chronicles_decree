package httpapi_test

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

// A local address alone is not enough: a website can point its name at it.
func TestLocalClientRequiresLocalHost(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	setupPasswordless(t, h, newJarClient(t), "local")
	for host, want := range map[string]bool{
		"localhost":           true,
		"LocalHost.:8080":     true,
		"app.localhost:8080":  true,
		"127.0.0.1:8080":      true,
		"[::1]:8080":          true,
		"[::1]":               true,
		"evil.example:8080":   false,
		"localhost.evil.com":  false,
		"evillocalhost":       true, // no website has a name without a dot
		"192.168.1.5:8080":    true, // the home network
		"127.0.0.1.nip.io:80": false,
		"":                    false,
	} {
		req := httptest.NewRequest(http.MethodGet, "/auth/status", nil)
		req.RemoteAddr = "127.0.0.1:5000"
		req.Host = host
		rec := httptest.NewRecorder()
		h.edge.Handler().ServeHTTP(rec, req)
		var body map[string]any
		decodeRec(t, rec, &body)
		if body["authenticated"] != want {
			t.Errorf("host %q authenticated = %v, want %v", host, body["authenticated"], want)
		}
	}
}
