package storage_test

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"chronicles-decree/server/src/storage"
)

// TestOpenCore exercises Open: data dir creation, WAL mode, and the
// App_Core schema (config/secret/api/connections tables).
func TestOpenCore(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	m, err := storage.Open(dir)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() {
		if err := m.Close(); err != nil {
			t.Fatalf("Close: %v", err)
		}
	})

	core := m.Core()
	for _, table := range []string{"config", "secret", "api", "connections"} {
		var name string
		err := core.QueryRow(
			`SELECT name FROM sqlite_master WHERE type='table' AND name=?`, table,
		).Scan(&name)
		if err != nil {
			t.Fatalf("table %s missing: %v", table, err)
		}
	}

	var mode string
	if err := core.QueryRow(`PRAGMA journal_mode`).Scan(&mode); err != nil {
		t.Fatalf("journal_mode: %v", err)
	}
	if mode != "wal" {
		t.Fatalf("journal_mode = %q, want wal", mode)
	}
}

// TestSynchronousMode pins the app-level SQLite synchronous setting, including
// inheritance by lazily opened chat databases.
func TestSynchronousMode(t *testing.T) {
	t.Parallel()
	cases := map[string]int{"": 1, "normal": 1, "full": 2, "off": 0}
	for mode, want := range cases {
		dir := t.TempDir()
		m, err := storage.OpenWithOptions(dir, storage.Options{Synchronous: mode})
		if err != nil {
			t.Fatalf("%q: Open: %v", mode, err)
		}
		var got int
		if err := m.Core().QueryRow(`PRAGMA synchronous`).Scan(&got); err != nil {
			t.Fatalf("%q: pragma: %v", mode, err)
		}
		if got != want {
			t.Fatalf("%q: synchronous = %d, want %d", mode, got, want)
		}
		chatID, err := m.CreateChat(context.Background())
		if err != nil {
			t.Fatalf("%q: CreateChat: %v", mode, err)
		}
		chat, err := m.Chat(context.Background(), chatID)
		if err != nil {
			t.Fatalf("%q: Chat: %v", mode, err)
		}
		if err := chat.QueryRow(`PRAGMA synchronous`).Scan(&got); err != nil {
			t.Fatalf("%q: chat pragma: %v", mode, err)
		}
		if got != want {
			t.Fatalf("%q: chat synchronous = %d, want %d", mode, got, want)
		}
		if err := m.Close(); err != nil {
			t.Fatalf("%q: Close: %v", mode, err)
		}
	}
	if _, err := storage.OpenWithOptions(t.TempDir(), storage.Options{Synchronous: "sideways"}); err == nil {
		t.Fatal("unknown synchronous mode should fail")
	}
}

// TestCreateThenGetChat proves the walking skeleton's core flow: create a
// chat (new Chat_[ID].db + schema), write a log row, read it back, and
// see the ID counter advance for the next chat.
func TestCreateThenGetChat(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	m, err := storage.Open(dir)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() {
		if err := m.Close(); err != nil {
			t.Fatalf("Close: %v", err)
		}
	})

	ctx := context.Background()
	id1, err := m.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	if id1 != 1 {
		t.Fatalf("first chat id = %d, want 1", id1)
	}

	db, err := m.Chat(ctx, id1)
	if err != nil {
		t.Fatalf("Chat(%d): %v", id1, err)
	}
	if _, err := db.Exec(
		`INSERT INTO chatlog (role, text, summary, compressed, compressed_text)
		 VALUES (?, ?, ?, ?, ?)`,
		"user", "hello", "", 0, "",
	); err != nil {
		t.Fatalf("insert chatlog: %v", err)
	}
	var role, text string
	if err := db.QueryRow(`SELECT role, text FROM chatlog LIMIT 1`).Scan(&role, &text); err != nil {
		t.Fatalf("select chatlog: %v", err)
	}
	if role != "user" || text != "hello" {
		t.Fatalf("chatlog row = (%q, %q), want (user, hello)", role, text)
	}

	id2, err := m.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat #2: %v", err)
	}
	if id2 != 2 {
		t.Fatalf("second chat id = %d, want 2", id2)
	}

	ids, err := m.ChatIDs(ctx)
	if err != nil {
		t.Fatalf("ChatIDs: %v", err)
	}
	if len(ids) != 2 || ids[0] != 1 || ids[1] != 2 {
		t.Fatalf("ChatIDs = %v, want [1 2]", ids)
	}
}

// TestChatNotFound verifies ErrChatNotFound for a missing Chat_[ID].db.
func TestChatNotFound(t *testing.T) {
	t.Parallel()

	m, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() {
		if err := m.Close(); err != nil {
			t.Fatalf("Close: %v", err)
		}
	})

	if _, err := m.Chat(context.Background(), 42); err == nil {
		t.Fatal("Chat(42) succeeded, want ErrChatNotFound")
	}
}

// TestChatReopenAfterSweep exercises lazy closing: after the idle TTL
// sweeps the handle, Chat() reopens the same file without losing data.
func TestChatReopenAfterSweep(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	m, err := storage.Open(dir)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() {
		if err := m.Close(); err != nil {
			t.Fatalf("Close: %v", err)
		}
	})
	m.SetIdleTTL(50 * time.Millisecond)

	ctx := context.Background()
	id, err := m.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	db, err := m.Chat(ctx, id)
	if err != nil {
		t.Fatalf("Chat: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO chatlog (role, text) VALUES ('user', 'persisted')`); err != nil {
		t.Fatalf("insert: %v", err)
	}

	time.Sleep(80 * time.Millisecond) // > idleTTL; handle gets swept

	db2, err := m.Chat(ctx, id)
	if err != nil {
		t.Fatalf("Chat after sweep: %v", err)
	}
	var text string
	if err := db2.QueryRow(`SELECT text FROM chatlog LIMIT 1`).Scan(&text); err != nil {
		t.Fatalf("select after sweep: %v", err)
	}
	if text != "persisted" {
		t.Fatalf("text after sweep = %q, want persisted", text)
	}
}

// TestCoreChatFileLayout pins the on-disk naming contract (profile.db,
// Chat_1.db) so nothing silently renames them.
func TestCoreChatFileLayout(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	m, err := storage.Open(dir)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() {
		if err := m.Close(); err != nil {
			t.Fatalf("Close: %v", err)
		}
	})
	if _, err := m.CreateChat(context.Background()); err != nil {
		t.Fatalf("CreateChat: %v", err)
	}

	for _, name := range []string{"profile.db", "Chat_1.db"} {
		if _, err := os.Stat(filepath.Join(dir, name)); err != nil {
			t.Errorf("expected file %s: %v", name, err)
		}
	}
}
