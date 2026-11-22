package storage

import (
	"context"
	"strings"
	"testing"
)

// TestReadTxBlocksWrites pins the query_only guard: a ReadTx snapshot cannot
// write, and releasing it restores a writable connection.
func TestReadTxBlocksWrites(t *testing.T) {
	t.Parallel()
	m, err := Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = m.Close() })
	ctx := context.Background()

	tx, err := m.BeginRead(ctx)
	if err != nil {
		t.Fatalf("BeginRead: %v", err)
	}
	if _, err := tx.conn.ExecContext(ctx,
		`INSERT INTO character (name) VALUES ('Blocked')`); err == nil ||
		!strings.Contains(strings.ToLower(err.Error()), "readonly") {
		t.Fatalf("write inside snapshot = %v, want readonly error", err)
	}
	if err := tx.Rollback(); err != nil {
		t.Fatalf("Rollback: %v", err)
	}
	if _, err := m.InsertCharacter(ctx, CharacterRecord{Name: "Allowed"}); err != nil {
		t.Fatalf("write after snapshot: %v", err)
	}
}
