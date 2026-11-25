package chat

import (
	"context"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/user"
)

// TestPromptMetaStoresRequest pins the opt-in exact payload capture.
func TestPromptMetaStoresRequest(t *testing.T) {
	t.Parallel()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	ctx := context.Background()
	users := user.New(store)
	if _, err := users.Update(ctx, user.Profile{
		Name: "Tester",
		Config: map[string]any{
			"debug": map[string]any{"store_payload": true},
		},
	}); err != nil {
		t.Fatalf("profile: %v", err)
	}
	m := &Manager{store: store, users: users}
	gen := &generation{
		rc:   api.ResolvedConnection{ID: 1, Model: "test-model", API: api.ProviderOpenAI},
		opts: api.ChatOptions{Stream: true},
	}
	meta := m.promptMetaFor(ctx, 0, gen, []api.Message{{Role: "user", Content: "hi"}}, "ok")
	if meta == nil || len(meta.Request) == 0 || meta.RequestBytes == 0 {
		t.Fatalf("request not stored: %+v", meta)
	}
}
