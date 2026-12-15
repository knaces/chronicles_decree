// Versioned schema migrations. Each database tier starts at a clean v1
// baseline; future changes append a new version.
package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

type migration struct {
	version int
	name    string
	apply   func(context.Context, writeTx) error
}

var profileMigrations = []migration{
	{version: 1, name: "baseline", apply: baselineMigration},
	{version: 2, name: "character lorebook fields", apply: profileCharacterLorebookMigration},
	{version: 3, name: "character sharing metadata", apply: profileCharacterMetadataMigration},
	{version: 4, name: "character image gallery", apply: profileCharacterImagesMigration},
	{version: 5, name: "quick replies", apply: profileQuickRepliesMigration},
	{version: 6, name: "universe overrides", apply: profileUniverseOverrideMigration},
	{version: 7, name: "character personality and example", apply: profileCharacterPersonalityMigration},
	{version: 8, name: "drop api type", apply: profileDropAPITypeMigration},
	{version: 9, name: "promptbook identity metadata", apply: profilePromptbookIdentityMigration},
	{version: 10, name: "api name column", apply: profileAPINameMigration},
	{version: 11, name: "lorebook book identity metadata", apply: profileLorebookBookIdentityMigration},
	{version: 12, name: "profile prompt defaults", apply: profilePromptDefaultsMigration},
	{version: 13, name: "universe cards", apply: profileUniverseMigration},
	{version: 14, name: "asset media index", apply: profileMediaMigration},
	{version: 15, name: "universe character cascade", apply: profileUniverseCharacterCascadeMigration},
	{version: 16, name: "connection provider selector", apply: profileConnectionProviderMigration},
	{version: 17, name: "universe override second timestamps", apply: profileUniverseOverrideTimestampMigration},
	{version: 18, name: "promptbook placement and scope", apply: profilePromptbookPlacementScopeMigration},
	{version: 19, name: "profile seed provenance", apply: profileSeedMigration},
	{version: 20, name: "prompt text into user config", apply: profilePromptSnapshotMigration},
	{version: 21, name: "per-ui state rows", apply: profileUIStateMigration},
	{version: 22, name: "editor updated_at tokens", apply: profileEditorUpdatedAtMigration},
	// v23 is reserved for the P6 cutover relabel: append it after v22, never renumber.
}

// profileEditorUpdatedAtMigration adds the sub-second write token behind the
// editor's conditional saves. A table without its own updated_at takes
// `updated_at`; a table whose integer updated_at must keep its type and JSON
// shape takes `updated_at_token`. Legacy rows stay NULL (a null token), so the
// first save writes unconditionally. Tables missing from an older fixture are
// skipped and the column guard keeps a re-run a no-op.
func profileEditorUpdatedAtMigration(ctx context.Context, tx writeTx) error {
	columns := []struct {
		table  string
		column string
	}{
		{"user", "updated_at"},
		{"api", "updated_at"},
		{"connections", "updated_at"},
		{"quick_reply", "updated_at_token"},
		{"lorebook_book", "updated_at_token"},
		{"lorebook", "updated_at_token"},
	}
	for _, target := range columns {
		var table int
		if err := tx.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?`,
			target.table).Scan(&table); err != nil {
			return err
		}
		if table == 0 {
			continue
		}
		var exists int
		if err := tx.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM pragma_table_info(?) WHERE name = ?`,
			target.table, target.column).Scan(&exists); err != nil {
			return err
		}
		if exists > 0 {
			continue
		}
		if _, err := tx.ExecContext(ctx,
			`ALTER TABLE `+target.table+` ADD COLUMN `+target.column+` TEXT`); err != nil {
			return err
		}
	}
	return nil
}

// profileUIStateMigration creates the per-UI state table and its scope
// indexes. The JSON1 probe fails the migration (and therefore the open) when
// the driver build cannot evaluate JSON documents: every value is stored as
// JSON and patches run in SQL.
func profileUIStateMigration(ctx context.Context, tx writeTx) error {
	statements := []string{
		`CREATE TABLE IF NOT EXISTS ui_state (
			ui_id          TEXT    NOT NULL,
			namespace      TEXT    NOT NULL,
			key            TEXT    NOT NULL,
			scope          TEXT    NOT NULL,
			revision       INTEGER NOT NULL,
			schema_version INTEGER NOT NULL,
			updated_at     INTEGER NOT NULL,
			bytes          INTEGER NOT NULL,
			value          TEXT    NOT NULL CHECK (json_valid(value)),
			PRIMARY KEY (ui_id, namespace, key, scope)
		) WITHOUT ROWID`,
		`CREATE INDEX IF NOT EXISTS idx_ui_state_scope    ON ui_state (scope)`,
		`CREATE INDEX IF NOT EXISTS idx_ui_state_ui_scope ON ui_state (ui_id, scope)`,
	}
	for _, statement := range statements {
		if _, err := tx.ExecContext(ctx, statement); err != nil {
			return err
		}
	}
	var valid int
	if err := tx.QueryRowContext(ctx, `SELECT json_valid('{}')`).Scan(&valid); err != nil {
		return fmt.Errorf("storage: ui_state requires SQLite JSON1: %w", err)
	}
	if valid != 1 {
		return fmt.Errorf("storage: ui_state requires SQLite JSON1 (json_valid('{}') = %d)", valid)
	}
	return nil
}

