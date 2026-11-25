// Package storage owns the two SQLite tiers defined by the spec:
// App_Core.db (global) and Chat_[ID].db (per chat), both in WAL mode.
package storage

import (
	"context"
	"database/sql"
	"fmt"
)

// App Core schema (spec §SQLite schema, APPLICATION section).
var profileStatements = []string{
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
	// Generic api configuration: one provider account (protocol key, base
	// URL, provider JSON). Connection type/model live on `connections`.
	`CREATE TABLE IF NOT EXISTS api (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		name TEXT NOT NULL DEFAULT '', -- human provider/account label
		connection TEXT NOT NULL,      -- base URL
		api TEXT NOT NULL,             -- provider protocol: openai, koboldcpp, openrouter, nanogpt
		config TEXT                    -- JSON: auth secret reference, default headers, ...
	)`,
	// Downstream configuration building on an api row (type + model etc.).
	// The base URL always comes from the parent api row.
	`CREATE TABLE IF NOT EXISTS connections (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		type TEXT NOT NULL,            -- 'chat' | 'image' | 'multimodal' | 'image_textgen'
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
	// Promptbook: user-defined instruction supplements. Entries are
	// private to the owning profile; sharing uses export/import.
	`CREATE TABLE IF NOT EXISTS promptbook (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		name TEXT NOT NULL UNIQUE,
		note TEXT NOT NULL DEFAULT '',
		text TEXT NOT NULL,
		placement TEXT NOT NULL DEFAULT 'instruction',
		scope TEXT NOT NULL DEFAULT '["user","party","universe"]',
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
		tags TEXT,
		config TEXT,
		source TEXT NOT NULL DEFAULT '',
		source_key TEXT NOT NULL DEFAULT '',
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL
	)`,
	`CREATE UNIQUE INDEX IF NOT EXISTS character_source_key
		ON character (source, source_key) WHERE source != ''`,
	// Global/user lorebook libraries (universe lorebooks stay embedded in
	// the universe card; chat lorebooks live in Chat_[ID].db).
	`CREATE TABLE IF NOT EXISTS lorebook_book (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		scope TEXT NOT NULL,            -- user
		name TEXT NOT NULL,
		note TEXT NOT NULL DEFAULT '',
		created_by TEXT NOT NULL DEFAULT '',
		version TEXT NOT NULL DEFAULT '',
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
	`CREATE UNIQUE INDEX IF NOT EXISTS lorebook_scope_book_name
		ON lorebook (scope, book, name)`,
	// Seed provenance for the values materialized into user.config. One row
	// per seed unit (party, image, history, generation, ...). `fields` is a
	// JSON {leaf: seeded_hash} map so a per-field "edited" badge can be
	// computed without a per-leaf row.
	`CREATE TABLE IF NOT EXISTS profile_seed (
		seed_id TEXT PRIMARY KEY,
		kind TEXT NOT NULL DEFAULT 'config',
		source TEXT NOT NULL DEFAULT '',
		source_version TEXT NOT NULL DEFAULT '',
		seeded_hash TEXT NOT NULL DEFAULT '',
		fields TEXT NOT NULL DEFAULT '{}',
		status TEXT NOT NULL DEFAULT 'seeded',
		seeded_at INTEGER NOT NULL DEFAULT 0,
		updated_at INTEGER NOT NULL DEFAULT 0
	)`,
	// Universe cards. `config` is the card JSON without characters (images
	// stay in the config for now). `source`/`source_key` record the shipped
	// template a row was imported from; '' is a user-authored card.
	`CREATE TABLE IF NOT EXISTS universe (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		name TEXT NOT NULL UNIQUE,
		config TEXT NOT NULL,
		source TEXT NOT NULL DEFAULT '',
		source_key TEXT NOT NULL DEFAULT '',
		origin_version TEXT NOT NULL DEFAULT '',
		edited_at INTEGER NOT NULL DEFAULT 0,
		created_at INTEGER NOT NULL DEFAULT 0,
		updated_at INTEGER NOT NULL DEFAULT 0
	)`,
	// Universe-local character cards, keyed by the stable card key.
	`CREATE TABLE IF NOT EXISTS universe_character (
		universe_id INTEGER NOT NULL REFERENCES universe(id) ON DELETE CASCADE,
		key TEXT NOT NULL,
		config TEXT NOT NULL,
		created_at INTEGER NOT NULL DEFAULT 0,
		updated_at INTEGER NOT NULL DEFAULT 0,
		PRIMARY KEY (universe_id, key)
	)`,
	`CREATE INDEX IF NOT EXISTS universe_source ON universe (source, source_key)`,
	// Binary asset index. Files stay under <data>/media/<kind>/<owner>/<batch>/;
	// this table owns names, paths, tags, ordering, and metadata.
	`CREATE TABLE IF NOT EXISTS media (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		kind TEXT NOT NULL,
		owner_id INTEGER NOT NULL,
		name TEXT NOT NULL,
		file TEXT NOT NULL,
		batch INTEGER NOT NULL DEFAULT 0,
		mime TEXT NOT NULL DEFAULT '',
		bytes INTEGER NOT NULL DEFAULT 0,
		sha256 TEXT NOT NULL DEFAULT '',
		width INTEGER NOT NULL DEFAULT 0,
		height INTEGER NOT NULL DEFAULT 0,
		tags TEXT NOT NULL DEFAULT '[]',
		note TEXT NOT NULL DEFAULT '',
		position INTEGER NOT NULL DEFAULT 0,
		created_at INTEGER NOT NULL DEFAULT 0,
		UNIQUE(kind, owner_id, name),
		UNIQUE(file)
	)`,
	`CREATE INDEX IF NOT EXISTS media_owner ON media (kind, owner_id, position, id)`,
}

// systemStatements is the global auth/system database (App_Core.db).
var systemStatements = []string{
	`CREATE TABLE IF NOT EXISTS schema_version (
		version INTEGER NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS users (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		username TEXT NOT NULL UNIQUE COLLATE NOCASE,
		password_hash TEXT NOT NULL DEFAULT '',
		role TEXT NOT NULL DEFAULT 'user',
		created_at INTEGER NOT NULL DEFAULT (unixepoch()),
		updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
		last_login_at INTEGER NOT NULL DEFAULT 0
	)`,
	`CREATE TABLE IF NOT EXISTS auth_session (
		id TEXT PRIMARY KEY,
		user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		created_at INTEGER NOT NULL,
		last_seen_at INTEGER NOT NULL,
		refresh_expires_at INTEGER NOT NULL,
		generation INTEGER NOT NULL DEFAULT 0,
		device_hash TEXT NOT NULL DEFAULT '',
		ua_hash TEXT NOT NULL DEFAULT '',
		ip_prefix TEXT NOT NULL DEFAULT '',
		risk TEXT NOT NULL DEFAULT ''
	)`,
	`CREATE INDEX IF NOT EXISTS auth_session_user ON auth_session(user_id)`,
	`CREATE TABLE IF NOT EXISTS auth_token (
		token_hash TEXT PRIMARY KEY,
		session_id TEXT NOT NULL REFERENCES auth_session(id) ON DELETE CASCADE,
		kind TEXT NOT NULL,
		generation INTEGER NOT NULL DEFAULT 0,
		created_at INTEGER NOT NULL,
		expires_at INTEGER NOT NULL,
		used_at INTEGER NOT NULL DEFAULT 0
	)`,
	`CREATE INDEX IF NOT EXISTS auth_token_session ON auth_token(session_id)`,
	`CREATE INDEX IF NOT EXISTS auth_token_expires ON auth_token(expires_at)`,
	`CREATE TABLE IF NOT EXISTS invitations (
		token_hash TEXT PRIMARY KEY,
		user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
		created_at INTEGER NOT NULL,
		expires_at INTEGER NOT NULL
	)`,
	`CREATE INDEX IF NOT EXISTS invitations_expires ON invitations(expires_at)`,
	`CREATE TABLE IF NOT EXISTS system_config (
		key TEXT PRIMARY KEY,
		value TEXT NOT NULL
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
	`CREATE UNIQUE INDEX IF NOT EXISTS lorebook_name ON lorebook(name)`,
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
		origin TEXT NOT NULL DEFAULT '',  -- '' normal, 'greeting'/'party'/'universe' derived
		meta TEXT NOT NULL DEFAULT '{}'   -- JSON ownership/target metadata
	)`,
	`CREATE INDEX IF NOT EXISTS idx_chatlog_position ON chatlog(position)`,
	// Per spec: "party: [id, uint persona, TEXTJSON config] where id 0 =
	// original user". id is the PRIMARY KEY (no AUTOINCREMENT): the caller
	// assigns ids; 0 is reserved for the original user.
	`CREATE TABLE IF NOT EXISTS party (
		id INTEGER PRIMARY KEY,
		persona INTEGER NOT NULL,
		config TEXT
	)`,
	// Transient current-turn generation groups and their message drafts.
	`CREATE TABLE IF NOT EXISTS turn_group (
		group_id TEXT PRIMARY KEY,
		anchor_turn_id INTEGER NOT NULL DEFAULT 0,
		state TEXT NOT NULL DEFAULT 'transient',
		auto_commit_at INTEGER NOT NULL DEFAULT 0,
		created_at INTEGER NOT NULL DEFAULT 0,
		updated_at INTEGER NOT NULL DEFAULT 0
	)`,
	`CREATE TABLE IF NOT EXISTS turn_draft (
		draft_key TEXT PRIMARY KEY,
		group_id TEXT NOT NULL,
		slot TEXT NOT NULL,
		target_turn_id INTEGER NOT NULL DEFAULT 0,
		position REAL NOT NULL DEFAULT 0,
		anchor_turn_id INTEGER NOT NULL DEFAULT 0,
		variants TEXT NOT NULL DEFAULT '[]',
		selected INTEGER NOT NULL DEFAULT 0,
		dirty INTEGER NOT NULL DEFAULT 1,
		stale INTEGER NOT NULL DEFAULT 0,
		can_regenerate INTEGER NOT NULL DEFAULT 1,
		auto_commit_at INTEGER NOT NULL DEFAULT 0,
		meta TEXT NOT NULL DEFAULT '{}',
		updated_at INTEGER NOT NULL DEFAULT 0
	)`,
	`CREATE INDEX IF NOT EXISTS idx_turn_draft_group ON turn_draft(group_id, position)`,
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
		steps INTEGER NOT NULL DEFAULT 0,
		cfg REAL NOT NULL DEFAULT 0,
		variant_of INTEGER NOT NULL DEFAULT 0,
		draft_key TEXT NOT NULL DEFAULT '',
		prompt_override INTEGER NOT NULL DEFAULT 0,
		provider TEXT,
		model TEXT,
		error TEXT,
		created_at INTEGER NOT NULL DEFAULT 0,
		updated_at INTEGER NOT NULL DEFAULT 0
	)`,
	`CREATE INDEX IF NOT EXISTS idx_image_position ON image(position)`,
	`CREATE INDEX IF NOT EXISTS idx_image_anchor ON image(anchor_turn_id)`,
	`CREATE INDEX IF NOT EXISTS idx_image_draft ON image(draft_key)`,
	// Chat-scoped starred lorebook entries: a reference to an entry in the
	// chat, universe, or an attached user book. The entry itself stays in its
	// owning lorebook; deleting/renaming it leaves a dangling reference that
	// the resolver skips.
	`CREATE TABLE IF NOT EXISTS chat_favorite (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		scope TEXT NOT NULL,
		book TEXT NOT NULL DEFAULT '',
		name TEXT NOT NULL,
		position INTEGER NOT NULL DEFAULT 0,
		created_at INTEGER NOT NULL DEFAULT 0,
		UNIQUE(scope, book, name)
	)`,
	`CREATE INDEX IF NOT EXISTS idx_chat_favorite_position ON chat_favorite(position, id)`,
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

// migrateProfile applies versioned per-user profile migrations.
func migrateProfile(db *sql.DB) error {
	return migrateDatabase(context.Background(), db, profileMigrations)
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
