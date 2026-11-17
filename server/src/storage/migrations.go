// Versioned schema migrations. Each database tier starts at a clean v1
// baseline; future changes append a new version.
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

var profileMigrations = []migration{
	{version: 1, name: "baseline", apply: baselineMigration},
	{version: 2, name: "character lorebook fields", apply: profileCharacterLorebookMigration},
}

var chatMigrations = []migration{
	{version: 1, name: "baseline", apply: baselineMigration},
	{version: 2, name: "turn metadata", apply: chatTurnMetaMigration},
	{version: 3, name: "turn drafts", apply: chatTurnDraftsMigration},
}

var systemMigrations = []migration{
	{version: 1, name: "baseline", apply: baselineMigration},
}

func baselineMigration(context.Context, *sql.Tx) error { return nil }

// profileCharacterLorebookMigration turns character rows into specialized
// lorebook sheets: persona flag plus the required notes/trigger columns and
// the optional entries map.
func profileCharacterLorebookMigration(ctx context.Context, tx *sql.Tx) error {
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

func chatTurnDraftsMigration(ctx context.Context, tx *sql.Tx) error {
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

func chatTurnMetaMigration(ctx context.Context, tx *sql.Tx) error {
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