// profileUniverseOverrideTimestampMigration converts legacy millisecond
// timestamps in universe_override to Unix seconds. 1e11 seconds is year 5138,
// so any larger value is a millisecond stamp.
func profileUniverseOverrideTimestampMigration(ctx context.Context, tx writeTx) error {
	_, err := tx.ExecContext(ctx,
		`UPDATE universe_override
		    SET created_at = created_at / 1000, updated_at = updated_at / 1000
		  WHERE created_at > 100000000000 OR updated_at > 100000000000`)
	return err
}

var chatMigrations = []migration{
	{version: 1, name: "baseline", apply: baselineMigration},
	{version: 2, name: "turn metadata", apply: chatTurnMetaMigration},
	{version: 3, name: "turn drafts", apply: chatTurnDraftsMigration},
	{version: 4, name: "chat state notes", apply: chatStateMigration},
	{version: 5, name: "pending drafts", apply: chatPendingDraftMigration},
	{version: 6, name: "image variants", apply: chatImageVariantsMigration},
	{version: 7, name: "history search index", apply: chatSearchIndexMigration},
	{version: 8, name: "chat favorites", apply: chatFavoritesMigration},
	{version: 9, name: "image draft and prompt override", apply: chatImageDraftMigration},
	{version: 10, name: "turn parents", apply: chatTurnParentsMigration},
	{version: 11, name: "retire turn drafts", apply: chatRetireDraftsMigration},
}

// chatRetireDraftsMigration removes the transient draft tables and the image
// draft link. Completed replies and greeting rows are the only turn state.
func chatRetireDraftsMigration(ctx context.Context, tx writeTx) error {
	for _, statement := range []string{
		`DROP INDEX IF EXISTS idx_turn_draft_group`,
		`DROP TABLE IF EXISTS turn_draft`,
		`DROP TABLE IF EXISTS turn_group`,
		`DROP INDEX IF EXISTS idx_image_draft`,
	} {
		if _, err := tx.ExecContext(ctx, statement); err != nil {
			return err
		}
	}
	var exists int
	if err := tx.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM pragma_table_info('image') WHERE name = 'draft_key'`).Scan(&exists); err != nil {
		return err
	}
	if exists == 0 {
		return nil
	}
	_, err := tx.ExecContext(ctx, `ALTER TABLE image DROP COLUMN draft_key`)
	return err
}

// chatFavoritesMigration removes the retired chat-state note table and adds
// the per-chat starred lorebook reference table. The old table is unreleased
// dev data.
func chatFavoritesMigration(ctx context.Context, tx writeTx) error {
	if _, err := tx.ExecContext(ctx, `DROP TABLE IF EXISTS chat_state`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx,
		`CREATE TABLE IF NOT EXISTS chat_favorite (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			scope TEXT NOT NULL,
			book TEXT NOT NULL DEFAULT '',
			name TEXT NOT NULL,
			position INTEGER NOT NULL DEFAULT 0,
			created_at INTEGER NOT NULL DEFAULT 0,
			UNIQUE(scope, book, name)
		)`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx,
		`CREATE INDEX IF NOT EXISTS idx_chat_favorite_position ON chat_favorite(position, id)`); err != nil {
		return err
	}
	return nil
}

var systemMigrations = []migration{
	{version: 1, name: "baseline", apply: baselineMigration},
	{version: 2, name: "session attestation", apply: systemSessionAttestationMigration},
	{version: 3, name: "rotating auth sessions", apply: systemAuthSessionMigration},
}

// CurrentSchemaVersions reports the newest schema version this binary
// understands for each database tier. Restore uses it to refuse a snapshot
// written by a newer build before it replaces live data.
func CurrentSchemaVersions() (system, profile, chat int) {
	return latestMigration(systemMigrations), latestMigration(profileMigrations), latestMigration(chatMigrations)
}

func latestMigration(list []migration) int {
	if len(list) == 0 {
		return 0
	}
	return list[len(list)-1].version
}

func baselineMigration(context.Context, writeTx) error { return nil }

// systemSessionAttestationMigration adds the device/fingerprint binding to
// login sessions: a hashed device token plus UA/IP risk signals.
func systemSessionAttestationMigration(ctx context.Context, tx writeTx) error {
	// Fresh databases create the rotating auth tables directly (v3) and have
	// no legacy sessions table; nothing to do for them.
	var table int
	if err := tx.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='sessions'`).Scan(&table); err != nil {
		return err
	}
	if table == 0 {
		return nil
	}
	columns := []struct {
		name string
		ddl  string
	}{
		{"device_hash", `ALTER TABLE sessions ADD COLUMN device_hash TEXT NOT NULL DEFAULT ''`},
		{"ua_hash", `ALTER TABLE sessions ADD COLUMN ua_hash TEXT NOT NULL DEFAULT ''`},
		{"ip_prefix", `ALTER TABLE sessions ADD COLUMN ip_prefix TEXT NOT NULL DEFAULT ''`},
		{"risk", `ALTER TABLE sessions ADD COLUMN risk TEXT NOT NULL DEFAULT ''`},
	}
	for _, column := range columns {
		var exists int
		if err := tx.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM pragma_table_info('sessions') WHERE name = ?`, column.name).Scan(&exists); err != nil {
			return err
		}
		if exists > 0 {
			continue
		}
		if _, err := tx.ExecContext(ctx, column.ddl); err != nil {
			return err
		}
	}
	return nil
}

// systemAuthSessionMigration replaces the single-token sessions table with
// login families (auth_session) and hashed access/refresh tokens (auth_token).
// Existing sessions keep working as short-lived access tokens; their families
// start at generation 0 with no refresh token.
func systemAuthSessionMigration(ctx context.Context, tx writeTx) error {
	if _, err := tx.ExecContext(ctx,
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
		)`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx,
		`CREATE INDEX IF NOT EXISTS auth_session_user ON auth_session(user_id)`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx,
		`CREATE TABLE IF NOT EXISTS auth_token (
			token_hash TEXT PRIMARY KEY,
			session_id TEXT NOT NULL REFERENCES auth_session(id) ON DELETE CASCADE,
			kind TEXT NOT NULL,
			generation INTEGER NOT NULL DEFAULT 0,
			created_at INTEGER NOT NULL,
			expires_at INTEGER NOT NULL,
			used_at INTEGER NOT NULL DEFAULT 0
		)`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx,
		`CREATE INDEX IF NOT EXISTS auth_token_session ON auth_token(session_id)`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx,
		`CREATE INDEX IF NOT EXISTS auth_token_expires ON auth_token(expires_at)`); err != nil {
		return err
	}
	var table int
	if err := tx.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='sessions'`).Scan(&table); err != nil {
		return err
	}
	if table == 0 {
		return nil
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT OR IGNORE INTO auth_session
		 (id, user_id, created_at, last_seen_at, refresh_expires_at, generation, device_hash, ua_hash, ip_prefix, risk)
		 SELECT token_hash, user_id, created_at, last_seen_at, expires_at, 0, device_hash, ua_hash, ip_prefix, risk
		 FROM sessions`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT OR IGNORE INTO auth_token
		 (token_hash, session_id, kind, generation, created_at, expires_at, used_at)
		 SELECT token_hash, token_hash, 'access', 0, created_at, expires_at, 0
		 FROM sessions`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DROP INDEX IF EXISTS sessions_user`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DROP TABLE sessions`); err != nil {
		return err
	}
	return nil
}

// lorebook sheets: persona flag plus the required notes/trigger columns and
// the optional entries map.
func profileCharacterLorebookMigration(ctx context.Context, tx writeTx) error {
	columns := []struct {
		name string
		stmt string
	}{
		{"persona", `ALTER TABLE character ADD COLUMN persona INTEGER NOT NULL DEFAULT 0`},
		{"notes", `ALTER TABLE character ADD COLUMN notes TEXT`},
		{"description_trigger", `ALTER TABLE character ADD COLUMN description_trigger TEXT`},
		{"notes_trigger", `ALTER TABLE character ADD COLUMN notes_trigger TEXT`},
		{"entries", `ALTER TABLE character ADD COLUMN entries TEXT`},
	}
	for _, column := range columns {
		var exists int
		if err := tx.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM pragma_table_info('character') WHERE name = ?`, column.name).Scan(&exists); err != nil {
			return err
		}
		if exists > 0 {
			continue
		}
		if _, err := tx.ExecContext(ctx, column.stmt); err != nil {
			return err
		}
	}
	return nil
}

