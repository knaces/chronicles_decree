package storage_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"path/filepath"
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
	if got := schemaVersion(t, store.Core()); got != 21 {
		t.Fatalf("schema version = %d, want 21", got)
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
	if !column(t, store.Core(), "promptbook", "placement") || !column(t, store.Core(), "promptbook", "scope") {
		t.Fatal("promptbook placement/scope missing")
	}
	if !column(t, store.Core(), "quick_reply", "shortcut") {
		t.Fatal("quick_reply table missing")
	}
	if !column(t, store.Core(), "ui_state", "value") || !column(t, store.Core(), "ui_state", "scope") {
		t.Fatal("ui_state table missing")
	}
	for _, name := range []string{"idx_ui_state_scope", "idx_ui_state_ui_scope"} {
		if !indexExists(t, store.Core(), name) {
			t.Fatalf("index %s missing", name)
		}
	}
}

// indexExists reports one named index in the database.
func indexExists(t *testing.T, db *sql.DB, name string) bool {
	t.Helper()
	var n int
	if err := db.QueryRow(
		`SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = ?`, name).Scan(&n); err != nil {
		t.Fatalf("index lookup %s: %v", name, err)
	}
	return n > 0
}

func TestFreshSystemAuthSchema(t *testing.T) {
	t.Parallel()
	store, err := storage.OpenSystem(t.TempDir())
	if err != nil {
		t.Fatalf("OpenSystem: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	if got := schemaVersion(t, store.DB()); got != 3 {
		t.Fatalf("system schema version = %d, want 3", got)
	}
	if !column(t, store.DB(), "auth_session", "generation") ||
		!column(t, store.DB(), "auth_session", "device_hash") {
		t.Fatal("auth_session columns missing")
	}
	if !column(t, store.DB(), "auth_token", "used_at") ||
		!column(t, store.DB(), "auth_token", "kind") {
		t.Fatal("auth_token columns missing")
	}
	var legacy int
	if err := store.DB().QueryRow(
		`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='sessions'`).Scan(&legacy); err != nil {
		t.Fatalf("sessions lookup: %v", err)
	}
	if legacy != 0 {
		t.Fatal("legacy sessions table should be gone")
	}
}

// TestSystemSessionMigration upgrades a v2 sessions row into an auth family
// and access token without losing the login.
func TestSystemSessionMigration(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	db, err := sql.Open("sqlite", filepath.Join(dir, storage.SystemFile))
	if err != nil {
		t.Fatalf("open raw: %v", err)
	}
	statements := []string{
		`CREATE TABLE schema_version (version INTEGER NOT NULL)`,
		`INSERT INTO schema_version (version) VALUES (1), (2)`,
		`CREATE TABLE users (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			username TEXT NOT NULL UNIQUE COLLATE NOCASE,
			password_hash TEXT NOT NULL DEFAULT '',
			role TEXT NOT NULL DEFAULT 'user',
			created_at INTEGER NOT NULL DEFAULT (unixepoch()),
			updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
			last_login_at INTEGER NOT NULL DEFAULT 0)`,
		`INSERT INTO users (username, password_hash, role) VALUES ('one', 'x', 'admin')`,
		`CREATE TABLE sessions (
			token_hash TEXT PRIMARY KEY,
			user_id INTEGER NOT NULL,
			created_at INTEGER NOT NULL,
			expires_at INTEGER NOT NULL,
			last_seen_at INTEGER NOT NULL,
			device_hash TEXT NOT NULL DEFAULT '',
			ua_hash TEXT NOT NULL DEFAULT '',
			ip_prefix TEXT NOT NULL DEFAULT '',
			risk TEXT NOT NULL DEFAULT '')`,
		`INSERT INTO sessions
		 (token_hash, user_id, created_at, expires_at, last_seen_at, device_hash, ua_hash, ip_prefix, risk)
		 VALUES ('legacyhash', 1, 100, 9999999999, 100, 'dev', 'ua', '10.0.0.0/24', '')`,
		`CREATE TABLE system_config (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
	}
	for _, stmt := range statements {
		if _, err := db.Exec(stmt); err != nil {
			_ = db.Close()
			t.Fatalf("prepare legacy db: %v", err)
		}
	}
	if err := db.Close(); err != nil {
		t.Fatalf("close raw: %v", err)
	}

	store, err := storage.OpenSystem(dir)
	if err != nil {
		t.Fatalf("OpenSystem: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	if got := schemaVersion(t, store.DB()); got != 3 {
		t.Fatalf("schema version = %d, want 3", got)
	}
	ctx := context.Background()
	if _, err := store.AuthSessionForAccess(ctx, "legacyhash", 200); err != nil {
		t.Fatalf("migrated access token: %v", err)
	}
	if _, err := store.GetAuthSession(ctx, "legacyhash"); err != nil {
		t.Fatalf("migrated family: %v", err)
	}
	var legacy int
	if err := store.DB().QueryRow(
		`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='sessions'`).Scan(&legacy); err != nil {
		t.Fatalf("sessions lookup: %v", err)
	}
	if legacy != 0 {
		t.Fatal("legacy sessions table should be dropped")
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
	if got := schemaVersion(t, db); got != 11 {
		t.Fatalf("chat schema version = %d, want 11", got)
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
	if !column(t, db, "chatlog", "parent_id") || !column(t, db, "chatlog", "parent_ids") {
		t.Fatal("turn parent columns missing")
	}
	if column(t, db, "turn_group", "group_id") || column(t, db, "turn_draft", "draft_key") {
		t.Fatal("retired turn draft tables should be removed")
	}
	if column(t, db, "image", "draft_key") {
		t.Fatal("retired image draft key should be removed")
	}
	if !column(t, db, "chat_favorite", "scope") {
		t.Fatal("chat favorite table missing")
	}
	if column(t, db, "chat_state", "writable") {
		t.Fatal("retired chat state table should be removed")
	}
	if column(t, db, "swipe", "member") {
		t.Fatal("legacy swipe table should be removed")
	}
}

// TestProfilePromptSnapshotMigration pins the one-store move: the legacy
// profile_defaults JSON lands under user.config.legacy_prompt_snapshot (keeping
// existing config), and the table is dropped.
func TestProfilePromptSnapshotMigration(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	db, err := sql.Open("sqlite", filepath.Join(dir, storage.ProfileFile))
	if err != nil {
		t.Fatalf("open raw: %v", err)
	}
	statements := []string{
		`CREATE TABLE schema_version (version INTEGER NOT NULL)`,
		`INSERT INTO schema_version (version) VALUES (19)`,
		`CREATE TABLE user (id INTEGER PRIMARY KEY, name TEXT NOT NULL, note TEXT, config TEXT)`,
		`INSERT INTO user (id, name, config) VALUES (1, 'User', '{"ui":{"font":"serif"}}')`,
		`CREATE TABLE profile_defaults (
			id INTEGER PRIMARY KEY,
			config TEXT NOT NULL,
			origin_version TEXT NOT NULL DEFAULT '',
			imported_at INTEGER NOT NULL DEFAULT 0,
			updated_at INTEGER NOT NULL DEFAULT 0)`,
		`INSERT INTO profile_defaults (id, config) VALUES (1, '{"party_generation":{"single":"LEGACY"},"db":"legacy db"}')`,
	}
	for _, stmt := range statements {
		if _, err := db.Exec(stmt); err != nil {
			t.Fatalf("seed raw db: %v", err)
		}
	}
	if err := db.Close(); err != nil {
		t.Fatalf("close raw: %v", err)
	}

	store, err := storage.Open(dir)
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	var legacy int
	if err := store.Core().QueryRow(
		`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='profile_defaults'`).Scan(&legacy); err != nil {
		t.Fatalf("profile_defaults lookup: %v", err)
	}
	if legacy != 0 {
		t.Fatal("profile_defaults should be dropped")
	}
	ctx := context.Background()
	rec, err := store.GetUser(ctx)
	if err != nil {
		t.Fatalf("GetUser: %v", err)
	}
	var config map[string]any
	if err := json.Unmarshal([]byte(rec.Config), &config); err != nil {
		t.Fatalf("config decode: %v", err)
	}
	if _, ok := config["ui"]; !ok {
		t.Fatalf("existing config dropped: %#v", config)
	}
	snapshot, ok := config["legacy_prompt_snapshot"].(map[string]any)
	if !ok {
		t.Fatalf("legacy snapshot missing: %#v", config)
	}
	prompt, _ := snapshot["party_generation"].(map[string]any)
	if prompt["single"] != "LEGACY" {
		t.Fatalf("snapshot = %#v", snapshot)
	}
}
