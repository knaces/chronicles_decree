package provider_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"chronicles-decree/server/internal/api"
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
			RecentRounds: intRef(4),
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
	if got.Scroll == nil || !reflect.DeepEqual(got.Scroll, fallback) {
		t.Fatalf("scroll fallback = %+v, want %+v", got.Scroll, fallback)
	}
	if got.Scroll == fallback {
		t.Fatal("scroll fallback was returned by pointer, want a copy")
	}
	got.Scroll.Budget.Mode = "advanced"
	if fallback.Budget.Mode != "simple" {
		t.Fatalf("mutating result mutated fallback: %+v", fallback)
	}

	// The reply buffer comes off the model's window, whatever the response size.
	for _, tc := range []struct{ window, size, want int }{
		{0, 0, 0}, {200000, 0, 195904}, {200000, 100000, 195904}, {8192, 0, 7168},
	} {
		model := snap
		model.ModelWindow, model.Options = tc.window, map[string]any{"max_tokens": tc.size}
		if out, err := provider.ScrollConnectionSnapshot(model, fallback); err != nil || out.InputLimit != tc.want {
			t.Fatalf("input limit %+v = %d err=%v", tc, out.InputLimit, err)
		}
	}

	// Empty block behaves like absent and copies the fallback.
	snap.Scroll = map[string]any{}
	empty, err := provider.ScrollConnectionSnapshot(snap, fallback)
	if err != nil {
		t.Fatalf("empty scroll: %v", err)
	}
	if empty.Scroll == nil || empty.Scroll == fallback || !reflect.DeepEqual(empty.Scroll, fallback) {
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
	recentRounds, recentRoundsOK := intRefValue(b.RecentRounds)
	if b.Mode != "advanced" || b.Preset != "traditional" || b.Compression != "strong" ||
		b.RebuildTurns != 6 ||
		!recentRoundsOK || recentRounds != 3 {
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
	if fallback.Budget.Mode != "simple" || fallback.Cache.TTLSeconds != 86400 {
		t.Fatalf("fallback mutated: %+v", fallback)
	}

	// Keys the override leaves out keep the fallback value; an explicit zero counts.
	snap.Scroll = map[string]any{
		"budget": map[string]any{"preset": "traditional", "recent_rounds": float64(0)},
	}
	partial, err := provider.ScrollConnectionSnapshot(snap, fallback)
	if err != nil {
		t.Fatalf("partial override: %v", err)
	}
	b = partial.Scroll.Budget
	rounds, ok := intRefValue(b.RecentRounds)
	if b.Preset != "traditional" || b.Mode != "simple" || !ok || rounds != 0 ||
		partial.Scroll.Cache.TTLSeconds != 86400 {
		t.Fatalf("partial override = %+v", partial.Scroll)
	}
}

func TestSettingsBudgetReachesOnlyAConnectionWithoutItsOwn(t *testing.T) {
	rounds := func(settingsMode string, own map[string]any) int {
		t.Helper()
		got, err := provider.ScrollConnectionSnapshot(provider.ConnectionSnapshot{
			ID: "c", Scroll: map[string]any{"budget": own},
		}, &scroll.ConnectionScroll{Budget: scroll.ScrollBudgetConfig{Mode: settingsMode, RecentRounds: intRef(9)}})
		if err != nil {
			t.Fatal(err)
		}
		n, _ := intRefValue(got.Scroll.Budget.RecentRounds)
		return n
	}
	if got := rounds("advanced", map[string]any{"mode": "advanced"}); got != 0 {
		t.Fatalf("Settings reached a connection with a budget of its own: %d rounds", got)
	}
	if got := rounds("advanced", nil); got != 9 {
		t.Fatalf("advanced Settings gave %d rounds, want 9", got)
	}
	if got := rounds("simple", nil); got != scroll.DefaultRecentRounds {
		t.Fatalf("hidden Settings value reached the connection: %d rounds", got)
	}
}

func TestScrollConnectionSnapshotCacheKeepaliveFields(t *testing.T) {
	// The strict connection decode accepts the cachekeep config fields
	// (billing_mode/keepalive/override) and keeps rejecting unknown keys.
	snap := provider.ConnectionSnapshot{
		ID: "c", ProviderIdentityKey: "k",
		Scroll: map[string]any{
			"cache": map[string]any{
				"ttl_secs":     float64(30),
				"billing_mode": "subscription",
				"keepalive":    "off",
				"override": map[string]any{
					"bands": []any{
						map[string]any{"from_secs": float64(0), "until_secs": float64(240), "action": "none"},
						map[string]any{"from_secs": float64(240), "action": "probe"},
					},
					"capabilities": map[string]any{"probe": true, "refresh": false, "probe_max_tokens": float64(1000)},
					"pricing":      map[string]any{"input_cost_per_token": 0.000001, "cache_read_input_cost_per_token": 0.0000001},
					"economics":    map[string]any{"min_refresh_discount": 0.5, "max_warm_cost_ratio": 2.0},
				},
			},
		},
	}
	got, err := provider.ScrollConnectionSnapshot(snap, nil)
	if err != nil {
		t.Fatalf("ScrollConnectionSnapshot: %v", err)
	}
	c := got.Scroll.Cache
	if c.BillingMode != "subscription" || c.Keepalive != "off" || c.Override == nil {
		t.Fatalf("decoded cache = %+v", c)
	}
	if len(c.Override.Bands) != 2 || c.Override.Bands[1].FromSecs != 240 || c.Override.Bands[1].UntilSecs != nil ||
		string(c.Override.Bands[1].Action) != "probe" {
		t.Fatalf("decoded override bands = %+v", c.Override.Bands)
	}
	if c.Override.Capabilities == nil || c.Override.Capabilities.Probe == nil || !*c.Override.Capabilities.Probe ||
		c.Override.Capabilities.ProbeMaxTokens == nil || *c.Override.Capabilities.ProbeMaxTokens != 1000 {
		t.Fatalf("decoded override capabilities = %+v", c.Override.Capabilities)
	}
	if c.Override.Pricing == nil || c.Override.Pricing.InputCostPerToken == nil ||
		*c.Override.Pricing.InputCostPerToken != 0.000001 ||
		c.Override.Pricing.OutputCostPerToken != nil {
		t.Fatalf("decoded override pricing = %+v", c.Override.Pricing)
	}
	if c.Override.Economics == nil || c.Override.Economics.MaxWarmCostRatio == nil ||
		*c.Override.Economics.MaxWarmCostRatio != 2.0 {
		t.Fatalf("decoded override economics = %+v", c.Override.Economics)
	}
}

func TestScrollConnectionSnapshotCacheKeepaliveUnknownFields(t *testing.T) {
	cases := []struct {
		name   string
		scroll map[string]any
	}{
		{"unknown cache field", map[string]any{"cache": map[string]any{"billing_mode": "payg", "bogus": 1}}},
		{"unknown override field", map[string]any{"cache": map[string]any{"override": map[string]any{"bogus": 1}}}},
		{"unknown override pricing field", map[string]any{"cache": map[string]any{"override": map[string]any{"pricing": map[string]any{"bogus": 1}}}}},
		{"unknown override economics field", map[string]any{"cache": map[string]any{"override": map[string]any{"economics": map[string]any{"bogus": 1}}}}},
		{"unknown override capabilities field", map[string]any{"cache": map[string]any{"override": map[string]any{"capabilities": map[string]any{"bogus": 1}}}}},
		{"wrong billing_mode type", map[string]any{"cache": map[string]any{"billing_mode": 1}}},
		{"wrong override type", map[string]any{"cache": map[string]any{"override": "deepseek-disk"}}},
		{"wrong bands type", map[string]any{"cache": map[string]any{"override": map[string]any{"bands": "none"}}}},
	}
	for _, tc := range cases {
		_, err := provider.ScrollConnectionSnapshot(provider.ConnectionSnapshot{
			ID: "c", ProviderIdentityKey: "k", Scroll: tc.scroll,
		}, nil)
		if err == nil {
			t.Fatalf("%s: err = nil, want decode error", tc.name)
		}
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

// KoboldCpp ends an answer at its own default when no length is sent, so a
// connection without one sends the room the prompt leaves.
func TestKoboldGetsTheRoomThePromptLeaves(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, nil)
	ctx := context.Background()
	var body map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body = nil
		_ = json.NewDecoder(r.Body).Decode(&body)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"ok"}}]}`)
	}))
	t.Cleanup(srv.Close)
	apiInput := validAPIInput()
	apiInput.Protocol = api.ProtocolKoboldCpp
	apiInput.BaseURL = srv.URL
	apiRow, err := env.m.CreateAPI(ctx, apiInput)
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	for _, tc := range []struct {
		name    string
		options string
		prompt  int
		want    float64
	}{
		{"short prompt", `{}`, 400, 8000 - 500},
		{"full prompt keeps a minimum", `{}`, 6000, 1024},
		{"own size wins", `{"max_tokens":300}`, 400, 300},
	} {
		input := validConnectionInput(apiRow.ID)
		input.Name = tc.name
		input.Tokenizer = "rune"
		input.ContextSize = 8000
		input.Options = json.RawMessage(tc.options)
		conn, err := env.m.CreateConnection(ctx, input)
		if err != nil {
			t.Fatalf("CreateConnection: %v", err)
		}
		_, err = env.m.OpenChatOnce(ctx, provider.OpenChatRequest{
			ConnectionID: conn.ID,
			Messages:     []api.Message{{Role: "user", Content: strings.Repeat("x", tc.prompt)}},
		})
		if err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		if body["max_tokens"] != tc.want {
			t.Errorf("%s: max_tokens = %v, want %v", tc.name, body["max_tokens"], tc.want)
		}
	}
}