// profileCharacterMetadataMigration adds the flat sharing metadata that
// matches the universe card style (created_by + free-form version).
func profileCharacterMetadataMigration(ctx context.Context, tx writeTx) error {
	columns := []struct {
		name string
		stmt string
	}{
		{"created_by", `ALTER TABLE character ADD COLUMN created_by TEXT NOT NULL DEFAULT ''`},
		{"version", `ALTER TABLE character ADD COLUMN version TEXT NOT NULL DEFAULT ''`},
	}
	for _, column := range columns {
		var exists int
		if err := tx.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM pragma_table_info('character') WHERE name = ?`, column.name).Scan(&exists); err != nil {
			return err
		}
		if exists > 0 {
			continue
		}
		if _, err := tx.ExecContext(ctx, column.stmt); err != nil {
			return err
		}
	}
	return nil
}

// profileCharacterImagesMigration adds the tagged image gallery column
// (JSON []imageasset.Asset).
func profileCharacterImagesMigration(ctx context.Context, tx writeTx) error {
	var exists int
	if err := tx.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM pragma_table_info('character') WHERE name = 'images'`).Scan(&exists); err != nil {
		return err
	}
	if exists > 0 {
		return nil
	}
	_, err := tx.ExecContext(ctx, `ALTER TABLE character ADD COLUMN images TEXT`)
	return err
}

