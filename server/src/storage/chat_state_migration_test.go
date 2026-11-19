package storage

import (
	"context"
	"testing"
)

// TestChatStateMigration imports the old universe_settings JSON blob into
// chat_state rows and drops the key.
func TestChatStateMigration(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	m, err := Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = m.Close() })
	chatID, err := m.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		t.Fatalf("Chat: %v", err)
	}

	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.Exec(query, args...); err != nil {
			t.Fatalf("exec %q: %v", query, err)
		}
	}
	// Rewind to the pre-state schema and seed the old JSON blob.
	exec(`DROP TABLE chat_state`)
	exec(`DELETE FROM schema_version`)
	exec(`INSERT INTO schema_version (version) VALUES (3)`)
	raw := `[
		{"name":" scene ","note":" meta ","text":"Rain.","section":"static","order":2,"enabled":false,"writable":true},
		{"name":"dup","text":"first"},
		{"name":"dup","text":"second"},
		{"name":"","text":"nameless"}
	]`
	exec(`INSERT INTO universe_settings (type, key, value) VALUES ('config', 'state.entries', ?)`, raw)

	if err := applyChatSchema(db); err != nil {
		t.Fatalf("applyChatSchema: %v", err)
	}
	records, err := m.ListChatState(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatState: %v", err)
	}
	if len(records) != 2 {
		t.Fatalf("imported records = %+v", records)
	}
	var scene, dup ChatStateRecord
	for _, rec := range records {
		switch rec.Name {
		case "scene":
			scene = rec
		case "dup":
			dup = rec
		}
	}
	if scene.Name != "scene" || scene.Note != "meta" || scene.Text != "Rain." ||
		scene.Section != "static" || scene.Order != 2 || scene.Enabled || !scene.Writable {
		t.Fatalf("imported scene = %+v", scene)
	}
	if dup.Text != "first" {
		t.Fatalf("duplicate handling = %+v", dup)
	}
	if value, err := m.GetUniverseSetting(ctx, chatID, "state.entries"); err != nil || value != "" {
		t.Fatalf("old key not removed: %q err=%v", value, err)
	}
}
