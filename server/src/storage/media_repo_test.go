package storage_test

import (
	"context"
	"errors"
	"testing"

	"chronicles-decree/server/src/storage"
)

// TestSQLiteTuningPragmas pins the per-connection settings applied by
// OpenWithOptions.
func TestSQLiteTuningPragmas(t *testing.T) {
	t.Parallel()
	m, err := storage.OpenWithOptions(t.TempDir(), storage.Options{
		BusyTimeoutMS: 1234, CacheSizeKiB: 4096, TempStore: "memory", MmapSizeMB: 32,
	})
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = m.Close() })
	ctx := context.Background()
	var busy, cache, mmap int
	var temp string
	var foreign int
	if err := m.Core().QueryRowContext(ctx, `PRAGMA busy_timeout`).Scan(&busy); err != nil {
		t.Fatalf("busy_timeout: %v", err)
	}
	if err := m.Core().QueryRowContext(ctx, `PRAGMA cache_size`).Scan(&cache); err != nil {
		t.Fatalf("cache_size: %v", err)
	}
	if err := m.Core().QueryRowContext(ctx, `PRAGMA temp_store`).Scan(&temp); err != nil {
		t.Fatalf("temp_store: %v", err)
	}
	if err := m.Core().QueryRowContext(ctx, `PRAGMA foreign_keys`).Scan(&foreign); err != nil {
		t.Fatalf("foreign_keys: %v", err)
	}
	if err := m.Core().QueryRowContext(ctx, `PRAGMA mmap_size`).Scan(&mmap); err != nil {
		t.Fatalf("mmap_size: %v", err)
	}
	if busy != 1234 || cache != -4096 || temp != "2" || foreign != 1 || mmap != 32<<20 {
		t.Fatalf("pragmas = busy %d cache %d temp %q fk %d mmap %d", busy, cache, temp, foreign, mmap)
	}
}

// update, replace, and owner cleanup.
// TestReadTxSnapshot pins the read-only snapshot helper: queries work inside
// the snapshot, COMMIT/ROLLBACK reset query_only, and the connection is usable
// for writes afterwards.
func TestReadTxSnapshot(t *testing.T) {
	t.Parallel()
	m, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = m.Close() })
	ctx := context.Background()
	if _, err := m.InsertCharacter(ctx, storage.CharacterRecord{Name: "Mira"}); err != nil {
		t.Fatalf("seed: %v", err)
	}

	tx, err := m.BeginRead(ctx)
	if err != nil {
		t.Fatalf("BeginRead: %v", err)
	}
	var name string
	if err := tx.QueryRowContext(ctx, `SELECT name FROM character WHERE name = 'Mira'`).Scan(&name); err != nil || name != "Mira" {
		t.Fatalf("snapshot query = %q %v", name, err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatalf("Commit: %v", err)
	}
	// query_only must be off again, or the next write fails.
	if _, err := m.InsertCharacter(ctx, storage.CharacterRecord{Name: "Kael"}); err != nil {
		t.Fatalf("write after snapshot: %v", err)
	}

	tx, err = m.BeginRead(ctx)
	if err != nil {
		t.Fatalf("BeginRead 2: %v", err)
	}
	if err := tx.Rollback(); err != nil {
		t.Fatalf("Rollback: %v", err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatalf("Commit after rollback = %v", err)
	}
	if _, err := m.InsertCharacter(ctx, storage.CharacterRecord{Name: "Ren"}); err != nil {
		t.Fatalf("write after rollback: %v", err)
	}

	chatID, err := m.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	chatTx, err := m.BeginChatRead(ctx, chatID)
	if err != nil {
		t.Fatalf("BeginChatRead: %v", err)
	}
	var count int
	if err := chatTx.QueryRowContext(ctx, `SELECT COUNT(*) FROM chatlog`).Scan(&count); err != nil || count != 0 {
		t.Fatalf("chat snapshot = %d %v", count, err)
	}
	if err := chatTx.Rollback(); err != nil {
		t.Fatalf("chat rollback: %v", err)
	}
}

// TestMediaRepoRoundTrip pins the media index: owner-scoped names, ordering,
// update, replace, and owner cleanup.
func TestMediaRepoRoundTrip(t *testing.T) {
	t.Parallel()
	m, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = m.Close() })
	ctx := context.Background()

	first, err := m.InsertMedia(ctx, storage.MediaRecord{
		Kind: "universe", OwnerID: 7, Name: "a.png", File: "universe/7/0/a.png",
		Tags: []string{"scene"}, Note: "cover",
	})
	if err != nil {
		t.Fatalf("Insert: %v", err)
	}
	if first.ID == 0 || first.Position != 1000 || first.CreatedAt == 0 {
		t.Fatalf("first = %+v", first)
	}
	second, err := m.InsertMedia(ctx, storage.MediaRecord{
		Kind: "universe", OwnerID: 7, Name: "b.png", File: "universe/7/0/b.png",
	})
	if err != nil {
		t.Fatalf("Insert 2: %v", err)
	}
	if second.Position != 2000 {
		t.Fatalf("second position = %v", second.Position)
	}
	rows, err := m.ListMedia(ctx, "universe", 7)
	if err != nil || len(rows) != 2 || rows[0].Name != "a.png" || rows[1].Name != "b.png" {
		t.Fatalf("list = %+v %v", rows, err)
	}
	if rows[0].Tags[0] != "scene" || rows[0].Note != "cover" {
		t.Fatalf("metadata = %+v", rows[0])
	}
	if count, err := m.CountMedia(ctx, "universe", 7); err != nil || count != 2 {
		t.Fatalf("count = %d %v", count, err)
	}

	first.Position = 0
	first.Note = "primary"
	first.Tags = []string{"alt"}
	if err := m.UpdateMedia(ctx, first); err != nil {
		t.Fatalf("Update: %v", err)
	}
	rows, _ = m.ListMedia(ctx, "universe", 7)
	if rows[0].Name != "a.png" || rows[0].Note != "primary" || rows[0].Tags[0] != "alt" {
		t.Fatalf("after update = %+v", rows)
	}
	if err := m.UpdateMedia(ctx, storage.MediaRecord{ID: 999, Name: "x"}); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("missing update = %v", err)
	}

	if err := m.DeleteMedia(ctx, "universe", 7, "b.png"); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if err := m.DeleteMedia(ctx, "universe", 7, "b.png"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("second delete = %v", err)
	}
	if err := m.ReplaceMediaRows(ctx, "universe", 7, []storage.MediaRecord{
		{Kind: "universe", OwnerID: 7, Name: "c.png", File: "universe/7/1/c.png", Position: 1000},
		{Kind: "universe", OwnerID: 7, Name: "d.png", File: "universe/7/1/d.png", Position: 2000},
	}); err != nil {
		t.Fatalf("Replace: %v", err)
	}
	rows, _ = m.ListMedia(ctx, "universe", 7)
	if len(rows) != 2 || rows[0].Name != "c.png" || rows[1].Name != "d.png" {
		t.Fatalf("after replace = %+v", rows)
	}
	if err := m.DeleteMediaOwner(ctx, "universe", 7); err != nil {
		t.Fatalf("DeleteOwner: %v", err)
	}
	if rows, _ := m.ListMedia(ctx, "universe", 7); len(rows) != 0 {
		t.Fatalf("owner rows remain: %+v", rows)
	}
	if _, err := m.GetMedia(ctx, "universe", 7, "c.png"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("get missing = %v", err)
	}
}