// profileQuickRepliesMigration creates the profile-scoped quick reply
// table (named composer snippets with optional slash shortcuts).
func profileQuickRepliesMigration(ctx context.Context, tx writeTx) error {
	statements := []string{
		`CREATE TABLE IF NOT EXISTS quick_reply (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			name TEXT NOT NULL UNIQUE,
			text TEXT NOT NULL,
			shortcut TEXT NOT NULL DEFAULT '',
			category TEXT NOT NULL DEFAULT '',
			position REAL NOT NULL DEFAULT 0,
			created_at INTEGER NOT NULL,
			updated_at INTEGER NOT NULL
		)`,
		`CREATE UNIQUE INDEX IF NOT EXISTS quick_reply_shortcut
			ON quick_reply (lower(shortcut)) WHERE shortcut != ''`,
	}
	for _, stmt := range statements {
		if _, err := tx.ExecContext(ctx, stmt); err != nil {
			return err
		}
	}
	return nil
}

// profileCharacterPersonalityMigration adds the plain party-generation
// personality/example text fields (not lorebook entries).
func profileCharacterPersonalityMigration(ctx context.Context, tx writeTx) error {
	columns := []struct {
		name string
		stmt string
	}{
		{"personality", `ALTER TABLE character ADD COLUMN personality TEXT NOT NULL DEFAULT ''`},
		{"example", `ALTER TABLE character ADD COLUMN example TEXT NOT NULL DEFAULT ''`},
	}
	for _, column := range columns {
		var exists int
		if err := tx.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM pragma_table_info('character') WHERE name = ?`,
			column.name).Scan(&exists); err != nil {
			return err
		}
		if exists > 0 {
			continue
		}
		if _, err := tx.ExecContext(ctx, column.stmt); err != nil {
			return err
		}
	}
	return nil
}

// profileDropAPITypeMigration removes the old api.type column. Type is now a
// connection setting only; a provider account can back chat and image
// connections at the same time. Fresh databases never create the column, so
// the existence check keeps the migration idempotent.
func profileDropAPITypeMigration(ctx context.Context, tx writeTx) error {
	var exists int
	if err := tx.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM pragma_table_info('api') WHERE name = 'type'`).Scan(&exists); err != nil {
		return err
	}
	if exists == 0 {
		return nil
	}
	_, err := tx.ExecContext(ctx, `ALTER TABLE api DROP COLUMN type`)
	return err
}

// profilePromptbookIdentityMigration adds the creator/version metadata used
// by promptbook sharing (D5). Names are canonicalized by the promptbook
// manager at space open, not here, because chat refs live in per-chat DBs.
func profilePromptbookIdentityMigration(ctx context.Context, tx writeTx) error {
	columns := []struct {
		name string
		ddl  string
	}{
		{"created_by", `ALTER TABLE promptbook ADD COLUMN created_by TEXT NOT NULL DEFAULT ''`},
		{"version", `ALTER TABLE promptbook ADD COLUMN version TEXT NOT NULL DEFAULT ''`},
	}
	for _, column := range columns {
		var exists int
		if err := tx.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM pragma_table_info('promptbook') WHERE name = ?`, column.name).Scan(&exists); err != nil {
			return err
		}
		if exists > 0 {
			continue
		}
		if _, err := tx.ExecContext(ctx, column.ddl); err != nil {
			return err
		}
	}
	return nil
}

// profilePromptbookPlacementScopeMigration adds the promptbook placement and
// per-surface scope. Existing entries stay static instructions with every
// surface selected; the shipped post/user presets only apply to new profiles.
func profilePromptbookPlacementScopeMigration(ctx context.Context, tx writeTx) error {
	columns := []struct {
		name string
		ddl  string
	}{
		{"placement", `ALTER TABLE promptbook ADD COLUMN placement TEXT NOT NULL DEFAULT 'instruction'`},
		{"scope", `ALTER TABLE promptbook ADD COLUMN scope TEXT NOT NULL DEFAULT '["user","party","universe"]'`},
	}
	for _, column := range columns {
		var exists int
		if err := tx.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM pragma_table_info('promptbook') WHERE name = ?`, column.name).Scan(&exists); err != nil {
			return err
		}
		if exists > 0 {
			continue
		}
		if _, err := tx.ExecContext(ctx, column.ddl); err != nil {
			return err
		}
	}
	return nil
}

// profilePromptDefaultsMigration adds the profile-owned prompt snapshot table.
func profilePromptDefaultsMigration(ctx context.Context, tx writeTx) error {
	_, err := tx.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS profile_defaults (
		id INTEGER PRIMARY KEY,
		config TEXT NOT NULL,
		origin_version TEXT NOT NULL DEFAULT '',
		imported_at INTEGER NOT NULL DEFAULT 0,
		updated_at INTEGER NOT NULL DEFAULT 0
	)`)
	return err
}

// profileSeedMigration adds the seed provenance table for values materialized
// into user.config. Existing profiles get no rows: the seed service treats a
// missing row as "not seeded yet" and applies the catalog in keep-existing
// mode, so an upgrade never overwrites a value the user has edited.
func profileSeedMigration(ctx context.Context, tx writeTx) error {
	_, err := tx.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS profile_seed (
		seed_id TEXT PRIMARY KEY,
		kind TEXT NOT NULL DEFAULT 'config',
		source TEXT NOT NULL DEFAULT '',
		source_version TEXT NOT NULL DEFAULT '',
		seeded_hash TEXT NOT NULL DEFAULT '',
		fields TEXT NOT NULL DEFAULT '{}',
		status TEXT NOT NULL DEFAULT 'seeded',
		seeded_at INTEGER NOT NULL DEFAULT 0,
		updated_at INTEGER NOT NULL DEFAULT 0
	)`)
	return err
}

