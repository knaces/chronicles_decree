package scroll_test

import (
	"context"
	"testing"
	"time"

	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/user"
)

// TestTTLExpiryDropsResponseID pins the cache-lifetime rule: a TTL-expired
// rebuild starts a fresh provider chain even though the rebuilt prefix hash is
// unchanged, because the provider has likely evicted the old response.
func TestTTLExpiryDropsResponseID(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStackCard(t, `{"name":"CYOA"}`)
	ctx := context.Background()
	connectSmall(t, store, chatID, 4096)

	profile := user.New(store)
	name := "User"
	if _, err := profile.Patch(ctx, user.ProfilePatch{Name: &name, Config: map[string]any{
		"scroll": map[string]any{"cache": map[string]any{"ttl_secs": 1}},
	}}); err != nil {
		t.Fatalf("ttl patch: %v", err)
	}
	mustContext(t, m, chatID)
	m.SetResponseID(ctx, chatID, scroll.Window{}, "resp-1")
	if payload := mustContext(t, m, chatID); payload.PreviousResponseID != "resp-1" {
		t.Fatalf("response id before TTL = %q, want resp-1", payload.PreviousResponseID)
	}

	time.Sleep(1100 * time.Millisecond)
	payload := mustContext(t, m, chatID)
	if payload.PreviousResponseID != "" {
		t.Fatalf("TTL expiry kept the stale response id: %q", payload.PreviousResponseID)
	}
}
