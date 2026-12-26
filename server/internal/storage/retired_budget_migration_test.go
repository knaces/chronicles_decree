package storage

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"
)

// TestRetiredBudgetSettingsMigration proves v13 takes the removed settings out
// of saved profiles and connections and leaves the values beside them.
func TestRetiredBudgetSettingsMigration(t *testing.T) {
	ctx := context.Background()
	raw, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "profile.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer raw.Close()
	migs := tierMigrations[Profile]
	if err := migrate(ctx, raw, migs[:12]); err != nil {
		t.Fatalf("migrate to v12: %v", err)
	}
	for _, q := range []string{
		`INSERT INTO profile_config (id, data_json, created_at, updated_at)
			VALUES (1, '{"scroll":{"connection":{"budget":{"mode":"simple","ramp_min":4096,"ramp_max":9000,"current_turn_percent":5,"current_turn_tokens":0}}}}', 1, 1)`,
		`INSERT INTO api_config (id, protocol, base_url, endpoint_mode, auth_mode, created_at, updated_at)
			VALUES ('a', 'openai', 'u', 'api', 'bearer', 1, 1)`,
		`INSERT INTO connection (id, name, type, api_id, model, context_size, scroll_json, party_json, created_at, updated_at) VALUES
			('c', 'c', 'chat', 'a', 'm', 8192, '{"budget":{"ramp_min":1,"current_turn_tokens":900,"recent_rounds":2}}', '{"specialize":true,"max_window":4096}', 1, 1),
			('d', 'd', 'chat', 'a', 'm', 8192, '{}', '{}', 1, 1)`,
	} {
		if _, err := raw.ExecContext(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	if err := migrate(ctx, raw, migs); err != nil {
		t.Fatalf("migrate to the latest: %v", err)
	}
	for query, want := range map[string]string{
		`SELECT data_json FROM profile_config`:               `{"scroll":{"connection":{"budget":{"mode":"simple"}}}}`,
		`SELECT scroll_json FROM connection WHERE id = 'c'`:  `{"budget":{"recent_rounds":2}}`,
		`SELECT scroll_json FROM connection WHERE id = 'd'`:  `{}`,
		`SELECT context_size FROM connection WHERE id = 'c'`: `8192`,
		`SELECT party_json FROM connection WHERE id = 'c'`:   `{"specialize":true}`,
	} {
		var got string
		if err := raw.QueryRowContext(ctx, query).Scan(&got); err != nil || got != want {
			t.Fatalf("%s = %q, %v; want %q", query, got, err, want)
		}
	}
}