// profilePromptSnapshotMigration ends the two-store prompt snapshot. The legacy
// `profile_defaults` JSON is moved into user.config under the one-time
// `legacy_prompt_snapshot` key, which seed.Service converts into the prompt
// domains on the next profile open and then deletes. The table is dropped so
// there is no second runtime owner.
func profilePromptSnapshotMigration(ctx context.Context, tx writeTx) error {
	var exists int
	if err := tx.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='profile_defaults'`).Scan(&exists); err != nil {
		return err
	}
	if exists > 0 {
		var snapshot sql.NullString
		err := tx.QueryRowContext(ctx,
			`SELECT config FROM profile_defaults WHERE id = 1`).Scan(&snapshot)
		switch {
		case errors.Is(err, sql.ErrNoRows):
			// Empty table: nothing to move.
		case err != nil:
			return err
		case strings.TrimSpace(snapshot.String) != "":
			config := map[string]any{}
			var raw sql.NullString
			if err := tx.QueryRowContext(ctx, `SELECT config FROM user WHERE id = 1`).Scan(&raw); err != nil &&
				!errors.Is(err, sql.ErrNoRows) {
				return err
			}
			if raw.Valid && strings.TrimSpace(raw.String) != "" {
				if err := json.Unmarshal([]byte(raw.String), &config); err != nil {
					// A corrupt config is replaced, not merged into.
					config = map[string]any{}
				}
			}
			if _, taken := config["legacy_prompt_snapshot"]; !taken {
				var legacy map[string]any
				if err := json.Unmarshal([]byte(snapshot.String), &legacy); err == nil {
					config["legacy_prompt_snapshot"] = legacy
					encoded, err := json.Marshal(config)
					if err != nil {
						return err
					}
					if _, err := tx.ExecContext(ctx,
						`UPDATE user SET config = ? WHERE id = 1`, string(encoded)); err != nil {
						return err
					}
				}
			}
		}
	}
	if _, err := tx.ExecContext(ctx, `DROP TABLE IF EXISTS profile_defaults`); err != nil {
		return err
	}
	return nil
}

// profileUniverseMigration adds the DB-authoritative universe cards and their
// local character cards. Images stay in the card config and on disk.
func profileUniverseMigration(ctx context.Context, tx writeTx) error {
	stmts := []string{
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
		`CREATE TABLE IF NOT EXISTS universe_character (
			universe_id INTEGER NOT NULL,
			key TEXT NOT NULL,
			config TEXT NOT NULL,
			created_at INTEGER NOT NULL DEFAULT 0,
			updated_at INTEGER NOT NULL DEFAULT 0,
			PRIMARY KEY (universe_id, key)
		)`,
		`CREATE INDEX IF NOT EXISTS universe_source ON universe (source, source_key)`,
	}
	for _, stmt := range stmts {
		if _, err := tx.ExecContext(ctx, stmt); err != nil {
			return err
		}
	}
	return nil
}

// profileMediaMigration adds the asset index for entity galleries. Files stay
// on disk under <data>/media/<kind>/<owner>/<batch>/.
func profileMediaMigration(ctx context.Context, tx writeTx) error {
	stmts := []string{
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
	for _, stmt := range stmts {
		if _, err := tx.ExecContext(ctx, stmt); err != nil {
			return err
		}
	}
	return nil
}

// profileUniverseCharacterCascadeMigration rebuilds universe_character with a
// foreign key so deleting a universe cascades to its cast.
func profileUniverseCharacterCascadeMigration(ctx context.Context, tx writeTx) error {
	stmts := []string{
		`CREATE TABLE universe_character_new (
			universe_id INTEGER NOT NULL REFERENCES universe(id) ON DELETE CASCADE,
			key TEXT NOT NULL,
			config TEXT NOT NULL,
			created_at INTEGER NOT NULL DEFAULT 0,
			updated_at INTEGER NOT NULL DEFAULT 0,
			PRIMARY KEY (universe_id, key)
		)`,
		`INSERT INTO universe_character_new (universe_id, key, config, created_at, updated_at)
		 SELECT universe_id, key, config, created_at, updated_at FROM universe_character`,
		`DROP TABLE universe_character`,
		`ALTER TABLE universe_character_new RENAME TO universe_character`,
	}
	for _, stmt := range stmts {
		if _, err := tx.ExecContext(ctx, stmt); err != nil {
			return err
		}
	}
	return nil
}

// profileConnectionProviderMigration clears the legacy auto-filled provider
// label (the parent API name). Connection.Provider is now the optional
// aggregate-router provider selector; blank means auto routing.
func profileConnectionProviderMigration(ctx context.Context, tx writeTx) error {
	var tables int
	if err := tx.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM sqlite_master
		 WHERE type = 'table' AND name IN ('api', 'connections')`).Scan(&tables); err != nil {
		return err
	}
	if tables < 2 {
		return nil // legacy fixture without the api/connection tables
	}
	_, err := tx.ExecContext(ctx,
		`UPDATE connections SET provider = ''
		 WHERE provider <> '' AND provider = (SELECT name FROM api WHERE api.id = connections.api_id)`)
	return err
}

