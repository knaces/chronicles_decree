package storage_test

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"

	_ "modernc.org/sqlite"

	"chronicles-decree/server/src/storage"
)

func openRaw(t *testing.T, path string) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatalf("sql.Open: %v", err)
	}
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = db.Close() })
	return db
}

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

// TestLegacyAppCoreMigratesToV1 pins the cleanup migration: legacy
// character columns disappear, named user books appear, and the version
// becomes 1.
func TestLegacyAppCoreMigratesToV1(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	raw := openRaw(t, filepath.Join(dir, storage.AppCoreFile))
	schema := []string{
		`CREATE TABLE secret (id INTEGER PRIMARY KEY, name TEXT UNIQUE, secret TEXT, salt TEXT)`,
		`CREATE TABLE connections (id INTEGER PRIMARY KEY, type TEXT, name TEXT, api_id INTEGER, config TEXT)`,
		`CREATE TABLE character (
			id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE,
			note TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '',
			personality TEXT NOT NULL DEFAULT '', scenario TEXT NOT NULL DEFAULT '',
			first_message TEXT NOT NULL DEFAULT '', example_messages TEXT,
			system_prompt TEXT NOT NULL DEFAULT '', post_instructions TEXT NOT NULL DEFAULT '',
			tags TEXT, config TEXT,
			created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
		)`,
		`INSERT INTO character (name, description, personality, created_at, updated_at)
		 VALUES ('Mira', 'Scout.', 'Terse.', 1, 1)`,
		`CREATE TABLE lorebook (
			id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, name TEXT NOT NULL,
			config TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
			created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0
		)`,
	}
	for _, stmt := range schema {
		if _, err := raw.Exec(stmt); err != nil {
			t.Fatalf("legacy schema: %v", err)
		}
	}
	raw.Close()

	store, err := storage.Open(dir)
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	if got := schemaVersion(t, store.Core()); got != 1 {
		t.Fatalf("schema version = %d, want 1", got)
	}
	if column(t, store.Core(), "character", "personality") {
		t.Fatal("legacy character.personality survived")
	}
	if !column(t, store.Core(), "character", "image_style") {
		t.Fatal("character.image_style missing")
	}
	var description string
	if err := store.Core().QueryRow(`SELECT description FROM character WHERE name='Mira'`).Scan(&description); err != nil {
		t.Fatalf("character row: %v", err)
	}
	if description != "Scout." {
		t.Fatalf("character description = %q", description)
	}
	if !column(t, store.Core(), "lorebook", "book") {
		t.Fatal("lorebook.book missing")
	}
}

// TestLegacyChatMigratesToV1 pins the chat cleanup: old lorebook rows are
// replaced with the JSON-spec table and chatlog gains ordering columns.
func TestLegacyChatMigratesToV1(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	raw := openRaw(t, filepath.Join(dir, "Chat_7.db"))
	schema := []string{
		`CREATE TABLE lorebook (
			id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL,
			trigger_type TEXT NOT NULL DEFAULT 'keyword', keywords TEXT,
			probability REAL, content TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1
		)`,
		`INSERT INTO lorebook (name, content) VALUES ('old', 'old content')`,
		`CREATE TABLE chatlog (
			id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL DEFAULT 0,
			role TEXT NOT NULL, text TEXT NOT NULL, summary TEXT,
			compressed INTEGER NOT NULL DEFAULT 0, compressed_text TEXT
		)`,
	}
	for _, stmt := range schema {
		if _, err := raw.Exec(stmt); err != nil {
			t.Fatalf("legacy chat schema: %v", err)
		}
	}
	raw.Close()

	store, err := storage.Open(dir)
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	chatDB, err := store.Chat(context.Background(), 7)
	if err != nil {
		t.Fatalf("open chat: %v", err)
	}
	if got := schemaVersion(t, chatDB); got != 1 {
		t.Fatalf("chat schema version = %d, want 1", got)
	}
	if !column(t, chatDB, "lorebook", "config") {
		t.Fatal("chat lorebook.config missing")
	}
	if column(t, chatDB, "lorebook", "trigger_type") {
		t.Fatal("legacy chat lorebook.trigger_type survived")
	}
	if !column(t, chatDB, "chatlog", "position") || !column(t, chatDB, "chatlog", "member") {
		t.Fatal("chatlog ordering columns missing")
	}
}
