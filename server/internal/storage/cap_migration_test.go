package storage

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"
)

// TestConnectionCapMigrationKeepsValues proves v7 keeps stored caps and lets a
// row have none.
func TestConnectionCapMigrationKeepsValues(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "profile.db")
	raw, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer raw.Close()
	migs := tierMigrations[Profile]
	if err := migrate(ctx, raw, migs[:6]); err != nil {
		t.Fatalf("migrate to v6: %v", err)
	}
	exec := func(q string) error { _, err := raw.ExecContext(ctx, q); return err }
	if err := exec(`INSERT INTO api_config (id, protocol, base_url, endpoint_mode, auth_mode, max_concurrency, created_at, updated_at)
		VALUES ('a', 'openai', 'u', 'api', 'bearer', 3, 1, 1)`); err != nil {
		t.Fatal(err)
	}
	if err := migrate(ctx, raw, migs); err != nil {
		t.Fatalf("migrate to v7: %v", err)
	}
	var cap int
	if err := raw.QueryRowContext(ctx, `SELECT max_concurrency FROM api_config WHERE id = 'a'`).Scan(&cap); err != nil || cap != 3 {
		t.Fatalf("cap = %d, %v; want 3", cap, err)
	}
	if err := exec(`UPDATE api_config SET max_concurrency = 0 WHERE id = 'a'`); err != nil {
		t.Fatalf("no cap: %v", err)
	}
}
