package storage_test

import (
	"context"
	"testing"

	"chronicles-decree/server/src/storage"
)

// TestResetProfileContent pins the destructive reset split: content tables
// always clear, connections/APIs/secrets only when explicitly included, and
// the user identity survives.
func TestResetProfileContent(t *testing.T) {
	t.Parallel()
	m, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = m.Close() })
	ctx := context.Background()

	if err := m.UpdateUser(ctx, storage.UserRecord{ID: 1, Name: "Tester"}, ""); err != nil {
		t.Fatalf("user: %v", err)
	}
	if _, err := m.SaveUniverse(ctx, storage.UniverseRecord{
		Name: "7L7_Mine", Config: `{"name":"7L7_Mine"}`,
	}); err != nil {
		t.Fatalf("universe: %v", err)
	}
	if _, err := m.InsertCharacter(ctx, storage.CharacterRecord{Name: "Mira"}); err != nil {
		t.Fatalf("character: %v", err)
	}
	if _, err := m.UpsertPromptbook(ctx, storage.PromptbookRecord{Name: "Style", Text: "Short."}, 0); err != nil {
		t.Fatalf("promptbook: %v", err)
	}
	if _, err := m.UpsertQuickReply(ctx, storage.QuickReplyRecord{Name: "Hi", Text: "Hello"}, ""); err != nil {
		t.Fatalf("quick reply: %v", err)
	}
	if _, err := m.PutLorebookBook(ctx, storage.LorebookBookRecord{Name: "Lore", Scope: "user"}); err != nil {
		t.Fatalf("lorebook: %v", err)
	}
	if err := m.SetUniverseOverride(ctx, "7L7_Mine", `{"party":{}}`); err != nil {
		t.Fatalf("override: %v", err)
	}
	if _, err := m.Core().ExecContext(ctx,
		`INSERT INTO api (name, connection, api) VALUES ('Test', 'https://example.test', 'openai')`); err != nil {
		t.Fatalf("api: %v", err)
	}
	if _, err := m.Core().ExecContext(ctx,
		`INSERT INTO connections (type, name, api_id) VALUES ('chat', 'Test', 1)`); err != nil {
		t.Fatalf("connection: %v", err)
	}
	if _, err := m.Core().ExecContext(ctx,
		`INSERT INTO secret (name, secret) VALUES ('key', 'cipher')`); err != nil {
		t.Fatalf("secret: %v", err)
	}
	if _, err := m.InsertMedia(ctx, storage.MediaRecord{
		Kind: "universe", OwnerID: 1, Name: "a.png", File: "universe/1/0/a.png",
	}); err != nil {
		t.Fatalf("media: %v", err)
	}

	if err := m.ResetProfileContent(ctx, false); err != nil {
		t.Fatalf("reset (keep connections): %v", err)
	}
	if list, err := m.ListUniverses(ctx); err != nil || len(list) != 0 {
		t.Fatalf("universes = %+v %v", list, err)
	}
	if list, err := m.ListCharacters(ctx); err != nil || len(list) != 0 {
		t.Fatalf("characters = %+v %v", list, err)
	}
	if list, err := m.ListPromptbook(ctx); err != nil || len(list) != 0 {
		t.Fatalf("promptbook = %+v %v", list, err)
	}
	if list, err := m.ListQuickReplies(ctx); err != nil || len(list) != 0 {
		t.Fatalf("quick replies = %+v %v", list, err)
	}
	if list, err := m.ListLorebookBooks(ctx, ""); err != nil || len(list) != 0 {
		t.Fatalf("lorebooks = %+v %v", list, err)
	}
	if list, err := m.ListMedia(ctx, "universe", 1); err != nil || len(list) != 0 {
		t.Fatalf("media = %+v %v", list, err)
	}
	var apiCount, connCount, secretCount int
	if err := m.Core().QueryRowContext(ctx, `SELECT COUNT(*) FROM api`).Scan(&apiCount); err != nil {
		t.Fatalf("api count: %v", err)
	}
	if err := m.Core().QueryRowContext(ctx, `SELECT COUNT(*) FROM connections`).Scan(&connCount); err != nil {
		t.Fatalf("connection count: %v", err)
	}
	if err := m.Core().QueryRowContext(ctx, `SELECT COUNT(*) FROM secret`).Scan(&secretCount); err != nil {
		t.Fatalf("secret count: %v", err)
	}
	if apiCount != 1 || connCount != 1 || secretCount != 1 {
		t.Fatalf("connections cleared = %d/%d/%d", apiCount, connCount, secretCount)
	}
	profile, err := m.GetUser(ctx)
	if err != nil || profile.Name != "Tester" {
		t.Fatalf("profile after reset = %+v %v", profile, err)
	}

	if err := m.ResetProfileContent(ctx, true); err != nil {
		t.Fatalf("reset (clear connections): %v", err)
	}
	if err := m.Core().QueryRowContext(ctx, `SELECT COUNT(*) FROM api`).Scan(&apiCount); err != nil {
		t.Fatalf("api count 2: %v", err)
	}
	if err := m.Core().QueryRowContext(ctx, `SELECT COUNT(*) FROM connections`).Scan(&connCount); err != nil {
		t.Fatalf("connection count 2: %v", err)
	}
	if err := m.Core().QueryRowContext(ctx, `SELECT COUNT(*) FROM secret`).Scan(&secretCount); err != nil {
		t.Fatalf("secret count 2: %v", err)
	}
	if apiCount != 0 || connCount != 0 || secretCount != 0 {
		t.Fatalf("connections kept = %d/%d/%d", apiCount, connCount, secretCount)
	}
}
