// Package storage owns the two SQLite tiers defined by the spec:
// App_Core.db (global) and Chat_[ID].db (per chat), both in WAL mode.
package storage

import (
	"context"
	"database/sql"
	"fmt"
)

// App Core schema (spec §SQLite schema, APPLICATION section).
var appCoreStatements = []string{
	`CREATE TABLE IF NOT EXISTS schema_version (
		version INTEGER NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS config (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		type TEXT NOT NULL DEFAULT 'app',
		key TEXT NOT NULL,
		value TEXT
	)`,
	`CREATE UNIQUE INDEX IF NOT EXISTS config_type_key ON config (type, key)`,
	`CREATE TABLE IF NOT EXISTS secret (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		name TEXT NOT NULL UNIQUE,
		account TEXT NOT NULL DEFAULT '',
		secret TEXT NOT NULL,
		salt TEXT
	)`,
	// Generic api configuration (provider key, base URL, provider JSON).
	`CREATE TABLE IF NOT EXISTS api (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		type TEXT NOT NULL,            -- 'chat' | 'image'
		connection TEXT NOT NULL,      -- base URL
		api TEXT NOT NULL,             -- provider key: openai, anthropic, ...
		config TEXT                    -- JSON: auth secret reference, default headers, ...
	)`,
	// Downstream configuration building on an api row (model choice etc.).
	// The base URL always comes from the parent api row.
	`CREATE TABLE IF NOT EXISTS connections (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		type TEXT NOT NULL,            -- 'chat' | 'image'; must equal parent api.type
		name TEXT NOT NULL,
		provider TEXT NOT NULL DEFAULT '', -- upstream router/aggregator (nanogpt, openrouter, ...)
		api_id INTEGER NOT NULL REFERENCES api(id) ON DELETE CASCADE,
		config TEXT                    -- JSON blob; api package owns its types
	)`,
	`CREATE UNIQUE INDEX IF NOT EXISTS connections_type_name ON connections (type, name)`,
	// Single local user profile (the user layer wrapper: identity +
	// user-stored attachments). id = 1; config is a JSON blob.
	`CREATE TABLE IF NOT EXISTS user (
		id INTEGER PRIMARY KEY,
		name TEXT NOT NULL,
		note TEXT,
		config TEXT
	)`,
	// Promptbook: user-defined shareable instruction supplements.
	// Universes/user config reference entries by name; text is prompt
	// text, note is meta only. owner '' = shared/public.
	`CREATE TABLE IF NOT EXISTS promptbook (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		name TEXT NOT NULL UNIQUE,
		note TEXT NOT NULL DEFAULT '',
		text TEXT NOT NULL,
		owner TEXT NOT NULL DEFAULT '',
		position REAL NOT NULL DEFAULT 0,
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL
	)`,
	// Character definitions: personas and NPCs share one sheet shape.
	// source = '' for user-created rows; 'universe:<Name>' for imported
	// universe cards (source_key = the card file stem).
	`CREATE TABLE IF NOT EXISTS character (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		name TEXT NOT NULL UNIQUE,
		note TEXT NOT NULL DEFAULT '',
		description TEXT NOT NULL DEFAULT '',
		party_single_response_pre TEXT NOT NULL DEFAULT '',
		party_single_response_post TEXT NOT NULL DEFAULT '',
		image_style TEXT NOT NULL DEFAULT '',
		tags TEXT,
		config TEXT,
		source TEXT NOT NULL DEFAULT '',
		source_key TEXT NOT NULL DEFAULT '',
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL
	)`,
	// character_source_key is created by migration v1, after the legacy
	// character table (which may lack source/source_key) is rebuilt.
	// Global/user lorebook libraries (universe lorebooks stay embedded in
	// the universe card; chat lorebooks live in Chat_[ID].db).
	`CREATE TABLE IF NOT EXISTS lorebook_book (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		scope TEXT NOT NULL,            -- user
		name TEXT NOT NULL,
		note TEXT NOT NULL DEFAULT '',
		created_at INTEGER NOT NULL DEFAULT 0,
		updated_at INTEGER NOT NULL DEFAULT 0
	)`,
	`CREATE UNIQUE INDEX IF NOT EXISTS lorebook_book_scope_name
		ON lorebook_book (scope, name)`,
	`CREATE TABLE IF NOT EXISTS lorebook (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		scope TEXT NOT NULL,            -- user
		book TEXT NOT NULL DEFAULT '',  -- user lorebook name
		name TEXT NOT NULL,
		config TEXT NOT NULL,           -- JSON lorebooks.Spec
		enabled INTEGER NOT NULL DEFAULT 1,
		created_at INTEGER NOT NULL DEFAULT 0,
		updated_at INTEGER NOT NULL DEFAULT 0
	)`,
}

