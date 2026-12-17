package provider_test

import (
	"testing"

	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/scroll"
)

type fakeScrollCounter struct {
	encoding string
	calls    int
}

func (c *fakeScrollCounter) Count(text string) int {
	c.calls++
	return len([]rune(text))
}

func (c *fakeScrollCounter) Encoding() string { return c.encoding }

func intRef(v int) *int { return &v }

func intRefValue(p *int) (int, bool) {
	if p == nil {
		return 0, false
	}
	return *p, true
}

func TestScrollConnectionSnapshotFallbackAndMapping(t *testing.T) {
	fallback := &scroll.ConnectionScroll{
		Budget: scroll.ScrollBudgetConfig{
			Mode: "simple", Preset: "balanced", Compression: "balanced",
			RecentRounds: intRef(4), RampMin: 8192, RampMax: 65536,
		},
		Cache: scroll.ScrollCacheConfig{
			TTLSeconds: 86400, DeathSeconds: 604800,
			PreviousResponseID: "auto", PromptCacheKey: "auto",
		},
	}
	counter := &fakeScrollCounter{encoding: "cl100k_base"}
	snap := provider.ConnectionSnapshot{
		ID:                  "conn-1",
		ProviderIdentityKey: "identity-key",
		ContextSize:         32768,
		Counter:             counter,
		Scroll:              nil,
		// CacheHints is not the scroll cache source; it must not override the
		// fallback cache block.
		CacheHints: provider.CacheHints{PreviousResponseID: "off"},
	}
	got, err := provider.ScrollConnectionSnapshot(snap, fallback)
	if err != nil {
		t.Fatalf("ScrollConnectionSnapshot: %v", err)
	}
	if got.ID != "conn-1" || got.ProviderIdentity != "identity-key" || !got.IdentityResolved ||
		got.ContextSize != 32768 {
		t.Fatalf("mapped snapshot = %+v", got)
	}
	if got.Tokenizer == nil {
		t.Fatal("tokenizer = nil, want adapter")
	}
	if got.Tokenizer.Count("abcd") != 4 || counter.calls != 1 || got.Tokenizer.Encoding() != "cl100k_base" {
		t.Fatalf("tokenizer adapter = %q count calls = %d", got.Tokenizer.Encoding(), counter.calls)
	}
	if got.Scroll == nil || *got.Scroll != *fallback {
		t.Fatalf("scroll fallback = %+v, want %+v", got.Scroll, fallback)
	}
	if got.Scroll == fallback {
		t.Fatal("scroll fallback was returned by pointer, want a copy")
	}
	got.Scroll.Budget.Mode = "advanced"
	if fallback.Budget.Mode != "simple" {
		t.Fatalf("mutating result mutated fallback: %+v", fallback)
	}

	// Empty block behaves like absent and copies the fallback.
	snap.Scroll = map[string]any{}
	empty, err := provider.ScrollConnectionSnapshot(snap, fallback)
	if err != nil {
		t.Fatalf("empty scroll: %v", err)
	}
	if empty.Scroll == nil || empty.Scroll == fallback || *empty.Scroll != *fallback {
		t.Fatalf("empty scroll fallback = %+v", empty.Scroll)
	}

	// Nil fallback leaves Scroll nil (engine defaults).
	snap.Scroll = nil
	noFallback, err := provider.ScrollConnectionSnapshot(snap, nil)
	if err != nil {
		t.Fatalf("nil fallback: %v", err)
	}
	if noFallback.Scroll != nil {
		t.Fatalf("nil fallback scroll = %+v, want nil", noFallback.Scroll)
	}
}

