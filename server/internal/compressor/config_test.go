package compressor

import (
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
)

func effectiveFixture() (map[string]any, map[string]any) {
	app := map[string]any{
		"companion": map[string]any{
			"autolaunch": true,
			"listen":     "127.0.0.1",
			"port":       float64(8099),
		},
		"compression": map[string]any{
			"server": map[string]any{
				"enabled": true,
				"scope": map[string]any{
					"allowed_profiles": []any{"light", "balanced", "strong", "custom"},
					"custom_rate_min":  0.1,
					"custom_rate_max":  1.0,
				},
				"limits": map[string]any{
					"max_keep_turns": float64(64),
					"max_min_chars":  float64(4000),
				},
				"provider":         "auto",
				"endpoint":         "",
				"model":            "microsoft/llmlingua-2-bert-base-multilingual-cased-meetingbank",
				"quantize":         "auto",
				"timeout_secs":     float64(60),
				"max_per_scan":     float64(4),
				"force_tokens":     []any{"\n", "\"", "*", "!", "?", "I", "you", "he", "she", "they"},
				"drop_consecutive": true,
			},
			"browser": map[string]any{
				"rate":             0.65,
				"quantize":         "auto",
				"model":            "auto",
				"force_tokens":     []any{"\n", "\"", "*", "!", "?", "I", "you", "he", "she", "they"},
				"drop_consecutive": true,
			},
		},
	}
	profile := map[string]any{
		"compression": map[string]any{
			"keep_turns":     float64(8),
			"min_chars":      float64(80),
			"use_server":     true,
			"server_profile": "balanced",
			"server_rate":    0.65,
			"engines": []any{
				map[string]any{"id": "browser", "enabled": true},
				map[string]any{"id": "server", "enabled": true},
			},
		},
	}
	return app, profile
}

func serverSection(app map[string]any) map[string]any {
	return app["compression"].(map[string]any)["server"].(map[string]any)
}
func scopeSection(app map[string]any) map[string]any {
	return serverSection(app)["scope"].(map[string]any)
}
func limitsSection(app map[string]any) map[string]any {
	return serverSection(app)["limits"].(map[string]any)
}
func browserSection(app map[string]any) map[string]any {
	return app["compression"].(map[string]any)["browser"].(map[string]any)
}
func profileSection(profile map[string]any) map[string]any {
	return profile["compression"].(map[string]any)
}

func TestKeepForProfile(t *testing.T) {
	cases := []struct {
		profile string
		rate    float64
		want    float64
	}{
		{"off", 0.9, 0},
		{"light", 0, 0.8},
		{"balanced", 0, 0.65},
		{"strong", 0, 0.5},
		{"custom", 0.45, 0.45},
		{"custom", 0, 0.65},
		{"custom", -0.2, 0.65},
		{"custom", 1.5, 0.65},
		{"custom", 1, 1},
		{"", 0, 0.65},
		{"bogus", 0.2, 0.65},
		{" HIGH ", 0, 0.65},
		{" STRONG ", 0, 0.5},
	}
	for _, tc := range cases {
		if got := KeepForProfile(tc.profile, tc.rate); got != tc.want {
			t.Fatalf("KeepForProfile(%q, %v) = %v want %v", tc.profile, tc.rate, got, tc.want)
		}
	}
}

