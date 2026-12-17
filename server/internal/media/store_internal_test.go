package media

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

func TestStoreRejectsLstatOpenSwap(t *testing.T) {
	ctx := context.Background()
	root := filepath.Join(t.TempDir(), "media")
	store := NewStore(root)
	rel := "images/chat1/img1.png"
	if err := store.Write(ctx, rel, []byte("original")); err != nil {
		t.Fatalf("Write: %v", err)
	}
	full := filepath.Join(root, filepath.FromSlash(rel))
	swapped := false
	afterLstatHook = func() {
		if swapped {
			return
		}
		swapped = true
		_ = os.Rename(full, full+".old")
		_ = os.WriteFile(full, []byte("swapped-and-different-length"), 0o644)
	}
	t.Cleanup(func() { afterLstatHook = nil })
	if _, err := store.Read(ctx, rel); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Read after Lstat-open swap = %v, want validation", err)
	}
	// Same check on the streaming Open path.
	rel2 := "images/chat1/img2.png"
	if err := store.Write(ctx, rel2, []byte("original")); err != nil {
		t.Fatalf("Write rel2: %v", err)
	}
	full2 := filepath.Join(root, filepath.FromSlash(rel2))
	swapped = false
	afterLstatHook = func() {
		if swapped {
			return
		}
		swapped = true
		_ = os.Rename(full2, full2+".old")
		_ = os.WriteFile(full2, []byte("swapped-and-different-length"), 0o644)
	}
	if _, _, err := store.Open(ctx, rel2); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Open after Lstat-open swap = %v, want validation", err)
	}
}

func TestMediaCleanupFailureRetriesSuccessfully(t *testing.T) {
	ctx := context.Background()
	root := filepath.Join(t.TempDir(), "media")
	db, err := storage.Open(ctx, filepath.Join(t.TempDir(), "profile.db"), storage.Profile)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	store := NewStore(root)
	mgr := NewManager(db, store, nil, Hooks{})
	// Block the owner directory removal with a regular file at its path so
	// post-commit cleanup fails.
	blocker := filepath.Join(root, "gallery", "character", "ent1")
	if err := os.MkdirAll(filepath.Dir(blocker), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(blocker, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx storage.Tx) error {
		return mgr.AssetCleanerTx(ctx, tx, "character", "ent1")
	}); err != nil {
		t.Fatalf("AssetCleanerTx: %v", err)
	}
	pending, lastErr := mgr.CleanupStatus()
	if pending != 1 || lastErr == nil {
		t.Fatalf("cleanup status after failure = pending=%d err=%v", pending, lastErr)
	}
	if err := mgr.RetryCleanup(ctx); err == nil {
		t.Fatal("RetryCleanup should still fail while blocker exists")
	}
	if err := os.Remove(blocker); err != nil {
		t.Fatal(err)
	}
	if err := mgr.RetryCleanup(ctx); err != nil {
		t.Fatalf("RetryCleanup after unblock: %v", err)
	}
	pending, lastErr = mgr.CleanupStatus()
	if pending != 0 || lastErr != nil {
		t.Fatalf("cleanup status after retry = pending=%d err=%v", pending, lastErr)
	}
}
