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
)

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