func TestSelectProviderMatrix(t *testing.T) {
	base := Config{Enabled: true, Rate: 0.65, Endpoint: "http://127.0.0.1:8099", Model: "m", Timeout: time.Second}
	cases := []struct {
		name     string
		provider string
		endpoint string
		healthy  bool
		want     string
	}{
		{"forced heuristic healthy", "heuristic", base.Endpoint, true, "heuristic"},
		{"forced heuristic unhealthy", "heuristic", base.Endpoint, false, "heuristic"},
		{"auto healthy", "auto", base.Endpoint, true, "llmlingua2"},
		{"auto unhealthy", "auto", base.Endpoint, false, "heuristic"},
		{"auto healthy no endpoint", "auto", "", true, "heuristic"},
		{"llmlingua2 healthy", "llmlingua2", base.Endpoint, true, "llmlingua2"},
		{"llmlingua2 unhealthy", "llmlingua2", base.Endpoint, false, "heuristic"},
		{"llmlingua alias healthy", "llmlingua", base.Endpoint, true, "llmlingua2"},
		{"unknown provider", "mystery", base.Endpoint, true, "heuristic"},
	}
	for _, tc := range cases {
		cfg := base
		cfg.Provider = tc.provider
		cfg.Endpoint = tc.endpoint
		p := SelectProvider(cfg, tc.healthy)
		if p.Name() != tc.want {
			t.Fatalf("%s: provider = %q want %q", tc.name, p.Name(), tc.want)
		}
	}
	cfg := base
	cfg.Provider = "auto"
	cfg.ForceTokens = []string{"\n"}
	cfg.DropConsecutive = true
	p := SelectProvider(cfg, true)
	llm, ok := p.(*LLMLingua)
	if !ok {
		t.Fatalf("expected LLMLingua, got %T", p)
	}
	if llm.model != "m" || llm.dropConsecutive != true || len(llm.forceTokens) != 1 || llm.endpoint != "http://127.0.0.1:8099/compress" {
		t.Fatalf("provider options = %+v", llm)
	}
}

func TestConfigFromEffectiveValid(t *testing.T) {
	app, profile := effectiveFixture()
	cfg, err := ConfigFromEffective(app, profile)
	if err != nil {
		t.Fatalf("ConfigFromEffective: %v", err)
	}
	if !cfg.Enabled || cfg.Rate != 0.65 || cfg.KeepTurns != 8 || cfg.MinChars != 80 || cfg.MaxPerScan != 4 ||
		cfg.Provider != "auto" || cfg.Endpoint != "http://127.0.0.1:8099" || cfg.Model != "microsoft/llmlingua-2-bert-base-multilingual-cased-meetingbank" ||
		cfg.Quantize != "auto" || cfg.Timeout != 60*time.Second || !cfg.DropConsecutive || len(cfg.ForceTokens) != 10 {
		t.Fatalf("config = %+v", cfg)
	}
	if cfg.Browser.Rate != 0.65 || cfg.Browser.Quantize != "auto" || cfg.Browser.Model != "auto" ||
		!cfg.Browser.DropConsecutive || len(cfg.Browser.ForceTokens) != 10 || cfg.Browser.ForceTokens[0] != "\n" {
		t.Fatalf("browser config = %+v", cfg.Browser)
	}
	// Default auto provider selects the healthy companion at the derived
	// endpoint and falls back to heuristic when unhealthy.
	if p := SelectProvider(cfg, true); p.Name() != "llmlingua2" {
		t.Fatalf("default auto healthy provider = %q, want llmlingua2", p.Name())
	}
	if p := SelectProvider(cfg, false); p.Name() != "heuristic" {
		t.Fatalf("default auto unhealthy provider = %q, want heuristic", p.Name())
	}
	if !ProviderReady(cfg, false) || !ProviderReady(cfg, true) {
		t.Fatalf("default auto ProviderReady should be true with heuristic fallback")
	}
	// Explicit endpoint overrides the companion-derived default; companion
	// config is not required when an explicit endpoint is set.
	appNoCompanion := map[string]any{"compression": app["compression"]}
	serverSection(appNoCompanion)["endpoint"] = "http://127.0.0.1:7777"
	cfgNoCompanion, err := ConfigFromEffective(appNoCompanion, profile)
	if err != nil || cfgNoCompanion.Endpoint != "http://127.0.0.1:7777" {
		t.Fatalf("explicit endpoint without companion cfg=%+v err=%v", cfgNoCompanion, err)
	}
	// Empty endpoint requires companion listen/port to derive the sidecar URL.
	appMissingCompanion := map[string]any{"compression": app["compression"]}
	serverSection(appMissingCompanion)["endpoint"] = ""
	if _, err := ConfigFromEffective(appMissingCompanion, profile); !apperr.Is(err, apperr.CodeValidation) || !strings.Contains(err.Error(), "companion") {
		t.Fatalf("missing companion err = %v", err)
	}

	app, profile = effectiveFixture()
	serverSection(app)["provider"] = "heuristic"
	serverSection(app)["endpoint"] = " http://127.0.0.1:9000 "
	serverSection(app)["model"] = "custom-model"
	serverSection(app)["quantize"] = "int8"
	serverSection(app)["timeout_secs"] = 15
	serverSection(app)["max_per_scan"] = 2
	serverSection(app)["force_tokens"] = []string{"X", "\n"}
	serverSection(app)["drop_consecutive"] = false
	browserSection(app)["rate"] = 0.5
	browserSection(app)["quantize"] = "int8"
	browserSection(app)["model"] = "large"
	browserSection(app)["force_tokens"] = []string{"Y"}
	browserSection(app)["drop_consecutive"] = false
	profileSection(profile)["server_profile"] = "strong"
	profileSection(profile)["server_rate"] = 0.55
	profileSection(profile)["keep_turns"] = 12
	profileSection(profile)["min_chars"] = 120
	cfg, err = ConfigFromEffective(app, profile)
	if err != nil {
		t.Fatalf("ConfigFromEffective custom: %v", err)
	}
	if cfg.Rate != 0.5 || cfg.Provider != "heuristic" || cfg.Endpoint != "http://127.0.0.1:9000" ||
		cfg.Model != "custom-model" || cfg.Quantize != "int8" || cfg.Timeout != 15*time.Second ||
		cfg.MaxPerScan != 2 || cfg.DropConsecutive || len(cfg.ForceTokens) != 2 || cfg.ForceTokens[0] != "X" ||
		cfg.KeepTurns != 12 || cfg.MinChars != 120 {
		t.Fatalf("custom config = %+v", cfg)
	}
	if cfg.Browser.Rate != 0.5 || cfg.Browser.Quantize != "int8" || cfg.Browser.Model != "large" ||
		cfg.Browser.DropConsecutive || len(cfg.Browser.ForceTokens) != 1 || cfg.Browser.ForceTokens[0] != "Y" {
		t.Fatalf("custom browser config = %+v", cfg.Browser)
	}
}

