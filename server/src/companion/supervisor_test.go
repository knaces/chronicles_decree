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
	sup.probe = func(context.Context, string) Health { return Health{} }
	sup.Start()
	time.Sleep(30 * time.Millisecond)
	sup.Close()
	sup.Close()
}

// TestProbeReadiness pins the health contract: 2xx is alive, `ready: false`
// (missing llmlingua) or `status: "not_ready"` is alive-but-unready, and an
// older `{"status":"ok"}` body counts as ready.
func TestProbeReadiness(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name  string
		code  int
		body  string
		alive bool
		ready bool
	}{
		{"ready", 200, `{"status":"ok","ready":true}`, true, true},
		{"legacy body", 200, `{"status":"ok","models":[]}`, true, true},
		{"no body", 200, ``, true, true},
		{"not ready flag", 200, `{"status":"ok","ready":false,"error":"llmlingua is not installed"}`, true, false},
		{"not ready status", 200, `{"status":"not_ready","error":"missing"}`, true, false},
		{"server error", 503, `{"status":"error"}`, false, false},
	}
	for _, tc := range cases {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(tc.code)
			_, _ = w.Write([]byte(tc.body))
		}))
		health := Probe(context.Background(), server.Client(), server.URL+"/health")
		server.Close()
		if health.Alive != tc.alive || health.Ready != tc.ready {
			t.Errorf("%s: health = %+v, want alive=%v ready=%v", tc.name, health, tc.alive, tc.ready)
		}
		if !health.Ready && tc.body != "" && health.Detail == "" && tc.alive {
			t.Errorf("%s: expected the companion's error detail", tc.name)
		}
	}

	// A dead endpoint is not alive.
	health := Probe(context.Background(), nil, "http://127.0.0.1:1/health")
	if health.Alive || health.Ready {
		t.Fatalf("dead endpoint = %+v", health)
	}
}

// TestMarkAliveTracksReadiness pins that an alive-but-unready companion is
// never treated as a crash: failure counters reset and only readiness flips.
func TestMarkAliveTracksReadiness(t *testing.T) {
	t.Parallel()
	sup := New(Config{Enabled: true}, nil)
	sup.failures = 4
	sup.backoff = 10 * time.Second
	if wasUnready := sup.markAlive(Health{Alive: true, Ready: false, Detail: "missing"}); wasUnready {
		t.Fatal("first not-ready probe should report a transition")
	}
	if sup.backoff != 0 || sup.failures != 0 || !sup.unready {
		t.Fatalf("state = backoff %v failures %d unready %v", sup.backoff, sup.failures, sup.unready)
	}
	if wasUnready := sup.markAlive(Health{Alive: true, Ready: false}); !wasUnready {
		t.Fatal("second not-ready probe should not log again")
	}
	if wasUnready := sup.markAlive(Health{Alive: true, Ready: true}); !wasUnready || sup.unready {
		t.Fatal("recovery should report one transition and clear the flag")
	}
}

// TestBackoffSlowsAfterRepeatedFailures pins the restart pacing: 2s doubling to
// 30s, then a five-minute retry so a broken companion stops restarting often.
func TestBackoffSlowsAfterRepeatedFailures(t *testing.T) {
	t.Parallel()
	sup := New(Config{Enabled: true}, nil)
	var steps []time.Duration
	for i := 0; i < slowBackoffAfterFails; i++ {
		sup.backoffStep()
		steps = append(steps, sup.backoff)
	}
	if steps[0] != 2*time.Second || steps[1] != 4*time.Second || steps[3] != 16*time.Second {
		t.Fatalf("backoff steps = %v", steps)
	}
	if steps[slowBackoffAfterFails-1] != slowBackoff {
		t.Fatalf("final backoff = %v, want %v", steps[slowBackoffAfterFails-1], slowBackoff)
	}
	sup.backoffStep()
	if sup.backoff != slowBackoff {
		t.Fatalf("backoff after slow threshold = %v", sup.backoff)
	}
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
