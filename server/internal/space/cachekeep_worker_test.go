package space

import (
	"context"
	"testing"
	"time"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/cachekeep"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/modelinfo"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/scroll"
)

func TestPricingFromEntryPreservesUnknown(t *testing.T) {
	t.Parallel()
	if got := pricingFromEntry(modelinfo.Entry{}); got != (cachekeep.Pricing{}) {
		t.Fatalf("pricing = %+v, want empty (unknown)", got)
	}
	input := 1.0
	read := 0.1
	entry := modelinfo.Entry{InputCostPerToken: &input, CacheReadInputTokenCost: &read}
	got := pricingFromEntry(entry)
	if got.InputCostPerToken == nil || *got.InputCostPerToken != 1.0 {
		t.Fatalf("input price = %+v", got.InputCostPerToken)
	}
	if got.CacheReadInputCostPerToken == nil || *got.CacheReadInputCostPerToken != 0.1 {
		t.Fatalf("cache read price = %+v", got.CacheReadInputCostPerToken)
	}
	if got.CacheCreationInputCostPerToken != nil {
		t.Fatalf("cache creation price = %+v, want unknown", got.CacheCreationInputCostPerToken)
	}
}

func TestDescriptorForNormalizesConnection(t *testing.T) {
	t.Parallel()
	snap := provider.ConnectionSnapshot{
		Protocol: "OpenAI",
		Model:    "GPT-4O",
		Endpoint: api.Endpoint{Mode: "api", BaseURL: "https://API.DeepSeek.com/v1/"},
		ProviderConfig: provider.ProviderConfig{
			Allow: []string{"deepseek"},
		},
	}
	got := descriptorFor(snap)
	if got.Protocol != "openai" {
		t.Fatalf("protocol = %q", got.Protocol)
	}
	if got.Model != "gpt-4o" {
		t.Fatalf("model = %q", got.Model)
	}
	if got.Endpoint != "api.deepseek.com/v1" {
		t.Fatalf("endpoint = %q", got.Endpoint)
	}
	if len(got.RoutingProviders) != 1 || got.RoutingProviders[0] != "deepseek" {
		t.Fatalf("routing providers = %v", got.RoutingProviders)
	}
}

func TestEndpointHostPath(t *testing.T) {
	t.Parallel()
	cases := map[string]string{
		"https://api.deepseek.com/v1":  "api.deepseek.com/v1",
		"https://api.deepseek.com/":    "api.deepseek.com",
		"http://127.0.0.1:8080/api/v1": "127.0.0.1:8080/api/v1",
		"api.deepseek.com":             "api.deepseek.com",
		"":                             "",
	}
	for input, want := range cases {
		if got := endpointHostPath(input); got != want {
			t.Fatalf("endpointHostPath(%q) = %q, want %q", input, got, want)
		}
	}
}

func TestIdleSecondsAndMissCooldown(t *testing.T) {
	t.Parallel()
	if got := idleSeconds(10_000, 0); got != 0 {
		t.Fatalf("idle without activity = %d", got)
	}
	if got := idleSeconds(10_000, 9_000); got != 1 {
		t.Fatalf("idle = %d, want 1", got)
	}
	if got := idleSeconds(9_000, 10_000); got != 0 {
		t.Fatalf("idle before activity = %d", got)
	}
	if got := missCooldownSecs(cachekeep.Economics{}); got != cachekeep.ShortCooldownSecs {
		t.Fatalf("miss cooldown = %d", got)
	}
	value := int64(1800)
	if got := missCooldownSecs(cachekeep.Economics{MissCooldownSecs: &value}); got != 1800 {
		t.Fatalf("miss cooldown = %d", got)
	}
}

func TestCacheMessagesRendersBlocks(t *testing.T) {
	t.Parallel()
	messages := cacheMessages([]scroll.Block{
		{Source: scroll.SourceCardInstruction, Role: "system", Text: "rules"},
	}, scroll.RenderRules{FinalRole: "system"})
	if len(messages) != 1 {
		t.Fatalf("messages = %+v", messages)
	}
	if messages[0].Content != "rules" {
		t.Fatalf("message = %+v", messages[0])
	}
}

// TestCacheMessagesKeepPrefixRole proves a warm call never applies the
// final-role rewrite, which would change a cached block's role.
func TestCacheMessagesKeepPrefixRole(t *testing.T) {
	t.Parallel()
	messages := cacheMessages([]scroll.Block{
		{Source: scroll.SourceCardInstruction, Role: "system", Text: "rules"},
	}, scroll.RenderRules{FinalRole: "user"})
	if len(messages) != 1 || messages[0].Role != "system" {
		t.Fatalf("messages = %+v", messages)
	}
}

func TestEndWithUserAppendsPlaceholderAfterBreak(t *testing.T) {
	t.Parallel()
	prefix := []api.Message{{Role: "system", Content: "rules", CacheBreaks: []int{5}}}
	got := endWithUser(prefix)
	if len(got) != 2 || got[0].Content != "rules" || got[1].Role != "user" || got[1].Content == "" || got[1].CacheBreaks != nil {
		t.Fatalf("messages = %+v", got)
	}
	if again := endWithUser(got); len(again) != 2 {
		t.Fatalf("placeholder added after a user message: %+v", again)
	}
}