// Per-chat schema (spec §SQLite schema, Chat_[ID] section).
// lorebook and party columns are provisional; the spec leaves them
// unspecified (lorebook is "[]"). Update alongside the spec when the
// lorebook/party layers land.
// lorebookStatement is the current chat lorebook shape (JSON spec blob).
const lorebookStatement = `CREATE TABLE IF NOT EXISTS lorebook (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	name TEXT NOT NULL,
	config TEXT NOT NULL,   -- JSON lorebooks.Spec (all optional fields defaulted in the engine)
	enabled INTEGER NOT NULL DEFAULT 1
)`

// chatStatements also includes lorebookStatement.
var chatStatements = []string{
	`CREATE TABLE IF NOT EXISTS schema_version (
		version INTEGER NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS universe_settings (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		type TEXT NOT NULL DEFAULT 'config',
		key TEXT NOT NULL,
		value TEXT
	)`,
	`CREATE UNIQUE INDEX IF NOT EXISTS universe_settings_type_key ON universe_settings (type, key)`,
	lorebookStatement,
	`CREATE TABLE IF NOT EXISTS chatlog (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		ts INTEGER NOT NULL DEFAULT (unixepoch()),
		role TEXT NOT NULL,              -- API role: user | assistant | system
		member INTEGER,                 -- party attribution: 0=user, >0=member, NULL=internal system
		text TEXT NOT NULL,
		summary TEXT,
		compressed INTEGER NOT NULL DEFAULT 0,
		compressed_text TEXT,
		position REAL NOT NULL DEFAULT 0, -- ordering: midpoint moves + rebalance (id is NOT order)
		origin TEXT NOT NULL DEFAULT ''   -- '' normal, 'party'/'universe' derived
	)`,
	// Per spec: "party: [id, uint persona, TEXTJSON config] where id 0 =
	// original user". id is the PRIMARY KEY (no AUTOINCREMENT): the caller
	// assigns ids; 0 is reserved for the original user.
	`CREATE TABLE IF NOT EXISTS party (
		id INTEGER PRIMARY KEY,
		persona INTEGER NOT NULL,
		config TEXT
	)`,
	// Durable per-member last-response arrays (swipe variants). member 0
	// is the main/user-facing reply; >0 is a party member.
	`CREATE TABLE IF NOT EXISTS swipe (
		member INTEGER PRIMARY KEY,
		variants TEXT NOT NULL,          -- JSON [{text,summary}]
		selected INTEGER NOT NULL DEFAULT 0,
		anchor_turn_id INTEGER NOT NULL DEFAULT 0,
		dirty INTEGER NOT NULL DEFAULT 1,
		updated_at INTEGER NOT NULL DEFAULT 0
	)`,
	// Display-only generated images. position reuses the chatlog
	// ordering scale; images are never chatlog rows.
	`CREATE TABLE IF NOT EXISTS image (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		ts INTEGER NOT NULL DEFAULT 0,
		position REAL NOT NULL DEFAULT 0,
		anchor_turn_id INTEGER,
		member INTEGER NOT NULL DEFAULT 0,
		status TEXT NOT NULL DEFAULT 'queued',
		origin TEXT NOT NULL DEFAULT 'manual',
		prompt TEXT,
		negative TEXT,
		focus TEXT,
		focus_text TEXT,
		path TEXT,
		mime TEXT,
		width INTEGER,
		height INTEGER,
		seed INTEGER,
		provider TEXT,
		model TEXT,
		error TEXT,
		created_at INTEGER NOT NULL DEFAULT 0,
		updated_at INTEGER NOT NULL DEFAULT 0
	)`,
}

// execSchema runs statements one at a time. Statements must not contain
// embedded semicolons inside string literals (none of the above do).
func execSchema(db *sql.DB, statements []string) error {
	for _, stmt := range statements {
		if _, err := db.Exec(stmt); err != nil {
			return fmt.Errorf("storage: exec schema statement %q: %w", firstLine(stmt), err)
		}
	}
	return nil
}

// migrateCore applies versioned App_Core migrations.
func migrateCore(db *sql.DB) error {
	return migrateDatabase(context.Background(), db, appCoreMigrations)
}

// applyChatSchema creates one chat DB and applies versioned migrations.
func applyChatSchema(db *sql.DB) error {
	if err := execSchema(db, chatStatements); err != nil {
		return err
	}
	return migrateDatabase(context.Background(), db, chatMigrations)
}

func firstLine(s string) string {
	for i := 0; i < len(s); i++ {
		if s[i] == '\n' {
			return s[:i]
		}
	}
	return s
}