func TestScrollConnectionSnapshotOverrideDecode(t *testing.T) {
	fallback := &scroll.ConnectionScroll{
		Budget: scroll.ScrollBudgetConfig{Mode: "simple", RecentRounds: intRef(4)},
		Cache:  scroll.ScrollCacheConfig{TTLSeconds: 86400, DeathSeconds: 604800},
	}
	snap := provider.ConnectionSnapshot{
		ID:                  "conn-2",
		ProviderIdentityKey: "identity-key",
		ContextSize:         16384,
		Scroll: map[string]any{
			"budget": map[string]any{
				"mode":                 "advanced",
				"preset":               "traditional",
				"compression":          "strong",
				"rebuild_turns":        float64(6),
				"current_turn_tokens":  float64(900),
				"current_turn_percent": float64(10),
				"recent_rounds":        float64(3),
				"ramp_min":             float64(4096),
				"ramp_max":             float64(32768),
				"shares": map[string]any{
					"reserved":    0.1,
					"verbatim":    0.5,
					"compression": 0.3,
				},
			},
			"cache": map[string]any{
				"ttl_secs":             float64(30),
				"death_secs":           float64(60),
				"previous_response_id": "on",
				"prompt_cache_key":     "off",
			},
		},
	}
	got, err := provider.ScrollConnectionSnapshot(snap, fallback)
	if err != nil {
		t.Fatalf("ScrollConnectionSnapshot: %v", err)
	}
	if got.Scroll == nil {
		t.Fatal("override scroll = nil")
	}
	b := got.Scroll.Budget
	ctTokens, ctTokensOK := intRefValue(b.CurrentTurnTokens)
	ctPercent, ctPercentOK := intRefValue(b.CurrentTurnPercent)
	recentRounds, recentRoundsOK := intRefValue(b.RecentRounds)
	if b.Mode != "advanced" || b.Preset != "traditional" || b.Compression != "strong" ||
		b.RebuildTurns != 6 || !ctTokensOK || ctTokens != 900 || !ctPercentOK || ctPercent != 10 ||
		!recentRoundsOK || recentRounds != 3 || b.RampMin != 4096 || b.RampMax != 32768 {
		t.Fatalf("decoded budget = %+v", b)
	}
	if b.Shares.Reserved == nil || *b.Shares.Reserved != 0.1 ||
		b.Shares.Verbatim == nil || *b.Shares.Verbatim != 0.5 ||
		b.Shares.Compression == nil || *b.Shares.Compression != 0.3 {
		t.Fatalf("decoded shares = %+v", b.Shares)
	}
	c := got.Scroll.Cache
	if c.TTLSeconds != 30 || c.DeathSeconds != 60 || c.PreviousResponseID != "on" || c.PromptCacheKey != "off" {
		t.Fatalf("decoded cache = %+v", c)
	}
	// Override replaces fallback as a whole; fallback is untouched.
	if fallback.Budget.Mode != "simple" || fallback.Cache.TTLSeconds != 86400 {
		t.Fatalf("fallback mutated: %+v", fallback)
	}
}

func TestScrollConnectionSnapshotNilCounterAndIdentity(t *testing.T) {
	snap := provider.ConnectionSnapshot{ID: "c", ProviderIdentityKey: "key"}
	got, err := provider.ScrollConnectionSnapshot(snap, nil)
	if err != nil {
		t.Fatalf("ScrollConnectionSnapshot: %v", err)
	}
	if got.Tokenizer != nil {
		t.Fatalf("nil counter mapped to non-nil tokenizer %#v", got.Tokenizer)
	}
	if !got.IdentityResolved || got.ProviderIdentity != "key" {
		t.Fatalf("resolved identity = %+v", got)
	}

	for _, key := range []string{"", "   ", "\t\n"} {
		unresolved, err := provider.ScrollConnectionSnapshot(provider.ConnectionSnapshot{ID: "c", ProviderIdentityKey: key}, nil)
		if err != nil {
			t.Fatalf("unresolved %q: %v", key, err)
		}
		if unresolved.IdentityResolved {
			t.Fatalf("identity %q resolved = true", key)
		}
		if unresolved.ProviderIdentity != key {
			t.Fatalf("identity %q mapped to %q", key, unresolved.ProviderIdentity)
		}
	}
}

func TestScrollConnectionSnapshotMalformedErrors(t *testing.T) {
	fallback := &scroll.ConnectionScroll{Budget: scroll.ScrollBudgetConfig{Mode: "simple"}}
	cases := []struct {
		name   string
		scroll map[string]any
	}{
		{"unknown top-level field", map[string]any{"budget": map[string]any{"mode": "simple"}, "extra": true}},
		{"unknown budget field", map[string]any{"budget": map[string]any{"bogus": 1}}},
		{"wrong budget type", map[string]any{"budget": "simple"}},
		{"wrong cache type", map[string]any{"cache": []any{1, 2}}},
		{"wrong field type", map[string]any{"cache": map[string]any{"ttl_secs": "60"}}},
		{"unmarshalable value", map[string]any{"budget": func() {}}},
	}
	for _, tc := range cases {
		_, err := provider.ScrollConnectionSnapshot(provider.ConnectionSnapshot{
			ID: "c", ProviderIdentityKey: "k", Scroll: tc.scroll,
		}, fallback)
		if err == nil {
			t.Fatalf("%s: err = nil, want decode error", tc.name)
		}
	}
}