// fakeResolver resolves one scene connection for the keeper tests.
type fakeResolver struct {
	resolved generation.ResolvedConnection
	err      error
}

func (f fakeResolver) resolve(context.Context, generation.ConnectionQuery) (generation.ResolvedConnection, error) {
	return f.resolved, f.err
}

func TestCacheKeeperEvaluateSkipsWithoutPresence(t *testing.T) {
	t.Parallel()
	clock := time.Unix(1700000000, 0)
	k := &cacheKeeper{
		clock:          func() time.Time { return clock },
		presenceActive: func(string) bool { return false },
		resolver:       fakeResolver{},
		inFlight:       map[string]bool{},
		lastCallAt:     map[string]int64{},
		missAt:         map[string]int64{},
		callsInHour:    map[string]int{},
		hourStartedAt:  map[string]int64{},
	}
	called := false
	k.callAux = func(context.Context, generation.AuxChatRequest) (generation.AuxChatResult, error) {
		called = true
		return generation.AuxChatResult{}, nil
	}
	k.evaluate(context.Background(), "chat-1")
	if called {
		t.Fatal("keeper called the provider without an active peer")
	}
}

func TestCacheKeeperCompactMarksEntryCold(t *testing.T) {
	t.Parallel()
	clock := time.Unix(1700000000, 0)
	engine := scroll.NewEngine(scroll.EngineOptions{Clock: func() time.Time { return clock }})
	k := &cacheKeeper{
		clock:          func() time.Time { return clock },
		presenceActive: func(string) bool { return true },
		resolver: fakeResolver{resolved: generation.ResolvedConnection{
			ConnectionID: "conn-1",
			Scroll: scroll.ConnectionSnapshot{
				ID: "conn-1",
				Scroll: &scroll.ConnectionScroll{Cache: scroll.ScrollCacheConfig{
					BillingMode: cachekeep.BillingPayG,
					Keepalive:   cachekeep.KeepaliveAuto,
				}},
			},
		}},
		scroll:        engine,
		promptSource:  nil,
		catalog:       cachekeep.Catalog{},
		inFlight:      map[string]bool{},
		lastCallAt:    map[string]int64{},
		missAt:        map[string]int64{},
		callsInHour:   map[string]int{},
		hourStartedAt: map[string]int64{},
	}
	called := false
	k.callAux = func(context.Context, generation.AuxChatRequest) (generation.AuxChatResult, error) {
		called = true
		return generation.AuxChatResult{}, nil
	}
	// No scroll entry exists, so the warm snapshot is cold and the keeper must
	// not call the provider.
	k.evaluate(context.Background(), "chat-1")
	if called {
		t.Fatal("keeper called the provider for a missing scroll entry")
	}
}

func TestLocalModelsHaveNoCachePolicy(t *testing.T) {
	catalog := cachekeep.Catalog{Profiles: []cachekeep.Profile{{
		ID: "any", Mechanism: cachekeep.MechanismAutoPrefix, Bands: []cachekeep.Band{{Action: cachekeep.ActionCompact}},
	}}, Fallback: "any"}
	for base, want := range map[string]int{
		"http://127.0.0.1:5001/v1": 0, "http://192.168.1.5:8080": 0, "https://api.example.com/v1": 1, "": 1,
	} {
		snap := provider.ConnectionSnapshot{Endpoint: api.Endpoint{BaseURL: base}}
		policy, err := cachePolicy(catalog, nil, snap, nil, scroll.BreakpointPolicy{})
		if err != nil || len(policy.Bands) != want {
			t.Errorf("%q: %+v, %v", base, policy, err)
		}
		if policy, _ := cachePolicy(catalog, nil, snap, &cachekeep.Override{Profile: "any"}, scroll.BreakpointPolicy{}); len(policy.Bands) != 1 {
			t.Errorf("%q: the connection's own setting was ignored", base)
		}
	}
}

// A miss counts only once the same start was sent before, and one pause is
// asked about once: a second probe would only find the first one.
func TestNoteProbe(t *testing.T) {
	t.Parallel()
	k := &cacheKeeper{probed: map[string]probedStart{}}
	start := []api.Message{{Role: "system", Content: "Card."}, {Role: "user", Content: "."}}
	for _, step := range []struct {
		name          string
		messages      []api.Message
		activity, now int64
		sent, ask     bool
	}{
		{"first probe stores the start", start, 100, 500, false, true},
		{"same pause again", start, 100, 900, true, false},
		{"after the next reply and pause", start, 1000, 1500, true, true},
		{"another start", start[:1], 2000, 2500, false, true},
	} {
		if sent, ask := k.noteProbe("chat|conn", step.messages, step.activity, step.now); sent != step.sent || ask != step.ask {
			t.Errorf("%s: sent %v ask %v", step.name, sent, ask)
		}
	}
}
