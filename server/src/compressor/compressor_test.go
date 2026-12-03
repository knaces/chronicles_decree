package compressor

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestConfigFromProfile(t *testing.T) {
	t.Parallel()
	base := testConfig()
	cfg := ConfigFromProfile(nil, base)
	if !cfg.Enabled || cfg.Profile != ProfileBalanced || cfg.Provider != "auto" ||
		cfg.Model != DefaultModel || cfg.Rate != 0.65 ||
		cfg.Endpoint != "http://127.0.0.1:8099/compress" ||
		len(cfg.ForceTokens) != len(base.ForceTokens) || !cfg.DropConsecutive {
		t.Fatalf("defaults = %+v", cfg)
	}
	cfg = ConfigFromProfile(map[string]any{
		"compressor": map[string]any{
			"rate": 0.5, "keepTurns": float64(4), "minChars": float64(120),
			"model": "top-model",
			"server": map[string]any{
				"enabled": false, "provider": "llmlingua2",
				"endpoint": " http://127.0.0.1:9000/compress ",
				"model":    "server-model", "timeoutSecs": float64(15),
				"forceTokens": []any{"X", "\n"}, "dropConsecutive": false,
			},
		},
	}, base)
	if cfg.Enabled || cfg.Profile != ProfileCustom || cfg.Provider != "llmlingua2" || cfg.Rate != 0.5 ||
		cfg.KeepTurns != 4 || cfg.MinChars != 120 || cfg.Model != "server-model" ||
		cfg.Endpoint != "http://127.0.0.1:9000/compress" || cfg.Timeout != 15*time.Second {
		t.Fatalf("parsed = %+v", cfg)
	}
	if cfg.DropConsecutive || len(cfg.ForceTokens) != 2 || cfg.ForceTokens[0] != "X" {
		t.Fatalf("llmlingua options = %+v", cfg)
	}
}

func TestKeepForProfile(t *testing.T) {
	t.Parallel()
	if KeepForProfile(ProfileStrong, 0) != 0.5 ||
		KeepForProfile(ProfileBalanced, 0) != 0.65 ||
		KeepForProfile(ProfileLight, 0) != 0.8 ||
		KeepForProfile(ProfileOff, 0.9) != 0 {
		t.Fatal("compression profile mapping drifted")
	}
	if KeepForProfile(ProfileCustom, 0.45) != 0.45 ||
		KeepForProfile(ProfileCustom, 0) != 0.65 {
		t.Fatal("custom rate mapping drifted")
	}
	// Unknown/empty profiles stay at Balanced; legacy names still resolve.
	if KeepForProfile("bogus", 0) != 0.65 || KeepForProfile("", 0) != 0.65 ||
		KeepForProfile(" HIGH ", 0) != 0.5 || KeepForProfile("middle", 0) != 0.65 {
		t.Fatal("compression profile defaulting drifted")
	}
}

func TestProfileFromConfig(t *testing.T) {
	t.Parallel()
	cases := map[string]map[string]any{
		"missing":         nil,
		"empty object":    {},
		"balanced":        {"compressor": map[string]any{"profile": "balanced"}},
		"case and space":  {"compressor": map[string]any{"profile": " STRONG "}},
		"legacy high":     {"compressor": map[string]any{"profile": "high"}},
		"legacy rate":     {"compressor": map[string]any{"rate": 0.9}},
		"invalid profile": {"compressor": map[string]any{"profile": "bogus", "rate": 0.9}},
	}
	want := map[string]string{
		"missing":         ProfileBalanced,
		"empty object":    ProfileBalanced,
		"balanced":        ProfileBalanced,
		"case and space":  ProfileStrong,
		"legacy high":     ProfileStrong,
		"legacy rate":     ProfileCustom,
		"invalid profile": ProfileBalanced,
	}
	for name, config := range cases {
		if got := ProfileFromConfig(config); got != want[name] {
			t.Fatalf("%s profile = %q, want %q", name, got, want[name])
		}
	}
}

