package storage

import (
	"context"
	"path/filepath"
	"testing"
)

// A v11 chat keeps its party settings: one member per turn is gone.
func TestPartyModesMigration(t *testing.T) {
	ctx := context.Background()
	for old, want := range map[string][3]string{
		"individual":      {"random", "parallel", "none"},
		"individual-turn": {"roster", "parallel", "none"},
		"grouped":         {"random", "grouped", "none"},
	} {
		path := filepath.Join(t.TempDir(), "chat.db")
		raw, err := newSQLDB(ctx, path)
		if err != nil {
			t.Fatal(err)
		}
		if err := migrate(ctx, raw, tierMigrations[Chat][:11]); err != nil {
			t.Fatalf("migrate to v11: %v", err)
		}
		if _, err := raw.ExecContext(ctx, `INSERT INTO party_state (id, next_member_seq, order_mode, response_mode, universe_reaction, created_at, updated_at, revision)
			VALUES (1, 4, 'random', ?, 'user', 1, 1, 7)`, old); err != nil {
			t.Fatal(err)
		}
		if err := raw.Close(); err != nil {
			t.Fatal(err)
		}
		db, err := Open(ctx, path, Chat)
		if err != nil {
			t.Fatalf("%s: open: %v", old, err)
		}
		var got [3]string
		var reaction string
		var seq, revision int
		err = db.Read(ctx, func(tx Tx) error {
			return tx.QueryRow(ctx, `SELECT order_mode, response_mode, fallback, universe_reaction, next_member_seq, revision FROM party_state`).
				Scan(&got[0], &got[1], &got[2], &reaction, &seq, &revision)
		})
		if err != nil || got != want || reaction != "user" || seq != 4 || revision != 7 {
			t.Errorf("%s = %v %s %d %d, %v; want %v", old, got, reaction, seq, revision, err, want)
		}
		if err := db.Close(); err != nil {
			t.Fatal(err)
		}
	}
}
