package storage_test

import (
	"context"
	"database/sql"
	"testing"

	"chronicles-decree/server/src/storage"
)

func schemaVersion(t *testing.T, db *sql.DB) int {
	t.Helper()
	var v int
	if err := db.QueryRow(`SELECT COALESCE(MAX(version),0) FROM schema_version`).Scan(&v); err != nil {
		t.Fatalf("schema_version: %v", err)
	}
	return v
}

func column(t *testing.T, db *sql.DB, table, name string) bool {
	t.Helper()
	rows, err := db.Query(`PRAGMA table_info(` + table + `)`)
	if err != nil {
		t.Fatalf("pragma %s: %v", table, err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var cid int
		var col, typ string
		var notNull, pk int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &col, &typ, &notNull, &dflt, &pk); err != nil {
			t.Fatalf("scan pragma %s: %v", table, err)
		}
		if col == name {
			return true
		}
	}
	return false
}

func TestFreshProfileBaseline(t *testing.T) {
	t.Parallel()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	if got := schemaVersion(t, store.Core()); got != 11 {
		t.Fatalf("schema version = %d, want 10", got)
	}
	if !column(t, store.Core(), "api", "name") {
		t.Fatal("api.name missing")
	}
	if column(t, store.Core(), "api", "type") {
		t.Fatal("api.type should not exist")
	}
	if !column(t, store.Core(), "connections", "type") {
		t.Fatal("connections.type missing")
	}
	if column(t, store.Core(), "character", "image_style") {
		t.Fatal("character.image_style should not exist")
	}
	for _, name := range []string{
		"persona", "notes", "description_trigger", "notes_trigger", "entries",
		"created_by", "version", "images", "personality", "example",
	} {
		if !column(t, store.Core(), "character", name) {
			t.Fatalf("character.%s missing", name)
		}
	}
	if !column(t, store.Core(), "lorebook", "book") {
		t.Fatal("lorebook.book missing")
	}
	if column(t, store.Core(), "promptbook", "owner") {
		t.Fatal("promptbook.owner should not exist")
	}
	if !column(t, store.Core(), "promptbook", "created_by") || !column(t, store.Core(), "promptbook", "version") {
		t.Fatal("promptbook identity metadata missing")
	}
	if !column(t, store.Core(), "quick_reply", "shortcut") {
		t.Fatal("quick_reply table missing")
	}
}

func TestFreshChatBaseline(t *testing.T) {
	t.Parallel()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	id, err := store.CreateChat(context.Background())
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	db, err := store.Chat(context.Background(), id)
	if err != nil {
		t.Fatalf("Chat: %v", err)
	}
	if got := schemaVersion(t, db); got != 6 {
		t.Fatalf("chat schema version = %d, want 6", got)
	}
	if !column(t, db, "lorebook", "config") {
		t.Fatal("chat lorebook.config missing")
	}
	if !column(t, db, "chatlog", "position") || !column(t, db, "chatlog", "member") {
		t.Fatal("chatlog ordering columns missing")
	}
	if !column(t, db, "chatlog", "meta") {
		t.Fatal("turn metadata column missing")
	}
	if !column(t, db, "turn_group", "group_id") || !column(t, db, "turn_draft", "draft_key") {
		t.Fatal("turn draft tables missing")
	}
	if !column(t, db, "chat_state", "writable") {
		t.Fatal("chat state table missing")
	}
	if column(t, db, "swipe", "member") {
		t.Fatal("legacy swipe table should be removed")
	}
}