// TestServerEngineNeedsAdminAndProfile proves the ownership rule: the server
// engine is on only when both the administrator and the profile turn it on, and
// the browser engine does not depend on either.
func TestServerEngineNeedsAdminAndProfile(t *testing.T) {
	for _, admin := range []bool{true, false} {
		for _, user := range []bool{true, false} {
			for _, browser := range []bool{true, false} {
				app, profile := effectiveFixture()
				app["compression"].(map[string]any)["server"].(map[string]any)["enabled"] = admin
				profileSection(profile)["use_server"] = user
				profileSection(profile)["engines"] = []any{
					map[string]any{"id": "browser", "enabled": browser},
					map[string]any{"id": "server", "enabled": true},
				}
				cfg, err := ConfigFromEffective(app, profile)
				if err != nil {
					t.Fatalf("ConfigFromEffective: %v", err)
				}
				if got, want := cfg.EngineEnabled("server"), admin && user; got != want {
					t.Errorf("admin=%v user=%v: server = %v, want %v", admin, user, got, want)
				}
				if BrowserMayClaim(cfg) != browser {
					t.Errorf("admin=%v user=%v browser=%v: browser claim = %v", admin, user, browser, !browser)
				}
				if got, want := cfg.Enabled, browser || (admin && user); got != want {
					t.Errorf("admin=%v user=%v browser=%v: enabled = %v, want %v", admin, user, browser, got, want)
				}
			}
		}
	}
}

