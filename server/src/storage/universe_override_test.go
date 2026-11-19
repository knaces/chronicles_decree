package storage_test

import (
	"context"
	"testing"

	"chronicles-decree/server/src/storage"
)

// TestUniverseOverrideRoundTrip pins the profile-scoped per-universe config
// table (profile schema v6).
func TestUniverseOverrideRoundTrip(t *testing.T) {
	t.Parallel()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	ctx := context.Background()

	if got, err := store.GetUniverseOverride(ctx, "CYOA"); err != nil || got != "" {
		t.Fatalf("missing override = %q %v", got, err)
	}
	cfg := `{"universe_generation":{"party":{"connection_id":7}}}`
	if err := store.SetUniverseOverride(ctx, "CYOA", cfg); err != nil {
		t.Fatalf("SetUniverseOverride: %v", err)
	}
	got, err := store.GetUniverseOverride(ctx, "CYOA")
	if err != nil || got != cfg {
		t.Fatalf("override = %q %v", got, err)
	}
	list, err := store.ListUniverseOverrides(ctx)
	if err != nil || len(list) != 1 || list[0].Universe != "CYOA" {
		t.Fatalf("list = %+v %v", list, err)
	}
	if err := store.DeleteUniverseOverride(ctx, "CYOA"); err != nil {
		t.Fatalf("DeleteUniverseOverride: %v", err)
	}
	if got, err := store.GetUniverseOverride(ctx, "CYOA"); err != nil || got != "" {
		t.Fatalf("deleted override = %q %v", got, err)
	}
}
