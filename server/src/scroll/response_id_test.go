package scroll_test

import (
	"context"
	"testing"

	"chronicles-decree/server/src/scroll"
)

// TestResponseIDReusedOnlyForCurrentPrefix pins the store/read path of the
// hash gate: an id is exposed while the cached prefix is unchanged and dropped
// once the cache is invalidated.
func TestResponseIDReusedOnlyForCurrentPrefix(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStackCard(t, `{"name":"CYOA"}`)
	ctx := context.Background()
	connectSmall(t, store, chatID, 4096)

	if _, err := m.ContextWindow(ctx, chatID); err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	m.SetResponseID(ctx, chatID, scroll.Window{}, "resp-1")
	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	if payload.PreviousResponseID != "resp-1" {
		t.Fatalf("previous response id = %q, want resp-1", payload.PreviousResponseID)
	}

	m.Stale(chatID)
	payload, err = m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow after stale: %v", err)
	}
	if payload.PreviousResponseID != "" {
		t.Fatalf("stale cache still exposes an id: %q", payload.PreviousResponseID)
	}
}