func TestConfigFromEffectiveEngines(t *testing.T) {
	// Default order parses and the server-engine gate leaves Enabled set.
	app, profile := effectiveFixture()
	cfg, err := ConfigFromEffective(app, profile)
	if err != nil {
		t.Fatalf("ConfigFromEffective engines: %v", err)
	}
	wantEngines := []EngineConfig{{ID: "browser", Enabled: true}, {ID: "server", Enabled: true}}
	if len(cfg.Engines) != len(wantEngines) {
		t.Fatalf("engines = %+v, want %+v", cfg.Engines, wantEngines)
	}
	for i, want := range wantEngines {
		if cfg.Engines[i] != want {
			t.Fatalf("engines[%d] = %+v, want %+v", i, cfg.Engines[i], want)
		}
	}
	if !cfg.Enabled {
		t.Fatalf("default engines cfg.Enabled = false, want true: %+v", cfg)
	}

	// Empty registry means no engines = no compression.
	app, profile = effectiveFixture()
	profileSection(profile)["engines"] = []any{}
	cfg, err = ConfigFromEffective(app, profile)
	if err != nil || cfg.Enabled || len(cfg.Engines) != 0 {
		t.Fatalf("empty engines cfg=%+v err=%v", cfg, err)
	}

	// Server entry disabled leaves the browser engine enabled (any-engine gate).
	app, profile = effectiveFixture()
	profileSection(profile)["engines"] = []any{
		map[string]any{"id": "browser", "enabled": true},
		map[string]any{"id": "server", "enabled": false},
	}
	cfg, err = ConfigFromEffective(app, profile)
	if err != nil || !cfg.Enabled || len(cfg.Engines) != 2 {
		t.Fatalf("server disabled cfg=%+v err=%v", cfg, err)
	}

	// Browser-only registry compresses through the claim route (C3 gate flip).
	app, profile = effectiveFixture()
	profileSection(profile)["engines"] = []any{
		map[string]any{"id": "browser", "enabled": true},
	}
	cfg, err = ConfigFromEffective(app, profile)
	if err != nil || !cfg.Enabled || len(cfg.Engines) != 1 || cfg.Engines[0].ID != "browser" {
		t.Fatalf("browser-only cfg=%+v err=%v", cfg, err)
	}

	// All engines off = no compression.
	app, profile = effectiveFixture()
	profileSection(profile)["engines"] = []any{
		map[string]any{"id": "browser", "enabled": false},
		map[string]any{"id": "server", "enabled": false},
	}
	cfg, err = ConfigFromEffective(app, profile)
	if err != nil || cfg.Enabled {
		t.Fatalf("all off cfg=%+v err=%v", cfg, err)
	}

	// server_profile off turns off only the server entry.
	app, profile = effectiveFixture()
	profileSection(profile)["server_profile"] = "off"
	cfg, err = ConfigFromEffective(app, profile)
	if err != nil || !cfg.Enabled || len(cfg.Engines) != 2 || cfg.EngineEnabled("server") || !BrowserMayClaim(cfg) {
		t.Fatalf("profile off cfg=%+v err=%v", cfg, err)
	}

	// use_server false does the same behind a server-first order, and leaves
	// nothing enabled when the browser entry is off.
	app, profile = effectiveFixture()
	profileSection(profile)["use_server"] = false
	for _, browser := range []bool{true, false} {
		profileSection(profile)["engines"] = []any{
			map[string]any{"id": "server", "enabled": true},
			map[string]any{"id": "browser", "enabled": browser},
		}
		cfg, err = ConfigFromEffective(app, profile)
		if err != nil || cfg.Enabled != browser || BrowserMayClaim(cfg) != browser || cfg.EngineEnabled("server") {
			t.Fatalf("use_server false, browser %v: cfg=%+v err=%v", browser, cfg, err)
		}
	}
}

