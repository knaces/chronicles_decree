package storage

import (
	"context"
	"testing"
)

// TestConnectionProviderMigration pins profile v16: a legacy auto-filled
// `connections.provider` equal to the API label is cleared, while a genuine
// upstream-router selector is kept.
func TestConnectionProviderMigration(t *testing.T) {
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
		if _, err := db.ExecContext(ctx, query, args...); err != nil {
			t.Fatalf("exec %q: %v", query, err)
		}
	}
	exec(`INSERT INTO api (name, connection, api) VALUES ('NanoGPT', 'https://api.nano-gpt.com', 'openai')`)
	var apiID int64
	if err := db.QueryRowContext(ctx, `SELECT id FROM api WHERE name = 'NanoGPT'`).Scan(&apiID); err != nil {
		t.Fatalf("api id: %v", err)
	}
	exec(`INSERT INTO connections (type, name, provider, api_id) VALUES ('chat', 'legacy', 'NanoGPT', ?)`, apiID)
	exec(`INSERT INTO connections (type, name, provider, api_id) VALUES ('chat', 'selector', 'novita', ?)`, apiID)
	exec(`DELETE FROM schema_version`)
	exec(`INSERT INTO schema_version (version) VALUES (15)`)

	if err := migrateProfile(db); err != nil {
		t.Fatalf("migrateProfile: %v", err)
	}

	providers := map[string]string{}
	rows, err := db.QueryContext(ctx, `SELECT name, provider FROM connections`)
	if err != nil {
		t.Fatalf("query connections: %v", err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var name, provider string
		if err := rows.Scan(&name, &provider); err != nil {
			t.Fatalf("scan: %v", err)
		}
		providers[name] = provider
	}
	if providers["legacy"] != "" {
		t.Fatalf("legacy provider survived: %q", providers["legacy"])
	}
	if providers["selector"] != "novita" {
		t.Fatalf("real selector cleared: %q", providers["selector"])
	}
}
