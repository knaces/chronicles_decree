package main

import (
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"testing"
	"time"

	"chronicles-decree/server/internal/companion"
	"chronicles-decree/server/internal/space"
)

func TestParseOptionsTrustedProxies(t *testing.T) {
	t.Setenv(envTrustedProxies, "127.0.0.1, 10.0.0.0/8")
	opts, err := parseOptions(nil)
	if err != nil {
		t.Fatalf("parseOptions: %v", err)
	}
	if !opts.trustedProxiesSet || len(opts.trustedProxies) != 2 || opts.trustedProxies[0] != "127.0.0.1" || opts.trustedProxies[1] != "10.0.0.0/8" {
		t.Fatalf("trusted proxies from env = %+v (set=%v)", opts.trustedProxies, opts.trustedProxiesSet)
	}
	opts, err = parseOptions([]string{"-trusted-proxies", "192.168.0.0/16"})
	if err != nil {
		t.Fatalf("parseOptions flag: %v", err)
	}
	if !opts.trustedProxiesSet || len(opts.trustedProxies) != 1 || opts.trustedProxies[0] != "192.168.0.0/16" {
		t.Fatalf("trusted proxies from flag = %+v", opts.trustedProxies)
	}
	// Explicit empty flag clears trust.
	opts, err = parseOptions([]string{"-trusted-proxies", ""})
	if err != nil {
		t.Fatalf("parseOptions empty flag: %v", err)
	}
	if !opts.trustedProxiesSet || len(opts.trustedProxies) != 0 {
		t.Fatalf("trusted proxies empty flag = %+v (set=%v)", opts.trustedProxies, opts.trustedProxiesSet)
	}
}

func TestPolicyFromAppExplicitGraceZero(t *testing.T) {
	p := policyFromApp(map[string]any{
		"auth": map[string]any{"refresh_grace_seconds": float64(0)},
	})
	if !p.GraceSet || p.Grace != 0 {
		t.Fatalf("explicit grace zero policy = %+v", p)
	}
}

func TestCompressionStatusFollowsSidecar(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/health" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"ok","ready":true,"models":[],"default":"m"}`))
	}))
	defer srv.Close()
	u, err := url.Parse(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	host, portStr, err := net.SplitHostPort(u.Host)
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(portStr)
	if err != nil {
		t.Fatal(err)
	}
	comp := companion.New(companion.Config{Host: host, Port: port, HealthTimeout: time.Second}, time.Now, func(string, ...any) {})
	values := map[string]any{
		"compression": map[string]any{
			"server": map[string]any{"enabled": true, "endpoint": ""},
		},
		"companion": map[string]any{"listen": host, "port": port},
	}
	st := compressionStatus(values, comp, space.CompressionEngineAggregate{})
	if !st.Enabled || !st.Ready || st.Reason != "" {
		t.Fatalf("healthy status = %+v, want ready with derived companion endpoint", st)
	}
	// A paused engine, a missing sidecar, and a disabled engine are not ready
	// and say why.
	if st := compressionStatus(values, comp, space.CompressionEngineAggregate{ServerReason: "model failed"}); st.Ready || st.Reason != "model failed" {
		t.Fatalf("paused status = %+v", st)
	}
	if st := compressionStatus(values, nil, space.CompressionEngineAggregate{}); st.Ready || st.Reason == "" {
		t.Fatalf("missing companion status = %+v", st)
	}
	// An explicit endpoint is asked itself, not the supervised companion.
	other := companion.New(companion.Config{Host: "127.0.0.1", Port: 1, HealthTimeout: time.Second}, time.Now, func(string, ...any) {})
	values["compression"].(map[string]any)["server"].(map[string]any)["endpoint"] = srv.URL + "/compress"
	if st := compressionStatus(values, other, space.CompressionEngineAggregate{}); !st.Ready {
		t.Fatalf("explicit endpoint status = %+v, want ready", st)
	}
	values["compression"].(map[string]any)["server"].(map[string]any)["endpoint"] = ""
	values["compression"].(map[string]any)["server"].(map[string]any)["enabled"] = false
	if st := compressionStatus(values, comp, space.CompressionEngineAggregate{}); st.Ready || st.Reason == "" {
		t.Fatalf("disabled status = %+v, want not ready", st)
	}
	// Invalid/missing companion config with empty endpoint is not ready.
	values["compression"].(map[string]any)["server"].(map[string]any)["enabled"] = true
	delete(values, "companion")
	if st := compressionStatus(values, comp, space.CompressionEngineAggregate{}); st.Ready || st.Reason == "" {
		t.Fatalf("missing companion config status = %+v, want not ready", st)
	}
}