func TestConfigFromEffectiveScopeAndPolicy(t *testing.T) {
	// Light/strong/custom rates.
	for _, tc := range []struct {
		profile string
		rate    float64
		want    float64
	}{
		{"light", 0.65, 0.8},
		{"strong", 0.65, 0.5},
		{"custom", 0.45, 0.45},
	} {
		app, profile := effectiveFixture()
		profileSection(profile)["server_profile"] = tc.profile
		profileSection(profile)["server_rate"] = tc.rate
		cfg, err := ConfigFromEffective(app, profile)
		if err != nil {
			t.Fatalf("%s: %v", tc.profile, err)
		}
		if cfg.Rate != tc.want || !cfg.Enabled {
			t.Fatalf("%s cfg = %+v", tc.profile, cfg)
		}
	}

	// Limits cap keep_turns/min_chars.
	app, profile := effectiveFixture()
	profileSection(profile)["keep_turns"] = float64(100)
	profileSection(profile)["min_chars"] = float64(5000)
	cfg, err := ConfigFromEffective(app, profile)
	if err != nil {
		t.Fatalf("limits cap: %v", err)
	}
	if cfg.KeepTurns != 64 || cfg.MinChars != 4000 {
		t.Fatalf("capped = %+v", cfg)
	}

	// Opt-out allowed -> server engine disabled.
	app, profile = effectiveFixture()
	profileSection(profile)["use_server"] = false
	cfg, err = ConfigFromEffective(app, profile)
	if err != nil || cfg.EngineEnabled("server") {
		t.Fatalf("opt-out allowed cfg=%+v err=%v", cfg, err)
	}

	// server_profile off is an opt-out too.
	app, profile = effectiveFixture()
	profileSection(profile)["server_profile"] = "off"
	cfg, err = ConfigFromEffective(app, profile)
	if err != nil || cfg.EngineEnabled("server") || cfg.Rate != 0 {
		t.Fatalf("profile off cfg=%+v err=%v", cfg, err)
	}

	// Scope limits never fail a profile while the server engine is off.
	app, profile = effectiveFixture()
	app["compression"].(map[string]any)["server"].(map[string]any)["enabled"] = false
	scopeSection(app)["allowed_profiles"] = []any{"light"}
	cfg, err = ConfigFromEffective(app, profile)
	if err != nil || cfg.EngineEnabled("server") || !BrowserMayClaim(cfg) {
		t.Fatalf("admin off with disallowed profile cfg=%+v err=%v", cfg, err)
	}

	// allowed_profiles enforcement.
	app, profile = effectiveFixture()
	scopeSection(app)["allowed_profiles"] = []any{"light"}
	_, err = ConfigFromEffective(app, profile)
	if !apperr.Is(err, apperr.CodeValidation) || !strings.Contains(err.Error(), "compression.server_profile") {
		t.Fatalf("disallowed profile err = %v", err)
	}
	profileSection(profile)["server_profile"] = "light"
	cfg, err = ConfigFromEffective(app, profile)
	if err != nil || cfg.Rate != 0.8 {
		t.Fatalf("allowed profile cfg=%+v err=%v", cfg, err)
	}

	// custom rate bounds.
	app, profile = effectiveFixture()
	scopeSection(app)["custom_rate_min"] = 0.2
	scopeSection(app)["custom_rate_max"] = 0.8
	profileSection(profile)["server_profile"] = "custom"
	profileSection(profile)["server_rate"] = 0.5
	if _, err := ConfigFromEffective(app, profile); err != nil {
		t.Fatalf("custom in bounds: %v", err)
	}
	profileSection(profile)["server_rate"] = 0.1
	if _, err := ConfigFromEffective(app, profile); !apperr.Is(err, apperr.CodeValidation) ||
		!strings.Contains(err.Error(), "between 0.2 and 0.8") || !strings.Contains(err.Error(), "compression.server_rate") {
		t.Fatalf("custom low rate err = %v", err)
	}
	profileSection(profile)["server_rate"] = 0.9
	if _, err := ConfigFromEffective(app, profile); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("custom high rate err = %v", err)
	}
	app, profile = effectiveFixture()
	scopeSection(app)["custom_rate_min"] = 0.9
	scopeSection(app)["custom_rate_max"] = 0.2
	if _, err := ConfigFromEffective(app, profile); !apperr.Is(err, apperr.CodeValidation) ||
		!strings.Contains(err.Error(), "custom_rate_min") {
		t.Fatalf("inverted bounds err = %v", err)
	}

	// server disabled turns off the server engine even with a valid profile.
	app, profile = effectiveFixture()
	serverSection(app)["enabled"] = false
	cfg, err = ConfigFromEffective(app, profile)
	if err != nil || cfg.EngineEnabled("server") || !BrowserMayClaim(cfg) {
		t.Fatalf("server disabled cfg=%+v err=%v", cfg, err)
	}
}

