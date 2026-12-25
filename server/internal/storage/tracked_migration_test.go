package storage

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
)

// TestChatTrackedHistoryMigration proves a v9 chat database keeps its rows and
// tracked values on upgrade, opens again unchanged, and is refused by a binary
// that only knows v9.
func TestChatTrackedHistoryMigration(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "chat.db")
	raw, err := newSQLDB(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = raw.Close() }()
	old := tierMigrations[Chat][:9]
	if err := migrate(ctx, raw, old); err != nil {
		t.Fatalf("migrate to v9: %v", err)
	}
	for _, q := range []string{
		`INSERT INTO chat_row (id, position, role, text, created_at, updated_at) VALUES ('r', 1, 'assistant', 'kept', 1, 1)`,
		`INSERT INTO extension_store (ext_uid, namespace, entry, value_json, bytes, created_at, updated_at) VALUES ('e', 'n', 'k', '{"hp":5}', 8, 1, 1)`,
	} {
		if _, err := raw.ExecContext(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	for open := 1; open <= 2; open++ {
		db, err := Open(ctx, path, Chat)
		if err != nil {
			t.Fatalf("open %d: %v", open, err)
		}
		var text, value string
		err = db.Read(ctx, func(tx Tx) error {
			return tx.QueryRow(ctx, `SELECT text, (SELECT value_json FROM extension_store) FROM chat_row`).Scan(&text, &value)
		})
		if err != nil || text != "kept" || value != `{"hp":5}` {
			t.Fatalf("open %d: %q %q %v", open, text, value, err)
		}
		if err := db.Close(); err != nil {
			t.Fatal(err)
		}
	}
	if err := migrate(ctx, raw, old); !errors.Is(err, ErrSchemaTooNew) {
		t.Fatalf("v9 binary on upgraded database: %v", err)
	}
}