// profileLorebookBookIdentityMigration adds sharing metadata to user lorebook
// books (same shape as promptbook and character/universe cards).
func profileLorebookBookIdentityMigration(ctx context.Context, tx writeTx) error {
	columns := []struct {
		name string
		ddl  string
	}{
		{"created_by", `ALTER TABLE lorebook_book ADD COLUMN created_by TEXT NOT NULL DEFAULT ''`},
		{"version", `ALTER TABLE lorebook_book ADD COLUMN version TEXT NOT NULL DEFAULT ''`},
	}
	for _, column := range columns {
		var exists int
		if err := tx.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM pragma_table_info('lorebook_book') WHERE name = ?`, column.name).Scan(&exists); err != nil {
			return err
		}
		if exists > 0 {
			continue
		}
		if _, err := tx.ExecContext(ctx, column.ddl); err != nil {
			return err
		}
	}
	return nil
}

// profileAPINameMigration moves the provider label out of the config blob
// into a dedicated api.name column (the baseline table had no name column).
func profileAPINameMigration(ctx context.Context, tx writeTx) error {
	var exists int
	if err := tx.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM pragma_table_info('api') WHERE name = 'name'`).Scan(&exists); err != nil {
		return err
	}
	if exists == 0 {
		if _, err := tx.ExecContext(ctx,
			`ALTER TABLE api ADD COLUMN name TEXT NOT NULL DEFAULT ''`); err != nil {
			return err
		}
	}
	type row struct {
		id     int64
		config sql.NullString
	}
	rows, err := tx.QueryContext(ctx, `SELECT id, config FROM api`)
	if err != nil {
		return err
	}
	var items []row
	for rows.Next() {
		var item row
		if err := rows.Scan(&item.id, &item.config); err != nil {
			_ = rows.Close()
			return err
		}
		items = append(items, item)
	}
	if err := rows.Close(); err != nil {
		return err
	}
	for _, item := range items {
		if strings.TrimSpace(item.config.String) == "" {
			continue
		}
		var cfg map[string]any
		if err := json.Unmarshal([]byte(item.config.String), &cfg); err != nil {
			continue
		}
		name, _ := cfg["name"].(string)
		delete(cfg, "name")
		raw, err := json.Marshal(cfg)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx,
			`UPDATE api SET name = ?, config = ? WHERE id = ?`,
			strings.TrimSpace(name), string(raw), item.id); err != nil {
			return err
		}
	}
	return nil
}

// profileUniverseOverrideMigration creates the per-profile, per-universe
// override table. Connection data never goes into a shareable universe card.
func profileUniverseOverrideMigration(ctx context.Context, tx writeTx) error {
	_, err := tx.ExecContext(ctx,
		`CREATE TABLE IF NOT EXISTS universe_override (
			universe TEXT PRIMARY KEY,
			config TEXT NOT NULL DEFAULT '{}',
			created_at INTEGER NOT NULL,
			updated_at INTEGER NOT NULL
		)`)
	return err
}

// chatStateMigration creates the state-note table and imports the old
// universe_settings[state.entries] JSON blob into rows (then drops the
// key). Malformed blobs are discarded, matching the old parser.
func chatStateMigration(ctx context.Context, tx writeTx) error {
	if _, err := tx.ExecContext(ctx,
		`CREATE TABLE IF NOT EXISTS chat_state (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			name TEXT NOT NULL,
			note TEXT NOT NULL DEFAULT '',
			text TEXT NOT NULL DEFAULT '',
			section TEXT NOT NULL DEFAULT 'volatile',
			ord INTEGER NOT NULL DEFAULT 0,
			enabled INTEGER NOT NULL DEFAULT 1,
			writable INTEGER NOT NULL DEFAULT 0
		)`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx,
		`CREATE UNIQUE INDEX IF NOT EXISTS chat_state_name ON chat_state(name)`); err != nil {
		return err
	}

	var raw string
	err := tx.QueryRowContext(ctx,
		`SELECT value FROM universe_settings WHERE type='config' AND key='state.entries'`,
	).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx,
		`DELETE FROM universe_settings WHERE type='config' AND key='state.entries'`); err != nil {
		return err
	}
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var entries []struct {
		Name     string `json:"name"`
		Note     string `json:"note"`
		Text     string `json:"text"`
		Section  string `json:"section"`
		Order    int    `json:"order"`
		Enabled  *bool  `json:"enabled"`
		Writable bool   `json:"writable"`
	}
	if err := json.Unmarshal([]byte(raw), &entries); err != nil {
		return nil // old ParseState ignored garbage too
	}
	stmt, err := tx.PrepareContext(ctx,
		`INSERT INTO chat_state (name, note, text, section, ord, enabled, writable)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`)
	if err != nil {
		return err
	}
	defer func() { _ = stmt.Close() }()
	seen := map[string]bool{}
	for _, entry := range entries {
		name := strings.TrimSpace(entry.Name)
		if name == "" || seen[name] {
			continue
		}
		seen[name] = true
		section := entry.Section
		if section != "static" && section != "transient" {
			section = "volatile"
		}
		enabled := 1
		if entry.Enabled != nil && !*entry.Enabled {
			enabled = 0
		}
		if _, err := stmt.ExecContext(ctx, name, strings.TrimSpace(entry.Note), entry.Text,
			section, entry.Order, enabled, entry.Writable); err != nil {
			return err
		}
	}
	return nil
}