func TestConfigFromEffectiveStrictMissingAndTypes(t *testing.T) {
	deletePaths := []struct {
		path string
		del  func(app, profile map[string]any)
	}{
		{"compression", func(app, profile map[string]any) { delete(app, "compression") }},
		{"compression.server", func(app, profile map[string]any) { delete(app["compression"].(map[string]any), "server") }},
		{"compression.server.enabled", func(app, profile map[string]any) { delete(serverSection(app), "enabled") }},
		{"compression.server.scope", func(app, profile map[string]any) { delete(serverSection(app), "scope") }},
		{"compression.server.limits", func(app, profile map[string]any) { delete(serverSection(app), "limits") }},
		{"compression.server.provider", func(app, profile map[string]any) { delete(serverSection(app), "provider") }},
		{"compression.server.endpoint", func(app, profile map[string]any) { delete(serverSection(app), "endpoint") }},
		{"compression.server.model", func(app, profile map[string]any) { delete(serverSection(app), "model") }},
		{"compression.server.quantize", func(app, profile map[string]any) { delete(serverSection(app), "quantize") }},
		{"compression.server.timeout_secs", func(app, profile map[string]any) { delete(serverSection(app), "timeout_secs") }},
		{"compression.server.max_per_scan", func(app, profile map[string]any) { delete(serverSection(app), "max_per_scan") }},
		{"compression.server.force_tokens", func(app, profile map[string]any) { delete(serverSection(app), "force_tokens") }},
		{"compression.server.drop_consecutive", func(app, profile map[string]any) { delete(serverSection(app), "drop_consecutive") }},
		{"compression.server.scope.allowed_profiles", func(app, profile map[string]any) { delete(scopeSection(app), "allowed_profiles") }},
		{"compression.server.scope.custom_rate_min", func(app, profile map[string]any) { delete(scopeSection(app), "custom_rate_min") }},
		{"compression.server.scope.custom_rate_max", func(app, profile map[string]any) { delete(scopeSection(app), "custom_rate_max") }},
		{"compression.server.limits.max_keep_turns", func(app, profile map[string]any) { delete(limitsSection(app), "max_keep_turns") }},
		{"compression.server.limits.max_min_chars", func(app, profile map[string]any) { delete(limitsSection(app), "max_min_chars") }},
		{"compression.browser", func(app, profile map[string]any) { delete(app["compression"].(map[string]any), "browser") }},
		{"compression.browser.rate", func(app, profile map[string]any) { delete(browserSection(app), "rate") }},
		{"compression.browser.quantize", func(app, profile map[string]any) { delete(browserSection(app), "quantize") }},
		{"compression.browser.model", func(app, profile map[string]any) { delete(browserSection(app), "model") }},
		{"compression.browser.force_tokens", func(app, profile map[string]any) { delete(browserSection(app), "force_tokens") }},
		{"compression.browser.drop_consecutive", func(app, profile map[string]any) { delete(browserSection(app), "drop_consecutive") }},
		{"compression", func(app, profile map[string]any) { delete(profile, "compression") }},
		{"compression.use_server", func(app, profile map[string]any) { delete(profileSection(profile), "use_server") }},
		{"compression.server_profile", func(app, profile map[string]any) { delete(profileSection(profile), "server_profile") }},
		{"compression.server_rate", func(app, profile map[string]any) { delete(profileSection(profile), "server_rate") }},
		{"compression.keep_turns", func(app, profile map[string]any) { delete(profileSection(profile), "keep_turns") }},
		{"compression.min_chars", func(app, profile map[string]any) { delete(profileSection(profile), "min_chars") }},
		{"compression.engines", func(app, profile map[string]any) { delete(profileSection(profile), "engines") }},
	}
	for _, tc := range deletePaths {
		app, profile := effectiveFixture()
		tc.del(app, profile)
		_, err := ConfigFromEffective(app, profile)
		if err == nil {
			t.Fatalf("missing %s: expected error", tc.path)
		}
		if !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("missing %s: not validation: %v", tc.path, err)
		}
		if !strings.Contains(err.Error(), tc.path) {
			t.Fatalf("missing %s: error = %v", tc.path, err)
		}
	}

	if _, err := ConfigFromEffective(nil, nil); err == nil {
		t.Fatal("nil maps should error")
	}

	bad := []struct {
		name string
		set  func(app, profile map[string]any)
		want string
	}{
		{"enabled type", func(app, p map[string]any) { serverSection(app)["enabled"] = "yes" }, "compression.server.enabled"},
		{"allowed profiles entry type", func(app, p map[string]any) { scopeSection(app)["allowed_profiles"] = []any{"light", 1} }, "allowed_profiles[1]"},
		{"allowed profiles entry enum", func(app, p map[string]any) { scopeSection(app)["allowed_profiles"] = []any{"ultra"} }, "allowed_profiles[0]"},
		{"custom min type", func(app, p map[string]any) { scopeSection(app)["custom_rate_min"] = "0.1" }, "custom_rate_min"},
		{"custom min range", func(app, p map[string]any) { scopeSection(app)["custom_rate_min"] = 2.0 }, "custom_rate_min"},
		{"custom max range", func(app, p map[string]any) { scopeSection(app)["custom_rate_max"] = -1.0 }, "custom_rate_max"},
		{"limits keep negative", func(app, p map[string]any) { limitsSection(app)["max_keep_turns"] = -1 }, "max_keep_turns"},
		{"limits minchars type", func(app, p map[string]any) { limitsSection(app)["max_min_chars"] = 1.5 }, "max_min_chars"},
		{"provider type", func(app, p map[string]any) { serverSection(app)["provider"] = 1 }, "compression.server.provider"},
		{"provider enum", func(app, p map[string]any) { serverSection(app)["provider"] = "remote" }, "compression.server.provider"},
		{"endpoint type", func(app, p map[string]any) { serverSection(app)["endpoint"] = 5 }, "compression.server.endpoint"},
		{"model type", func(app, p map[string]any) { serverSection(app)["model"] = false }, "compression.server.model"},
		{"quantize enum", func(app, p map[string]any) { serverSection(app)["quantize"] = "bf16" }, "compression.server.quantize"},
		{"timeout zero", func(app, p map[string]any) { serverSection(app)["timeout_secs"] = 0 }, "compression.server.timeout_secs"},
		{"timeout float", func(app, p map[string]any) { serverSection(app)["timeout_secs"] = 1.5 }, "compression.server.timeout_secs"},
		{"max per scan zero", func(app, p map[string]any) { serverSection(app)["max_per_scan"] = 0 }, "compression.server.max_per_scan"},
		{"force tokens entry", func(app, p map[string]any) { serverSection(app)["force_tokens"] = []any{"X", 1} }, "force_tokens[1]"},
		{"drop consecutive type", func(app, p map[string]any) { serverSection(app)["drop_consecutive"] = "yes" }, "compression.server.drop_consecutive"},
		{"browser rate type", func(app, p map[string]any) { browserSection(app)["rate"] = "0.5" }, "compression.browser.rate"},
		{"browser rate low", func(app, p map[string]any) { browserSection(app)["rate"] = 0.05 }, "compression.browser.rate"},
		{"browser rate high", func(app, p map[string]any) { browserSection(app)["rate"] = 0.99 }, "compression.browser.rate"},
		{"browser quantize enum", func(app, p map[string]any) { browserSection(app)["quantize"] = "bf16" }, "compression.browser.quantize"},
		{"browser model enum", func(app, p map[string]any) { browserSection(app)["model"] = "huge" }, "compression.browser.model"},
		{"browser force tokens entry", func(app, p map[string]any) { browserSection(app)["force_tokens"] = []any{"X", 1} }, "force_tokens[1]"},
		{"browser drop consecutive type", func(app, p map[string]any) { browserSection(app)["drop_consecutive"] = "yes" }, "compression.browser.drop_consecutive"},
		{"browser unknown key", func(app, p map[string]any) { browserSection(app)["bogus"] = true }, "compression.browser.bogus"},
		{"profile use_server type", func(app, p map[string]any) { profileSection(p)["use_server"] = "yes" }, "compression.use_server"},
		{"profile server_profile enum", func(app, p map[string]any) { profileSection(p)["server_profile"] = "max" }, "compression.server_profile"},
		{"profile server_rate type", func(app, p map[string]any) { profileSection(p)["server_rate"] = "x" }, "compression.server_rate"},
		{"profile server_rate range", func(app, p map[string]any) { profileSection(p)["server_rate"] = 1.5 }, "compression.server_rate"},
		{"profile keep_turns negative", func(app, p map[string]any) { profileSection(p)["keep_turns"] = -1 }, "compression.keep_turns"},
		{"profile min_chars negative", func(app, p map[string]any) { profileSection(p)["min_chars"] = -1 }, "compression.min_chars"},
		{"engines type", func(app, p map[string]any) { profileSection(p)["engines"] = "server" }, "compression.engines"},
		{"engines entry type", func(app, p map[string]any) { profileSection(p)["engines"] = []any{"server"} }, "compression.engines[0]"},
		{"engines unknown id", func(app, p map[string]any) {
			profileSection(p)["engines"] = []any{map[string]any{"id": "remote", "enabled": true}}
		}, "compression.engines[0].id"},
		{"engines duplicate id", func(app, p map[string]any) {
			profileSection(p)["engines"] = []any{
				map[string]any{"id": "server", "enabled": true},
				map[string]any{"id": "server", "enabled": false},
			}
		}, "compression.engines[1].id"},
		{"engines id type", func(app, p map[string]any) {
			profileSection(p)["engines"] = []any{map[string]any{"id": 1, "enabled": true}}
		}, "compression.engines[0].id"},
		{"engines missing id", func(app, p map[string]any) {
			profileSection(p)["engines"] = []any{map[string]any{"enabled": true}}
		}, "compression.engines[0].id"},
		{"engines missing enabled", func(app, p map[string]any) {
			profileSection(p)["engines"] = []any{map[string]any{"id": "server"}}
		}, "compression.engines[0].enabled"},
		{"engines enabled type", func(app, p map[string]any) {
			profileSection(p)["engines"] = []any{map[string]any{"id": "server", "enabled": "yes"}}
		}, "compression.engines[0].enabled"},
		{"engines extra key", func(app, p map[string]any) {
			profileSection(p)["engines"] = []any{map[string]any{"id": "server", "enabled": true, "rate": 0.5}}
		}, "compression.engines[0].rate"},
	}
	for _, tc := range bad {
		app, profile := effectiveFixture()
		tc.set(app, profile)
		_, err := ConfigFromEffective(app, profile)
		if err == nil {
			t.Fatalf("%s: expected error", tc.name)
		}
		if !apperr.Is(err, apperr.CodeValidation) || !strings.Contains(err.Error(), tc.want) {
			t.Fatalf("%s: err = %v (want path %s)", tc.name, err, tc.want)
		}
	}
}
