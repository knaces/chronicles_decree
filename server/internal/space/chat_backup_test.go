package space_test

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/space"
	"chronicles-decree/server/internal/storage"
)

func insertChatProbe(t *testing.T, db *storage.DB, rowID string) {
	t.Helper()
	ctx := context.Background()
	if err := db.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx,
			`INSERT INTO chat_row (id, position, role, created_at, updated_at) VALUES (?, 0, 'user', 1, 1)`,
			rowID)
		return err
	}); err != nil {
		t.Fatalf("insert chat_row %q: %v", rowID, err)
	}
}

func writeClosedChatDB(t *testing.T, path, rowID string) {
	t.Helper()
	ctx := context.Background()
	db, err := storage.Open(ctx, path, storage.Chat)
	if err != nil {
		t.Fatalf("storage.Open chat %q: %v", path, err)
	}
	insertChatProbe(t, db, rowID)
	if err := db.Close(); err != nil {
		t.Fatalf("close chat db %q: %v", path, err)
	}
}

func verifySnapshotChat(t *testing.T, path string, wantRows int) {
	t.Helper()
	ctx := context.Background()
	db, err := storage.Open(ctx, path, storage.Chat)
	if err != nil {
		t.Fatalf("open snapshot chat %q: %v", path, err)
	}
	defer db.Close()
	var count int
	if err := db.Read(ctx, func(tx storage.Tx) error {
		return tx.QueryRow(ctx, `SELECT COUNT(*) FROM chat_row`).Scan(&count)
	}); err != nil {
		t.Fatalf("read snapshot chat %q: %v", path, err)
	}
	if count != wantRows {
		t.Fatalf("snapshot chat %q rows = %d, want %d", path, count, wantRows)
	}
}

func TestOpenSpaceBuildsChatStoreAndCloseClosesHandles(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	clk := newTestClock()
	m := space.NewManager(dataDir, loadShippedDefaults(t), clk.Now, space.Options{IdleTTL: time.Hour})
	t.Cleanup(func() { _ = m.Close(ctx) })

	const accountID = "acct-chat-store"
	sp, release, err := m.BeginUse(ctx, accountID)
	if err != nil {
		t.Fatalf("BeginUse: %v", err)
	}
	if sp.Chats == nil {
		t.Fatal("Space.Chats is nil")
	}
	path, err := sp.Chats.Path("c1")
	if err != nil {
		t.Fatalf("Chats.Path: %v", err)
	}
	want := filepath.Join(space.ChatDir(dataDir, accountID), "Chat_c1.db")
	if path != want {
		t.Fatalf("Chats.Path = %q, want %q", path, want)
	}
	if fileExists(path) {
		t.Fatal("chat db exists before Acquire")
	}

	sess, err := sp.Chats.Acquire(ctx, "c1")
	if err != nil {
		t.Fatalf("Chats.Acquire: %v", err)
	}
	insertChatProbe(t, sess.DB, "probe-shared")
	if !fileExists(path) {
		t.Fatal("chat db not created by Acquire")
	}

	if err := m.Close(ctx); err != nil {
		t.Fatalf("Manager.Close: %v", err)
	}
	if _, err := sp.Chats.Acquire(ctx, "c1"); err == nil {
		t.Fatal("Chats.Acquire after space Close = nil, want error")
	}
	if err := sess.DB.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx,
			`INSERT INTO chat_row (id, position, role, created_at, updated_at) VALUES ('after-close', 1, 'user', 1, 1)`)
		return err
	}); err == nil {
		t.Fatal("chat handle usable after space Close")
	}
	sess.Release()
	release()

	verifySnapshotChat(t, path, 1)
}