// chatPendingDraftMigration adds the pending flag used by reserved party/
// universe placeholders.
// chatImageVariantsMigration adds the per-image generation overrides and the
// variant grouping key (0 = original, otherwise the original image id).
func chatImageVariantsMigration(ctx context.Context, tx writeTx) error {
	columns := []struct {
		name string
		ddl  string
	}{
		{"variant_of", `ALTER TABLE image ADD COLUMN variant_of INTEGER NOT NULL DEFAULT 0`},
		{"steps", `ALTER TABLE image ADD COLUMN steps INTEGER NOT NULL DEFAULT 0`},
		{"cfg", `ALTER TABLE image ADD COLUMN cfg REAL NOT NULL DEFAULT 0`},
	}
	for _, column := range columns {
		var exists int
		if err := tx.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM pragma_table_info('image') WHERE name = ?`, column.name).Scan(&exists); err != nil {
			return err
		}
		if exists > 0 {
			continue
		}
		if _, err := tx.ExecContext(ctx, column.ddl); err != nil {
			return err
		}
	}
	return nil
}

// chatImageDraftMigration adds the pending reply-draft link (re-anchored at
// commit) and the explicit prompt-override flag.
func chatImageDraftMigration(ctx context.Context, tx writeTx) error {
	columns := []struct {
		name string
		ddl  string
	}{
		{"draft_key", `ALTER TABLE image ADD COLUMN draft_key TEXT NOT NULL DEFAULT ''`},
		{"prompt_override", `ALTER TABLE image ADD COLUMN prompt_override INTEGER NOT NULL DEFAULT 0`},
	}
	for _, column := range columns {
		var exists int
		if err := tx.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM pragma_table_info('image') WHERE name = ?`, column.name).Scan(&exists); err != nil {
			return err
		}
		if exists > 0 {
			continue
		}
		if _, err := tx.ExecContext(ctx, column.ddl); err != nil {
			return err
		}
	}
	if _, err := tx.ExecContext(ctx,
		`CREATE INDEX IF NOT EXISTS idx_image_draft ON image(draft_key)`); err != nil {
		return err
	}
	return nil
}

// chatTurnParentsMigration makes parent flow first-class: parent_id is the
// primary reply target and parent_ids is the ordered grouped-reaction set.
// Backfill prefers meta.reply_to_turn_id, then meta.anchor_turn_id, then the
// previous row at the same display order. Greetings and roots stay at 0.
func chatTurnParentsMigration(ctx context.Context, tx writeTx) error {
	columns := []struct {
		name string
		ddl  string
	}{
		{"parent_id", `ALTER TABLE chatlog ADD COLUMN parent_id INTEGER REFERENCES chatlog(id) ON DELETE SET NULL`},
		{"parent_ids", `ALTER TABLE chatlog ADD COLUMN parent_ids TEXT NOT NULL DEFAULT '[]'`},
	}
	for _, column := range columns {
		var exists int
		if err := tx.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM pragma_table_info('chatlog') WHERE name = ?`, column.name).Scan(&exists); err != nil {
			return err
		}
		if exists > 0 {
			continue
		}
		if _, err := tx.ExecContext(ctx, column.ddl); err != nil {
			return err
		}
	}
	if _, err := tx.ExecContext(ctx,
		`CREATE INDEX IF NOT EXISTS idx_chatlog_parent ON chatlog(parent_id)`); err != nil {
		return err
	}
	type row struct {
		id     int64
		origin string
		meta   string
	}
	rows, err := tx.QueryContext(ctx, `SELECT id, origin, meta FROM chatlog ORDER BY position, id`)
	if err != nil {
		return err
	}
	items := []row{}
	for rows.Next() {
		var item row
		if err := rows.Scan(&item.id, &item.origin, &item.meta); err != nil {
			_ = rows.Close()
			return err
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	_ = rows.Close()
	known := make(map[int64]bool, len(items))
	for _, item := range items {
		known[item.id] = true
	}
	prev := int64(0)
	stmt, err := tx.PrepareContext(ctx,
		`UPDATE chatlog SET parent_id = ?, parent_ids = ? WHERE id = ?`)
	if err != nil {
		return err
	}
	defer func() { _ = stmt.Close() }()
	for _, item := range items {
		meta := DecodeTurnMeta(item.meta)
		var parent int64
		if item.origin != "greeting" {
			switch {
			case meta.ReplyToTurnID != 0 && known[meta.ReplyToTurnID]:
				parent = meta.ReplyToTurnID
			case meta.AnchorTurnID != 0 && known[meta.AnchorTurnID]:
				parent = meta.AnchorTurnID
			default:
				parent = prev
			}
		}
		parents := make([]int64, 0, len(meta.ReplyToTurnIDs)+1)
		if parent != 0 {
			parents = append(parents, parent)
		}
		for _, id := range meta.ReplyToTurnIDs {
			if id == 0 || !known[id] || containsParentID(parents, id) {
				continue
			}
			parents = append(parents, id)
		}
		parentIDsJSON := "[]"
		if len(parents) > 1 {
			raw, err := json.Marshal(parents)
			if err != nil {
				return err
			}
			parentIDsJSON = string(raw)
		}
		if _, err := stmt.ExecContext(ctx, parentArg(parent), parentIDsJSON, item.id); err != nil {
			return err
		}
		prev = item.id
	}
	return nil
}

func chatSearchIndexMigration(ctx context.Context, tx writeTx) error {
	// External-content FTS5 index over committed chatlog text. The triggers
	// are the only writer, so reply/edit/delete/branch paths need no
	// search-specific code. Creation fails loudly if the driver build has no
	// FTS5 support.
	statements := []string{
		`CREATE VIRTUAL TABLE IF NOT EXISTS chat_search USING fts5(
			text,
			content='chatlog',
			content_rowid='id',
			tokenize="unicode61 remove_diacritics 2",
			prefix='2 3'
		)`,
		`CREATE TRIGGER IF NOT EXISTS chatlog_search_ai AFTER INSERT ON chatlog BEGIN
			INSERT INTO chat_search(rowid, text) VALUES (new.id, new.text);
		END`,
		`CREATE TRIGGER IF NOT EXISTS chatlog_search_ad AFTER DELETE ON chatlog BEGIN
			INSERT INTO chat_search(chat_search, rowid, text) VALUES ('delete', old.id, old.text);
		END`,
		`CREATE TRIGGER IF NOT EXISTS chatlog_search_au AFTER UPDATE OF text ON chatlog BEGIN
			INSERT INTO chat_search(chat_search, rowid, text) VALUES ('delete', old.id, old.text);
			INSERT INTO chat_search(rowid, text) VALUES (new.id, new.text);
		END`,
	}
	for _, statement := range statements {
		if _, err := tx.ExecContext(ctx, statement); err != nil {
			return fmt.Errorf("storage: create chat search index: %w", err)
		}
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO chat_search(chat_search) VALUES('rebuild')`); err != nil {
		return fmt.Errorf("storage: rebuild chat search index: %w", err)
	}
	return nil
}

