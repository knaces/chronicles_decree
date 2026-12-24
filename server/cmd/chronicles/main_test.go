package main

import (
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

func TestCompressionStatusFromUsesProviderSelection(t *testing.T) {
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
			"server": map[string]any{"enabled": true, "provider": "auto", "endpoint": ""},
		},
		"companion": map[string]any{"listen": host, "port": port},
	}
	st := compressionStatusFrom(values, comp)
	if st.Provider != "auto" || !st.Enabled || !st.Ready {
		t.Fatalf("healthy auto status = %+v, want ready with derived companion endpoint", st)
	}
	// Heuristic provider is always ready; disabled is never ready.
	values["compression"].(map[string]any)["server"].(map[string]any)["provider"] = "heuristic"
	if st := compressionStatusFrom(values, nil); !st.Ready {
		t.Fatalf("heuristic status = %+v, want ready", st)
	}
	values["compression"].(map[string]any)["server"].(map[string]any)["enabled"] = false
	if st := compressionStatusFrom(values, comp); st.Ready {
		t.Fatalf("disabled status = %+v, want not ready", st)
	}
	// Invalid/missing companion config with empty endpoint is not ready.
	values["compression"].(map[string]any)["server"].(map[string]any)["enabled"] = true
	delete(values, "companion")
	if st := compressionStatusFrom(values, comp); st.Ready {
		t.Fatalf("missing companion config status = %+v, want not ready", st)
	}
}

func TestCompressionStatusWithEnginesAggregate(t *testing.T) {
	values := map[string]any{
		"compression": map[string]any{
			"server": map[string]any{"enabled": true, "provider": "heuristic", "endpoint": "http://127.0.0.1:9"},
		},
	}
	agg := space.CompressionEngineAggregate{ServerEnabled: true, BrowserEnabled: true, BrowserReady: true}
	st := compressionStatusWithEngines(values, nil, agg)
	if len(st.Engines) != 2 {
		t.Fatalf("engines = %+v, want server then browser", st.Engines)
	}
	if st.Engines[0].ID != "server" || !st.Engines[0].Enabled || !st.Engines[0].Ready {
		t.Fatalf("server engine = %+v, want enabled and ready (heuristic ready logic)", st.Engines[0])
	}
	if st.Engines[1].ID != "browser" || !st.Engines[1].Enabled || !st.Engines[1].Ready {
		t.Fatalf("browser engine = %+v, want enabled and ready from aggregate", st.Engines[1])
	}

	// Server engine disabled in every open space is not ready even when the
	// provider would be.
	st = compressionStatusWithEngines(values, nil, space.CompressionEngineAggregate{})
	if st.Engines[0].Enabled || st.Engines[0].Ready || st.Engines[1].Enabled || st.Engines[1].Ready {
		t.Fatalf("empty aggregate engines = %+v, want all disabled/not ready", st.Engines)
	}
}
