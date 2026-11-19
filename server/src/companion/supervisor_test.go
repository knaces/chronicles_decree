package companion

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"testing"
	"time"
)

func TestEndpoint(t *testing.T) {
	t.Parallel()
	if got := Endpoint("127.0.0.1", 8099); got != "http://127.0.0.1:8099" {
		t.Fatalf("endpoint = %q", got)
	}
	if got := Endpoint("0.0.0.0", 9000); got != "http://127.0.0.1:9000" {
		t.Fatalf("wildcard endpoint = %q", got)
	}
	if got := Endpoint("", 0); got != "http://127.0.0.1:8099" {
		t.Fatalf("default endpoint = %q", got)
	}
}

func TestPythonOverride(t *testing.T) {
	t.Parallel()
	if got := Python("", "/custom/python"); got != "/custom/python" {
		t.Fatalf("override = %q", got)
	}
	if got := Python("", ""); got == "" {
		t.Fatal("interpreter discovery returned empty")
	}
}

// TestSupervisorMissingScript pins that a missing companion does not panic
// and Close is idempotent.
func TestSupervisorMissingScript(t *testing.T) {
	t.Parallel()
	sup := New(Config{
		Enabled: true, Host: "127.0.0.1", Port: 8099,
		Script: "", Python: "python",
		Interval: 10 * time.Millisecond, HealthTimeout: 20 * time.Millisecond,
		StartupGrace: 50 * time.Millisecond,
	}, func(string, ...any) {})
	sup.health = func(context.Context, string) bool { return false }
	sup.Start()
	time.Sleep(30 * time.Millisecond)
	sup.Close()
	sup.Close()
}

// TestRequestShutdown pins the handshake: POST /shutdown with this
// instance's token, which an external companion cannot satisfy.
func TestRequestShutdown(t *testing.T) {
	t.Parallel()
	var gotPath, gotToken string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotToken = r.Header.Get("X-Shutdown-Token")
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()

	u, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(u.Port())
	if err != nil {
		t.Fatal(err)
	}
	sup := New(Config{Host: u.Hostname(), Port: port, HealthTimeout: time.Second}, nil)
	if sup.shutdownToken == "" {
		t.Fatal("shutdown token is empty")
	}
	sup.requestShutdown()
	if gotPath != "/shutdown" {
		t.Fatalf("path = %q", gotPath)
	}
	if gotToken != sup.shutdownToken {
		t.Fatalf("token = %q, want %q", gotToken, sup.shutdownToken)
	}
}

func TestShutdownTokensAreUnique(t *testing.T) {
	t.Parallel()
	a := New(Config{}, nil)
	b := New(Config{}, nil)
	if a.shutdownToken == "" || a.shutdownToken == b.shutdownToken {
		t.Fatalf("tokens must be non-empty and unique: %q %q", a.shutdownToken, b.shutdownToken)
	}
}