func chatPendingDraftMigration(ctx context.Context, tx writeTx) error {
	var exists int
	if err := tx.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM pragma_table_info('turn_draft') WHERE name = 'pending'`).Scan(&exists); err != nil {
		return err
	}
	if exists > 0 {
		return nil
	}
	_, err := tx.ExecContext(ctx,
		`ALTER TABLE turn_draft ADD COLUMN pending INTEGER NOT NULL DEFAULT 0`)
	return err
}

func chatTurnDraftsMigration(ctx context.Context, tx writeTx) error {
	if _, err := tx.ExecContext(ctx, `DROP TABLE IF EXISTS swipe`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx,
		`CREATE TABLE IF NOT EXISTS turn_group (
			group_id TEXT PRIMARY KEY,
			anchor_turn_id INTEGER NOT NULL DEFAULT 0,
			state TEXT NOT NULL DEFAULT 'transient',
			auto_commit_at INTEGER NOT NULL DEFAULT 0,
			created_at INTEGER NOT NULL DEFAULT 0,
			updated_at INTEGER NOT NULL DEFAULT 0
		)`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx,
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
		)`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx,
		`CREATE INDEX IF NOT EXISTS idx_turn_draft_group ON turn_draft(group_id, position)`); err != nil {
		return err
	}
	return nil
}

func chatTurnMetaMigration(ctx context.Context, tx writeTx) error {
	for _, table := range []string{"chatlog", "swipe"} {
		var exists int
		if err := tx.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?`, table).Scan(&exists); err != nil {
			return err
		}
		if exists == 0 {
			continue
		}
		var n int
		if err := tx.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM pragma_table_info(?) WHERE name = 'meta'`, table).Scan(&n); err != nil {
			return err
		}
		if n > 0 {
			continue
		}
		if _, err := tx.ExecContext(ctx,
			`ALTER TABLE `+table+` ADD COLUMN meta TEXT NOT NULL DEFAULT '{}'`); err != nil {
			return err
		}
	}
	return nil
}

func migrateDatabase(ctx context.Context, db *sql.DB, migrations []migration) error {
	if _, err := db.ExecContext(ctx,
		`CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)`); err != nil {
		return fmt.Errorf("storage: create schema_version: %w", err)
	}
	var current int
	if err := db.QueryRowContext(ctx,
		`SELECT COALESCE(MAX(version), 0) FROM schema_version`).Scan(&current); err != nil {
		return fmt.Errorf("storage: read schema version: %w", err)
	}
	for _, m := range migrations {
		if m.version <= current {
			continue
		}
		tx, err := beginWrite(ctx, db)
		if err != nil {
			return fmt.Errorf("storage: begin migration v%d: %w", m.version, err)
		}
		if err := m.apply(ctx, tx); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("storage: migration v%d (%s): %w", m.version, m.name, err)
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM schema_version`); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("storage: clear schema version: %w", err)
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO schema_version (version) VALUES (?)`, m.version); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("storage: write schema version: %w", err)
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("storage: commit migration v%d: %w", m.version, err)
		}
		current = m.version
	}
	return nil
}