func TestCompressionStatusEngines(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"status":"ok","ready":true}`))
	}))
	defer srv.Close()
	comp := companion.New(companion.Config{Host: "127.0.0.1", Port: 1, HealthTimeout: time.Second}, time.Now, func(string, ...any) {})
	values := map[string]any{
		"compression": map[string]any{
			"server": map[string]any{"enabled": true, "endpoint": srv.URL},
		},
	}
	agg := space.CompressionEngineAggregate{ServerEnabled: true, BrowserEnabled: true, BrowserReady: true}
	st := compressionStatus(values, comp, agg)
	if len(st.Engines) != 2 {
		t.Fatalf("engines = %+v, want server then browser", st.Engines)
	}
	if st.Engines[0].ID != "server" || !st.Engines[0].Enabled || !st.Engines[0].Ready {
		t.Fatalf("server engine = %+v, want enabled and ready", st.Engines[0])
	}
	if st.Engines[1].ID != "browser" || !st.Engines[1].Enabled || !st.Engines[1].Ready {
		t.Fatalf("browser engine = %+v, want enabled and ready from aggregate", st.Engines[1])
	}

	// Server engine disabled in every open space is not ready even when the
	// provider would be.
	st = compressionStatus(values, comp, space.CompressionEngineAggregate{})
	if st.Engines[0].Enabled || st.Engines[0].Ready || st.Engines[1].Enabled || st.Engines[1].Ready {
		t.Fatalf("empty aggregate engines = %+v, want all disabled/not ready", st.Engines)
	}
}

func TestShutdownHTTPEndsStreams(t *testing.T) {
	started := make(chan struct{})
	ended := make(chan struct{})
	srv := newHTTPServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		w.(http.Flusher).Flush()
		close(started)
		<-r.Context().Done()
		close(ended)
	}))
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	go func() { _ = srv.Serve(ln) }()
	resp, err := http.Get("http://" + ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	<-started
	if err := shutdownHTTP(srv, 5*time.Second, slog.New(slog.DiscardHandler)); err != nil {
		t.Fatalf("shutdownHTTP: %v", err)
	}
	select {
	case <-ended:
	case <-time.After(time.Second):
		t.Fatal("stream still open")
	}
}

func TestStartupOverrideOptions(t *testing.T) {
	for _, name := range []string{envPort, envCompanionAuto, envCompanionPort} {
		t.Setenv(name, "")
	}
	opts, err := parseOptions(nil)
	if err != nil || opts.port != 0 || opts.companionPort != 0 || opts.companionAutolaunch != nil {
		t.Fatalf("unset options = %+v, %v", opts, err)
	}

	t.Setenv(envPort, "9000")
	t.Setenv(envCompanionAuto, "false")
	t.Setenv(envCompanionPort, "9001")
	opts, err = parseOptions(nil)
	if err != nil || opts.port != 9000 || opts.companionPort != 9001 || opts.companionAutolaunch == nil || *opts.companionAutolaunch {
		t.Fatalf("env options = %+v, %v", opts, err)
	}
	opts, err = parseOptions([]string{"-port", "9100", "-companion-autolaunch", "-companion-port", "9101"})
	if err != nil || opts.port != 9100 || opts.companionPort != 9101 || !*opts.companionAutolaunch {
		t.Fatalf("flags over env = %+v, %v", opts, err)
	}
	for _, args := range [][]string{{"-port", "0"}, {"-companion-port", "70000"}, {"-port", "web"}} {
		if _, err := parseOptions(args); err == nil {
			t.Fatalf("%v: expected an error", args)
		}
	}

	for address, want := range map[string]string{"127.0.0.1:8080": "127.0.0.1:9", ":8080": ":9", "[::1]:8080": "[::1]:9"} {
		if got, err := withPort(address, 9); err != nil || got != want {
			t.Fatalf("withPort(%q) = %q, %v", address, got, err)
		}
	}
}

// The port in a -listen flag wins over the environment's port.
func TestListenFlagBeatsPortEnv(t *testing.T) {
	t.Setenv(envPort, "8080")
	opts, err := parseOptions([]string{"-listen", "0.0.0.0:9000"})
	if err != nil || opts.port != 0 || opts.listen != "0.0.0.0:9000" {
		t.Fatalf("listen %q port %d err %v", opts.listen, opts.port, err)
	}
}
