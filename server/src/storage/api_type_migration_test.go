package storage

import (
	"context"
	"testing"
)

// TestProfileAPITypeMigration covers an existing v7 profile: the legacy
// api.type column is dropped and rows survive.
func TestProfileAPITypeMigration(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	m, err := Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = m.Close() })
	db := m.Core()

	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.Exec(query, args...); err != nil {
			t.Fatalf("exec %q: %v", query, err)
		}
	}
	// Rewind to the pre-migration shape: api carried a connection type.
	exec(`DROP TABLE connections`)
	exec(`DROP TABLE api`)
	exec(`CREATE TABLE api (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		type TEXT NOT NULL,
		connection TEXT NOT NULL,
		api TEXT NOT NULL,
		config TEXT
	)`)
	exec(`INSERT INTO api (type, connection, api) VALUES ('chat', 'https://x/v1', 'openai')`)
	exec(`DELETE FROM schema_version`)
	exec(`INSERT INTO schema_version (version) VALUES (7)`)

	if err := migrateProfile(db); err != nil {
		t.Fatalf("migrateProfile: %v", err)
	}

	var hasType int
	if err := db.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM pragma_table_info('api') WHERE name = 'type'`).Scan(&hasType); err != nil {
		t.Fatalf("pragma: %v", err)
	}
	if hasType != 0 {
		t.Fatal("api.type survived the migration")
	}
	var n int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM api`).Scan(&n); err != nil {
		t.Fatalf("count: %v", err)
	}
	if n != 1 {
		t.Fatalf("api rows = %d, want 1", n)
	}
}
