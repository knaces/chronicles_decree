package storage_test

import (
	"context"
	"testing"

	"chronicles-decree/server/src/storage"
)

// TestProfileSeedRoundTrip pins the seed provenance table: one row per unit,
// a fields map survives, and a whole-profile delete clears them.
func TestProfileSeedRoundTrip(t *testing.T) {
	t.Parallel()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	ctx := context.Background()

	if rows, err := store.ListProfileSeeds(ctx); err != nil || len(rows) != 0 {
		t.Fatalf("empty list = %+v %v", rows, err)
	}
	rec := storage.ProfileSeedRecord{
		SeedID: "image", Kind: "config", Source: "configs/profile.json#profile.image",
		SourceVersion: "v1", SeededHash: "v1",
		Fields:   map[string]string{"image_width": "h1", "image_steps": "h2"},
		Status:   "seeded",
		SeededAt: 10, UpdatedAt: 20,
	}
	if err := store.PutProfileSeed(ctx, rec); err != nil {
		t.Fatalf("PutProfileSeed: %v", err)
	}
	// Upsert in place.
	rec.SourceVersion = "v2"
	rec.Status = "edited"
	if err := store.PutProfileSeed(ctx, rec); err != nil {
		t.Fatalf("PutProfileSeed (update): %v", err)
	}
	rows, err := store.ListProfileSeeds(ctx)
	if err != nil {
		t.Fatalf("ListProfileSeeds: %v", err)
	}
	if len(rows) != 1 {
		t.Fatalf("rows = %d, want 1", len(rows))
	}
	if rows[0].SourceVersion != "v2" || rows[0].Status != "edited" {
		t.Fatalf("row = %+v", rows[0])
	}
	if rows[0].Fields["image_width"] != "h1" || len(rows[0].Fields) != 2 {
		t.Fatalf("fields = %#v", rows[0].Fields)
	}
	if err := store.DeleteProfileSeeds(ctx); err != nil {
		t.Fatalf("DeleteProfileSeeds: %v", err)
	}
	if rows, err := store.ListProfileSeeds(ctx); err != nil || len(rows) != 0 {
		t.Fatalf("after delete = %+v %v", rows, err)
	}
}
