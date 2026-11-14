package storage_test

import (
	"context"
	"errors"
	"testing"

	"chronicles-decree/server/src/storage"
)

// TestSecretRepo pins the raw secret repo (blobs are opaque here).
func TestSecretRepo(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()

	if err := store.PutSecret(ctx, "openai", "", "cipher", "nonce"); err != nil {
		t.Fatalf("PutSecret: %v", err)
	}
	rec, err := store.GetSecret(ctx, "openai")
	if err != nil {
		t.Fatalf("GetSecret: %v", err)
	}
	if rec.Secret != "cipher" || rec.Salt != "nonce" {
		t.Fatalf("record wrong: %+v", rec)
	}

	// Upsert replaces.
	if err := store.PutSecret(ctx, "openai", "", "cipher2", "nonce2"); err != nil {
		t.Fatalf("PutSecret upsert: %v", err)
	}
	rec, _ = store.GetSecret(ctx, "openai")
	if rec.Secret != "cipher2" || rec.Salt != "nonce2" {
		t.Fatalf("upsert failed: %+v", rec)
	}

	// List sorted by name.
	if err := store.PutSecret(ctx, "anthropic", "", "c", "n"); err != nil {
		t.Fatalf("PutSecret 2: %v", err)
	}
	recs, err := store.ListSecretRecords(ctx)
	if err != nil {
		t.Fatalf("ListSecretRecords: %v", err)
	}
	if len(recs) != 2 || recs[0].Name != "anthropic" || recs[1].Name != "openai" {
		t.Fatalf("list wrong: %+v", recs)
	}

	// Delete + missing.
	if err := store.DeleteSecret(ctx, "openai"); err != nil {
		t.Fatalf("DeleteSecret: %v", err)
	}
	if _, err := store.GetSecret(ctx, "openai"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("Get after delete = %v, want ErrNotFound", err)
	}
	if err := store.DeleteSecret(ctx, "openai"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("double delete = %v, want ErrNotFound", err)
	}
}