// TestConfigFromProfileProfile pins that the compressor profile owns the
// effective keep rate and switch; a legacy stored rate with no profile becomes
// Custom so it is not silently changed.
func TestConfigFromProfileProfile(t *testing.T) {
	t.Parallel()
	base := testConfig()
	profile := func(value string) map[string]any {
		return map[string]any{"compressor": map[string]any{"profile": value}}
	}

	cfg := ConfigFromProfile(map[string]any{"compressor": map[string]any{"rate": 0.9}}, base)
	if cfg.Profile != ProfileCustom || cfg.Rate != 0.9 || !cfg.Enabled {
		t.Fatalf("legacy rate = %+v", cfg)
	}

	for profileName, want := range map[string]float64{
		ProfileStrong: 0.5, ProfileBalanced: 0.65, ProfileLight: 0.8,
	} {
		cfg = ConfigFromProfile(profile(profileName), base)
		if cfg.Profile != profileName || cfg.Rate != want || !cfg.Enabled {
			t.Fatalf("profile %q = %+v", profileName, cfg)
		}
	}

	// Custom uses the stored rate.
	cfg = ConfigFromProfile(map[string]any{"compressor": map[string]any{
		"profile": ProfileCustom, "rate": 0.45,
	}}, base)
	if cfg.Profile != ProfileCustom || cfg.Rate != 0.45 || !cfg.Enabled {
		t.Fatalf("custom = %+v", cfg)
	}

	// Off disables the server worker entirely (the C bucket is disabled too).
	cfg = ConfigFromProfile(profile(ProfileOff), base)
	if cfg.Profile != ProfileOff || cfg.Rate != 0 || cfg.Enabled {
		t.Fatalf("off profile left the worker enabled: %+v", cfg)
	}

	// An explicit server.enabled false is not re-enabled by a profile.
	offBase := base
	offBase.Enabled = false
	if cfg := ConfigFromProfile(profile(ProfileStrong), offBase); cfg.Enabled || cfg.Rate != 0.5 {
		t.Fatalf("explicit disable = %+v", cfg)
	}
}

func TestProviderForCompanionHealth(t *testing.T) {
	t.Parallel()
	svc := New(nil, func(context.Context) Config { return testConfig() }, nil)
	svc.healthCheck = func(context.Context, string) bool { return false }
	if got := svc.providerFor(testConfig()).Name(); got != "heuristic" {
		t.Fatalf("down companion provider = %q", got)
	}
	svc = New(nil, func(context.Context) Config { return testConfig() }, nil)
	svc.healthCheck = func(context.Context, string) bool { return true }
	if got := svc.providerFor(testConfig()).Name(); got != "llmlingua2" {
		t.Fatalf("up companion provider = %q", got)
	}
	cfg := testConfig()
	cfg.Provider = "heuristic"
	if got := svc.providerFor(cfg).Name(); got != "heuristic" {
		t.Fatalf("explicit heuristic = %q", got)
	}
	cfg = testConfig()
	cfg.Endpoint = ""
	if got := svc.providerFor(cfg).Name(); got != "heuristic" {
		t.Fatalf("no endpoint provider = %q", got)
	}
}

func TestHeuristicCompress(t *testing.T) {
	t.Parallel()
	text := "The dark forest hides a sword near Mira. She waits, then the gate opens."
	out, err := (Heuristic{}).Compress(context.Background(), text, 0.5)
	if err != nil {
		t.Fatalf("compress: %v", err)
	}
	if len([]rune(out)) >= len([]rune(text)) {
		t.Fatalf("output not shorter: %q -> %q", text, out)
	}
	for _, keep := range []string{"forest", "sword", "Mira", ".", ","} {
		if !strings.Contains(out, keep) {
			t.Fatalf("salient token %q lost: %q", keep, out)
		}
	}
	if out, _ := (Heuristic{}).Compress(context.Background(), text, 1); out != text {
		t.Fatalf("rate 1 changed text: %q", out)
	}
}

func TestLLMLinguaProvider(t *testing.T) {
	t.Parallel()
	var got llmRequest
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(body, &got)
		_ = json.NewEncoder(w).Encode(llmResponse{Text: "compressed"})
	}))
	defer srv.Close()
	provider := NewLLMLingua(srv.URL, LLMLinguaOptions{
		Model:           "server-model",
		Quantize:        "int8",
		ForceTokens:     []string{"I", "\n"},
		DropConsecutive: true,
		Timeout:         5 * time.Second,
	})
	out, err := provider.Compress(context.Background(), "long text", 0.5)
	if err != nil || out != "compressed" {
		t.Fatalf("compress = %q, %v", out, err)
	}
	if got.Text != "long text" || got.Rate != 0.5 || got.Model != "server-model" || got.Quantize != "int8" ||
		!got.DropConsecutive || len(got.ForceTokens) != 2 || got.ForceTokens[0] != "I" {
		t.Fatalf("request = %+v", got)
	}
	if SelectProvider(Config{Provider: "auto"}).Name() != "heuristic" {
		t.Fatal("auto without endpoint should use the heuristic")
	}
	if SelectProvider(Config{Provider: "auto", Endpoint: srv.URL}).Name() != "llmlingua2" {
		t.Fatal("auto with endpoint should use the sidecar")
	}
}

func TestConfigFromProfileServerQuantize(t *testing.T) {
	t.Parallel()
	cfg := ConfigFromProfile(map[string]any{
		"compressor": map[string]any{
			"server": map[string]any{"quantize": "int8"},
		},
	}, testConfig())
	if cfg.Quantize != "int8" {
		t.Fatalf("quantize = %q", cfg.Quantize)
	}
	cfg = ConfigFromProfile(map[string]any{
		"compressor": map[string]any{
			"server": map[string]any{"quantize": "q4"},
		},
	}, testConfig())
	if cfg.Quantize != "auto" {
		t.Fatalf("invalid quantize = %q", cfg.Quantize)
	}
}