func TestSnapshotChatOpenAndClosedPaths(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	clk := newTestClock()
	m := space.NewManager(dataDir, loadShippedDefaults(t), clk.Now, space.Options{IdleTTL: time.Hour})
	t.Cleanup(func() { _ = m.Close(ctx) })

	const accountID = "acct-snap-open"
	sp, release, err := m.BeginUse(ctx, accountID)
	if err != nil {
		t.Fatalf("BeginUse: %v", err)
	}
	defer release()

	// Open handle snapshots through the live store handle.
	openSrc, err := sp.Chats.Path("open1")
	if err != nil {
		t.Fatalf("Path open1: %v", err)
	}
	sess, err := sp.Chats.Acquire(ctx, "open1")
	if err != nil {
		t.Fatalf("Acquire open1: %v", err)
	}
	insertChatProbe(t, sess.DB, "probe-open")
	sess.Release() // handle remains open
	openDest := filepath.Join(t.TempDir(), "out", "Chat_open1.db")
	if err := m.SnapshotChat(ctx, accountID, openSrc, openDest); err != nil {
		t.Fatalf("SnapshotChat open handle: %v", err)
	}
	verifySnapshotChat(t, openDest, 1)

	// Space open, chat never opened: closed file copy.
	closedSrc := filepath.Join(space.ChatDir(dataDir, accountID), "Chat_closed1.db")
	writeClosedChatDB(t, closedSrc, "probe-closed")
	closedDest := filepath.Join(t.TempDir(), "out", "Chat_closed1.db")
	if err := m.SnapshotChat(ctx, accountID, closedSrc, closedDest); err != nil {
		t.Fatalf("SnapshotChat closed chat with open space: %v", err)
	}
	verifySnapshotChat(t, closedDest, 1)

	// Unparseable chat basename falls back to a closed file copy.
	oddSrc := filepath.Join(space.ChatDir(dataDir, accountID), "other.db")
	writeClosedChatDB(t, oddSrc, "probe-odd")
	oddDest := filepath.Join(t.TempDir(), "out", "other.db")
	if err := m.SnapshotChat(ctx, accountID, oddSrc, oddDest); err != nil {
		t.Fatalf("SnapshotChat odd basename: %v", err)
	}
	verifySnapshotChat(t, oddDest, 1)

	// Missing source returns nil and writes nothing.
	missingSrc := filepath.Join(space.ChatDir(dataDir, accountID), "Chat_missing.db")
	missingDest := filepath.Join(t.TempDir(), "missing.db")
	if err := m.SnapshotChat(ctx, accountID, missingSrc, missingDest); err != nil {
		t.Fatalf("SnapshotChat missing source = %v, want nil", err)
	}
	if fileExists(missingDest) {
		t.Fatal("SnapshotChat missing source created destination")
	}

	// Non-regular source errors.
	dirSrc := filepath.Join(space.ChatDir(dataDir, accountID), "Chat_dir.db")
	if err := os.Mkdir(dirSrc, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := m.SnapshotChat(ctx, accountID, dirSrc, filepath.Join(t.TempDir(), "dir.db")); err == nil {
		t.Fatal("SnapshotChat non-regular source = nil, want error")
	}

	// Paths outside the account chat directory are rejected.
	outside := filepath.Join(dataDir, "escape", "Chat_x.db")
	if err := m.SnapshotChat(ctx, accountID, outside, filepath.Join(t.TempDir(), "x.db")); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("SnapshotChat outside path = %v, want validation error", err)
	}
	traversal := filepath.Join(space.ChatDir(dataDir, accountID), "..", "Chat_x.db")
	if err := m.SnapshotChat(ctx, accountID, traversal, filepath.Join(t.TempDir(), "trav.db")); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("SnapshotChat traversal path = %v, want validation error", err)
	}
	if err := m.SnapshotChat(ctx, "../bad", openSrc, filepath.Join(t.TempDir(), "badacct.db")); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("SnapshotChat invalid account = %v, want validation error", err)
	}
}

func TestSnapshotChatClosedSpaceFallback(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	clk := newTestClock()
	m := space.NewManager(dataDir, loadShippedDefaults(t), clk.Now, space.Options{IdleTTL: time.Hour})
	t.Cleanup(func() { _ = m.Close(ctx) })

	const accountID = "acct-snap-closed"
	src := filepath.Join(space.ChatDir(dataDir, accountID), "Chat_closed2.db")
	writeClosedChatDB(t, src, "probe-closed-space")
	dest := filepath.Join(t.TempDir(), "out", "Chat_closed2.db")
	if err := m.SnapshotChat(ctx, accountID, src, dest); err != nil {
		t.Fatalf("SnapshotChat closed space: %v", err)
	}
	verifySnapshotChat(t, dest, 1)

	// Present regular sidecars are copied next to the destination.
	sideSrc := filepath.Join(space.ChatDir(dataDir, accountID), "Chat_side.db")
	if err := os.WriteFile(sideSrc, []byte("main"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(sideSrc+"-wal", []byte("wal"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(sideSrc+"-shm", []byte("shm"), 0o644); err != nil {
		t.Fatal(err)
	}
	sideDest := filepath.Join(t.TempDir(), "side", "Chat_side.db")
	if err := m.SnapshotChat(ctx, accountID, sideSrc, sideDest); err != nil {
		t.Fatalf("SnapshotChat sidecars: %v", err)
	}
	for path, want := range map[string]string{
		sideDest:          "main",
		sideDest + "-wal": "wal",
		sideDest + "-shm": "shm",
	} {
		data, err := os.ReadFile(path)
		if err != nil || string(data) != want {
			t.Fatalf("sidecar copy %q = %q, %v; want %q", path, data, err, want)
		}
	}

	// Open then close the space so SnapshotChat takes the closed-space path.
	sp, release, err := m.BeginUse(ctx, accountID)
	if err != nil {
		t.Fatalf("BeginUse: %v", err)
	}
	if sp.Chats == nil {
		t.Fatal("Space.Chats is nil")
	}
	release()
	if err := m.Close(ctx); err != nil {
		t.Fatalf("Manager.Close: %v", err)
	}

	dest2 := filepath.Join(t.TempDir(), "out2", "Chat_closed2.db")
	if err := m.SnapshotChat(ctx, accountID, src, dest2); err != nil {
		t.Fatalf("SnapshotChat after space close: %v", err)
	}
	verifySnapshotChat(t, dest2, 1)

	missingSrc := filepath.Join(space.ChatDir(dataDir, accountID), "Chat_none.db")
	if err := m.SnapshotChat(ctx, accountID, missingSrc, filepath.Join(t.TempDir(), "none.db")); err != nil {
		t.Fatalf("SnapshotChat closed space missing source = %v, want nil", err)
	}
}
