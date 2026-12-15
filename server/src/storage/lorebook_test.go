package storage_test

import (
	"context"
	"errors"
	"testing"

	"chronicles-decree/server/src/storage"
)

// TestRenameLorebookBook pins B-28: a missing book reports ErrNotFound instead
// of silent success, and an existing book moves its entries with it.
func TestRenameLorebookBook(t *testing.T) {
	t.Parallel()
	m, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = m.Close() })
	ctx := context.Background()

	if err := m.RenameLorebookBook(ctx, "user", "missing", "next"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("missing rename err = %v", err)
	}
	if _, err := m.PutLorebookBook(ctx, storage.LorebookBookRecord{
		Scope: "user", Name: "old", Note: "n",
	}); err != nil {
		t.Fatalf("put book: %v", err)
	}
	if _, err := m.PutCoreLorebook(ctx, storage.LorebookRecord{
		Scope: "user", Book: "old", Name: "entry", Config: `{"description":"x"}`, Enabled: true,
	}, ""); err != nil {
		t.Fatalf("put entry: %v", err)
	}
	if err := m.RenameLorebookBook(ctx, "user", "old", "new"); err != nil {
		t.Fatalf("rename: %v", err)
	}
	entries, err := m.ListCoreLorebooks(ctx, "user", "new")
	if err != nil || len(entries) != 1 || entries[0].Name != "entry" {
		t.Fatalf("renamed entries = %+v, err=%v", entries, err)
	}
	books, err := m.ListLorebookBooks(ctx, "user")
	if err != nil || len(books) != 1 || books[0].Name != "new" {
		t.Fatalf("renamed books = %+v, err=%v", books, err)
	}
}
