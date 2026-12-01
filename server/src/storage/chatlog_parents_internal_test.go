package storage

import (
	"context"
	"testing"
)

// TestChatTurnParentsMigrationBackfills runs the v10 migration over a legacy
// chatlog (no parent columns) and checks meta-first, previous-row-fallback
// parent resolution plus grouped parent_ids.
func TestChatTurnParentsMigrationBackfills(t *testing.T) {
	t.Parallel()
	store, err := Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	ctx := context.Background()
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	db, err := store.Chat(ctx, chatID)
	if err != nil {
		t.Fatalf("Chat: %v", err)
	}
	statements := []string{
		`ALTER TABLE chatlog RENAME TO chatlog_legacy`,
		`CREATE TABLE chatlog (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			ts INTEGER NOT NULL DEFAULT (unixepoch()),
			role TEXT NOT NULL,
			member INTEGER,
			text TEXT NOT NULL,
			summary TEXT,
			compressed INTEGER NOT NULL DEFAULT 0,
			compressed_text TEXT,
			position REAL NOT NULL DEFAULT 0,
			origin TEXT NOT NULL DEFAULT '',
			meta TEXT NOT NULL DEFAULT '{}'
		)`,
		`INSERT INTO chatlog (id, ts, role, member, text, position, origin, meta) VALUES
			(1, 1, 'assistant', NULL, 'opening', 1000, 'greeting', '{}'),
			(2, 1, 'user', 0, 'hello', 2000, '', '{}'),
			(3, 1, 'assistant', NULL, 'main', 3000, '', '{"reply_to_turn_id":2,"anchor_turn_id":2}'),
			(4, 1, 'assistant', 1, 'party', 4000, 'party', '{"reply_to_turn_id":3}'),
			(5, 1, 'assistant', NULL, 'react', 5000, 'universe', '{"anchor_turn_id":3,"reply_to_turn_ids":[3,4]}')`,
		`DROP TABLE chatlog_legacy`,
		`DELETE FROM schema_version`,
		`INSERT INTO schema_version (version) VALUES (9)`,
	}
	for _, stmt := range statements {
		if _, err := db.ExecContext(ctx, stmt); err != nil {
			t.Fatalf("legacy setup %q: %v", stmt, err)
		}
	}
	if err := migrateDatabase(ctx, db, chatMigrations); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	rows, err := db.QueryContext(ctx,
		`SELECT id, COALESCE(parent_id, 0), parent_ids FROM chatlog ORDER BY id`)
	if err != nil {
		t.Fatalf("query parents: %v", err)
	}
	defer func() { _ = rows.Close() }()
	parents := map[int64]int64{}
	sets := map[int64]string{}
	for rows.Next() {
		var id, parent int64
		var set string
		if err := rows.Scan(&id, &parent, &set); err != nil {
			t.Fatalf("scan parents: %v", err)
		}
		parents[id] = parent
		sets[id] = set
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("parents rows: %v", err)
	}
	want := map[int64]int64{1: 0, 2: 1, 3: 2, 4: 3, 5: 3}
	for id, parent := range want {
		if parents[id] != parent {
			t.Fatalf("turn %d parent = %d, want %d (all=%v)", id, parents[id], parent, parents)
		}
	}
	if sets[5] != "[3,4]" {
		t.Fatalf("turn 5 parent_ids = %q, want [3,4]", sets[5])
	}
	var groupedParents int
	if err := db.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM chatlog, json_each(chatlog.parent_ids) WHERE chatlog.id = 5`).Scan(&groupedParents); err != nil {
		t.Fatalf("json_each parent_ids: %v", err)
	}
	if groupedParents != 2 {
		t.Fatalf("json_each parent_ids count = %d, want 2", groupedParents)
	}
	for _, id := range []int64{1, 2, 3, 4} {
		if sets[id] != "[]" {
			t.Fatalf("turn %d parent_ids = %q, want []", id, sets[id])
		}
	}
}
