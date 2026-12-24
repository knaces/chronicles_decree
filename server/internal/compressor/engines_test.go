package compressor

import (
	"context"
	"testing"
)

type stubProvider struct{ name string }

func (p stubProvider) Name() string { return p.name }

func (p stubProvider) Compress(_ context.Context, text string, _ float64) (string, error) {
	return text, nil
}

func TestEnginesForOrderingAndFiltering(t *testing.T) {
	p := stubProvider{name: "model"}
	cfg := Config{Engines: []EngineConfig{
		{ID: "browser", Enabled: true},
		{ID: "server", Enabled: true},
	}}
	engines := EnginesFor(cfg, p, true)
	if len(engines) != 2 || engines[0].ID != "browser" || engines[1].ID != "server" {
		t.Fatalf("engines = %+v, want registry order browser,server", engines)
	}
	if engines[0].Owner != "" || engines[0].Provider != nil {
		t.Fatalf("browser engine = %+v, want defer marker with empty owner and nil provider", engines[0])
	}
	if engines[1].Owner != "server" || engines[1].Provider == nil || engines[1].Provider.Name() != "model" {
		t.Fatalf("server engine = %+v, want owner server with passed provider", engines[1])
	}

	// Server-first order is preserved (terminal fallback only where listed).
	cfg = Config{Engines: []EngineConfig{
		{ID: "server", Enabled: true},
		{ID: "browser", Enabled: true},
	}}
	engines = EnginesFor(cfg, p, true)
	if len(engines) != 2 || engines[0].ID != "server" || engines[1].ID != "browser" {
		t.Fatalf("engines = %+v, want registry order server,browser", engines)
	}
}

func TestBrowserMayClaimHonorsFirstEnabledEngine(t *testing.T) {
	cases := []struct {
		name    string
		engines []EngineConfig
		ready   bool
		want    bool
	}{
		{"browser first", []EngineConfig{{ID: "browser", Enabled: true}, {ID: "server", Enabled: true}}, true, true},
		{"server first", []EngineConfig{{ID: "server", Enabled: true}, {ID: "browser", Enabled: true}}, true, false},
		{"server first but down", []EngineConfig{{ID: "server", Enabled: true}, {ID: "browser", Enabled: true}}, false, true},
		{"server down, browser off", []EngineConfig{{ID: "server", Enabled: true}, {ID: "browser", Enabled: false}}, false, false},
		{"disabled server skipped", []EngineConfig{{ID: "server", Enabled: false}, {ID: "browser", Enabled: true}}, true, true},
		{"none enabled", []EngineConfig{{ID: "browser", Enabled: false}, {ID: "server", Enabled: false}}, true, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := BrowserMayClaim(Config{Engines: tc.engines}, tc.ready); got != tc.want {
				t.Fatalf("BrowserMayClaim = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestEnginesForFilteringAndTerminalServer(t *testing.T) {
	p := stubProvider{name: "model"}

	// Browser-ready includes the browser defer marker; the server engine is
	// not appended implicitly.
	cfg := Config{Engines: []EngineConfig{{ID: "browser", Enabled: true}}}
	engines := EnginesFor(cfg, p, true)
	if len(engines) != 1 || engines[0].ID != "browser" {
		t.Fatalf("browser-only engines = %+v, want only browser (no implicit server)", engines)
	}
	// Browser not ready excludes the browser entry entirely.
	if engines := EnginesFor(cfg, p, false); len(engines) != 0 {
		t.Fatalf("browser-only not-ready engines = %+v, want empty", engines)
	}

	cfg = Config{Engines: []EngineConfig{
		{ID: "browser", Enabled: false},
		{ID: "server", Enabled: true},
	}}
	engines = EnginesFor(cfg, p, true)
	if len(engines) != 1 || engines[0].ID != "server" || engines[0].Owner != "server" {
		t.Fatalf("disabled-filter engines = %+v, want only server", engines)
	}

	// Browser disabled filters it even when ready.
	cfg = Config{Engines: []EngineConfig{
		{ID: "browser", Enabled: false},
		{ID: "server", Enabled: true},
	}}
	if engines := EnginesFor(cfg, p, false); len(engines) != 1 || engines[0].ID != "server" {
		t.Fatalf("not-ready engines = %+v, want only server", engines)
	}

	cfg = Config{Engines: []EngineConfig{
		{ID: "browser", Enabled: false},
		{ID: "server", Enabled: false},
	}}
	if engines := EnginesFor(cfg, p, true); len(engines) != 0 {
		t.Fatalf("all-off engines = %+v, want empty", engines)
	}

	if engines := EnginesFor(Config{}, p, true); len(engines) != 0 {
		t.Fatalf("empty registry engines = %+v, want empty", engines)
	}
}

func TestEnginesForLeavesOutServerWithoutProvider(t *testing.T) {
	cfg := Config{Engines: []EngineConfig{{ID: "server", Enabled: true}, {ID: "browser", Enabled: true}}}
	if engines := EnginesFor(cfg, nil, true); len(engines) != 1 || engines[0].ID != "browser" {
		t.Fatalf("engines = %+v, want only the browser marker", engines)
	}
}
