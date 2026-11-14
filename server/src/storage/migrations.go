// Versioned schema migrations. Version 1 is the first clean baseline;
// there are no historical versions to preserve.
package storage

import (
	"context"
	"database/sql"
	"fmt"
)

type migration struct {
	version int
	name    string
	apply   func(context.Context, *sql.Tx) error
}

var appCoreMigrations = []migration{
	{version: 1, name: "clean baseline", apply: migrateAppCoreV1},
}

var chatMigrations = []migration{
	{version: 1, name: "clean baseline", apply: migrateChatV1},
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
		tx, err := db.BeginTx(ctx, nil)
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

func migrateAppCoreV1(ctx context.Context, tx *sql.Tx) error {
	if err := addColumnIfMissing(ctx, tx, "secret", "account",
		`ALTER TABLE secret ADD COLUMN account TEXT NOT NULL DEFAULT ''`); err != nil {
		return err
	}
	if err := addColumnIfMissing(ctx, tx, "connections", "provider",
		`ALTER TABLE connections ADD COLUMN provider TEXT NOT NULL DEFAULT ''`); err != nil {
		return err
	}

	charCols, err := tableColumnsTx(ctx, tx, "character")
	if err != nil {
		return err
	}
	if charCols["personality"] || charCols["scenario"] || charCols["first_message"] ||
		charCols["example_messages"] || charCols["system_prompt"] || charCols["post_instructions"] ||
		!charCols["party_single_response_pre"] || !charCols["party_single_response_post"] ||
		!charCols["image_style"] {
		if err := rebuildCharacter(ctx, tx, charCols); err != nil {
			return err
		}
	}
	if _, err := tx.ExecContext(ctx, `CREATE UNIQUE INDEX IF NOT EXISTS character_source_key
		ON character (source, source_key) WHERE source != ''`); err != nil {
		return fmt.Errorf("storage: character source index: %w", err)
	}

	loreCols, err := tableColumnsTx(ctx, tx, "lorebook")
	if err != nil {
		return err
	}
	if !loreCols["book"] {
		// Old single-book/user-row shape is incompatible with named books.
		if _, err := tx.ExecContext(ctx, `DROP TABLE IF EXISTS lorebook`); err != nil {
			return fmt.Errorf("storage: drop old lorebook: %w", err)
		}
		if _, err := tx.ExecContext(ctx, `CREATE TABLE lorebook (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			scope TEXT NOT NULL,
			book TEXT NOT NULL DEFAULT '',
			name TEXT NOT NULL,
			config TEXT NOT NULL,
			enabled INTEGER NOT NULL DEFAULT 1,
			created_at INTEGER NOT NULL DEFAULT 0,
			updated_at INTEGER NOT NULL DEFAULT 0
		)`); err != nil {
			return fmt.Errorf("storage: create lorebook: %w", err)
		}
	}
	if _, err := tx.ExecContext(ctx, `DROP INDEX IF EXISTS lorebook_scope_name`); err != nil {
		return fmt.Errorf("storage: drop old lorebook index: %w", err)
	}
	if _, err := tx.ExecContext(ctx,
		`DELETE FROM lorebook WHERE id NOT IN (
			SELECT MIN(id) FROM lorebook GROUP BY scope, book, name)`); err != nil {
		return fmt.Errorf("storage: dedupe lorebook rows: %w", err)
	}
	if _, err := tx.ExecContext(ctx,
		`CREATE UNIQUE INDEX IF NOT EXISTS lorebook_scope_book_name
		 ON lorebook (scope, book, name)`); err != nil {
		return fmt.Errorf("storage: lorebook book index: %w", err)
	}
	if _, err := tx.ExecContext(ctx,
		`UPDATE lorebook SET book='Default' WHERE scope='user' AND book=''`); err != nil {
		return fmt.Errorf("storage: backfill lorebook.book: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO lorebook_book (scope, name, created_at, updated_at)
		SELECT 'user', 'Default', unixepoch(), unixepoch()
		WHERE EXISTS (SELECT 1 FROM lorebook WHERE scope='user' AND book='Default')
		ON CONFLICT (scope, name) DO NOTHING`); err != nil {
		return fmt.Errorf("storage: ensure default lorebook book: %w", err)
	}
	return nil
}

func migrateChatV1(ctx context.Context, tx *sql.Tx) error {
	loreCols, err := tableColumnsTx(ctx, tx, "lorebook")
	if err != nil {
		return err
	}
	if !loreCols["config"] {
		if _, err := tx.ExecContext(ctx, `DROP TABLE IF EXISTS lorebook`); err != nil {
			return fmt.Errorf("storage: drop old chat lorebook: %w", err)
		}
		if _, err := tx.ExecContext(ctx, lorebookStatement); err != nil {
			return fmt.Errorf("storage: create chat lorebook: %w", err)
		}
	}
	if _, err := tx.ExecContext(ctx,
		`DELETE FROM lorebook WHERE id NOT IN (SELECT MIN(id) FROM lorebook GROUP BY name)`); err != nil {
		return fmt.Errorf("storage: dedupe lorebook names: %w", err)
	}
	if _, err := tx.ExecContext(ctx,
		`CREATE UNIQUE INDEX IF NOT EXISTS lorebook_name ON lorebook(name)`); err != nil {
		return fmt.Errorf("storage: lorebook name index: %w", err)
	}

	cols, err := tableColumnsTx(ctx, tx, "chatlog")
	if err != nil {
		return err
	}
	if !cols["member"] {
		if _, err := tx.ExecContext(ctx, `ALTER TABLE chatlog ADD COLUMN member INTEGER`); err != nil {
			return fmt.Errorf("storage: add chatlog.member: %w", err)
		}
	}
	if !cols["position"] {
		if _, err := tx.ExecContext(ctx,
			`ALTER TABLE chatlog ADD COLUMN position REAL NOT NULL DEFAULT 0`); err != nil {
			return fmt.Errorf("storage: add chatlog.position: %w", err)
		}
		if _, err := tx.ExecContext(ctx,
			`UPDATE chatlog SET position = id * 1000.0 WHERE position = 0`); err != nil {
			return fmt.Errorf("storage: backfill chatlog.position: %w", err)
		}
	}
	if !cols["origin"] {
		if _, err := tx.ExecContext(ctx,
			`ALTER TABLE chatlog ADD COLUMN origin TEXT NOT NULL DEFAULT ''`); err != nil {
			return fmt.Errorf("storage: add chatlog.origin: %w", err)
		}
	}
	if _, err := tx.ExecContext(ctx,
		`CREATE INDEX IF NOT EXISTS idx_chatlog_position ON chatlog(position)`); err != nil {
		return fmt.Errorf("storage: chatlog position index: %w", err)
	}
	return nil
}

func rebuildCharacter(ctx context.Context, tx *sql.Tx, cols map[string]bool) error {
	value := func(name, fallback string) string {
		if cols[name] {
			return "COALESCE(" + name + ", " + fallback + ")"
		}
		return fallback
	}
	if _, err := tx.ExecContext(ctx, `CREATE TABLE character_new (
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
	)`); err != nil {
		return fmt.Errorf("storage: create character_new: %w", err)
	}
	// Older dev sheets had columns that no longer exist (personality,
	// scenario, first_message, ...), so copy through COALESCE and let
	// missing columns fall back to the new defaults.
	query := fmt.Sprintf(`INSERT INTO character_new (
		id, name, note, description, party_single_response_pre, party_single_response_post,
		image_style, tags, config, source, source_key, created_at, updated_at)
		SELECT id, name, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s
		FROM character`,
		value("note", "''"),
		value("description", "''"),
		value("party_single_response_pre", "''"),
		value("party_single_response_post", "''"),
		value("image_style", "''"),
		value("tags", "NULL"),
		value("config", "NULL"),
		value("source", "''"),
		value("source_key", "''"),
		value("created_at", "0"),
		value("updated_at", "0"))
	if _, err := tx.ExecContext(ctx, query); err != nil {
		return fmt.Errorf("storage: copy character rows: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DROP TABLE character`); err != nil {
		return fmt.Errorf("storage: drop old character: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `ALTER TABLE character_new RENAME TO character`); err != nil {
		return fmt.Errorf("storage: rename character: %w", err)
	}
	return nil
}

func addColumnIfMissing(ctx context.Context, tx *sql.Tx, table, column, ddl string) error {
	cols, err := tableColumnsTx(ctx, tx, table)
	if err != nil {
		return err
	}
	if cols[column] {
		return nil
	}
	if _, err := tx.ExecContext(ctx, ddl); err != nil {
		return fmt.Errorf("storage: add %s.%s: %w", table, column, err)
	}
	return nil
}

func tableColumnsTx(ctx context.Context, tx *sql.Tx, table string) (map[string]bool, error) {
	rows, err := tx.QueryContext(ctx, `PRAGMA table_info(`+table+`)`)
	if err != nil {
		return nil, fmt.Errorf("storage: pragma table_info(%s): %w", table, err)
	}
	defer func() { _ = rows.Close() }()
	cols := map[string]bool{}
	for rows.Next() {
		var cid int
		var name, ctype string
		var notNull, pk int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &ctype, &notNull, &dflt, &pk); err != nil {
			return nil, fmt.Errorf("storage: scan table_info(%s): %w", table, err)
		}
		cols[name] = true
	}
	return cols, rows.Err()
}
