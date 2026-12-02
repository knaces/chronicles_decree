package scroll_test

import (
	"context"
	"strconv"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/promptscope"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/user"
)

// TestIdentityCachesIsolateModels pins that one chat keeps a separate cache
// per resolved connection identity. Two connection rows with different models
// must not share a prompt cache key.
func TestIdentityCachesIsolateModels(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()

	apis := api.New(store)
	apiRow, err := apis.CreateAPI(ctx, api.API{
		Connection: "http://127.0.0.1:9", Protocol: "openai",
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	first, err := apis.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "first", APIID: apiRow.ID,
		Config: &api.ConnectionConfig{Model: "model-a"},
	})
	if err != nil {
		t.Fatalf("CreateConnection first: %v", err)
	}
	second, err := apis.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "second", APIID: apiRow.ID,
		Config: &api.ConnectionConfig{Model: "model-b"},
	})
	if err != nil {
		t.Fatalf("CreateConnection second: %v", err)
	}
	if err := store.SetUniverseSetting(ctx, chatID, "connection.chat", strconv.FormatInt(first.ID, 10)); err != nil {
		t.Fatalf("set connection: %v", err)
	}

	one, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	two, err := m.Window(ctx, chatID, scroll.Window{ConnID: second.ID})
	if err != nil {
		t.Fatalf("Window: %v", err)
	}
	if one.PromptCacheKey == "" || two.PromptCacheKey == "" {
		t.Fatalf("missing prompt cache keys: %q / %q", one.PromptCacheKey, two.PromptCacheKey)
	}
	if one.PromptCacheKey == two.PromptCacheKey {
		t.Fatalf("different models shared a cache key: %q", one.PromptCacheKey)
	}
	party, err := m.Window(ctx, chatID, scroll.Window{
		ConnID: first.ID, Surface: promptscope.Party, Grouping: scroll.GroupPartyRows,
	})
	if err != nil {
		t.Fatalf("Window party: %v", err)
	}
	// A surface shares the provider cache key while its prefix is identical;
	// D-135 gives response ids their own per-profile entries. A scoped static
	// change is what splits the key (see the scroll surface tests).
	if party.PromptCacheKey == "" {
		t.Fatal("party cache key is empty")
	}
}

// TestReasoningChangesSplitAndRevertIdentity pins the D-160 engine rule: a
// reasoning edit creates a new provider cache identity, while reverting the
// edit resolves the original identity and cache key again.
func TestReasoningChangesSplitAndRevertIdentity(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()

	apis := api.New(store)
	apiRow, err := apis.CreateAPI(ctx, api.API{
		Connection: "http://127.0.0.1:9", Protocol: "openai",
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	mk := func(name, effort string, temperature float64) int64 {
		conn, err := apis.CreateConnection(ctx, api.Connection{
			Type: "chat", Name: name, APIID: apiRow.ID,
			Config: &api.ConnectionConfig{
				Model: "model-a",
				Params: map[string]any{api.SectionChat: map[string]any{
					"reasoning_effort": effort,
					"temperature":      temperature,
				}},
			},
		})
		if err != nil {
			t.Fatalf("CreateConnection %s: %v", name, err)
		}
		return conn.ID
	}
	high := mk("high", "high", 0.2)
	highWarmer := mk("high-warmer", "high", 0.9)
	low := mk("low", "low", 0.2)
	use := func(id int64) scroll.Payload {
		if err := store.SetUniverseSetting(ctx, chatID, "connection.chat", strconv.FormatInt(id, 10)); err != nil {
			t.Fatalf("set connection: %v", err)
		}
		m.Notify(chatID, scroll.Change{Kind: scroll.ChangeSettings})
		payload, err := m.ContextWindow(ctx, chatID)
		if err != nil {
			t.Fatalf("ContextWindow: %v", err)
		}
		return payload
	}

	first := use(high)
	sameReasoning := use(highWarmer)
	if first.PromptCacheKey != sameReasoning.PromptCacheKey {
		t.Fatalf("sampling-only edit split the cache: %q vs %q", first.PromptCacheKey, sameReasoning.PromptCacheKey)
	}
	other := use(low)
	if first.PromptCacheKey == other.PromptCacheKey {
		t.Fatalf("reasoning edit kept the cache key: %q", other.PromptCacheKey)
	}
	reverted := use(high)
	if reverted.PromptCacheKey != first.PromptCacheKey {
		t.Fatalf("reverting reasoning did not reuse the identity: %q vs %q", reverted.PromptCacheKey, first.PromptCacheKey)
	}
}

// TestRuleChangesChangePromptCacheKey pins that request-side rule edits change
// the provider cache key, so a transformed request never reuses a stale prefix.
func TestRuleChangesChangePromptCacheKey(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()
	users := user.New(store)

	before, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow before: %v", err)
	}
	if _, err := users.Update(ctx, user.Profile{
		Name: "User",
		Config: map[string]any{"regex": map[string]any{
			"to_provider": []any{map[string]any{
				"name": "strip", "find": "x", "replace": "",
				"targets": []string{"user_message"}, "history": true,
			}},
		}},
	}); err != nil {
		t.Fatalf("profile: %v", err)
	}
	m.Notify(chatID, scroll.Change{Kind: scroll.ChangeSettings})

	after, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow after: %v", err)
	}
	if before.PromptCacheKey == after.PromptCacheKey {
		t.Fatalf("rule change kept the prompt cache key: %q", after.PromptCacheKey)
	}
}
