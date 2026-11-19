package scroll_test

import (
	"context"
	"strconv"
	"testing"

	"chronicles-decree/server/src/api"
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
		Type: "chat", Connection: "http://127.0.0.1:9", Protocol: "openai",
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
	two, err := m.ContextWindowFor(ctx, chatID, second.ID)
	if err != nil {
		t.Fatalf("ContextWindowFor: %v", err)
	}
	if one.PromptCacheKey == "" || two.PromptCacheKey == "" {
		t.Fatalf("missing prompt cache keys: %q / %q", one.PromptCacheKey, two.PromptCacheKey)
	}
	if one.PromptCacheKey == two.PromptCacheKey {
		t.Fatalf("different models shared a cache key: %q", one.PromptCacheKey)
	}
	party, err := m.ContextWindowParty(ctx, chatID, first.ID)
	if err != nil {
		t.Fatalf("ContextWindowParty: %v", err)
	}
	if party.PromptCacheKey == one.PromptCacheKey {
		t.Fatalf("party cache reused the normal cache key: %q", party.PromptCacheKey)
	}
}
