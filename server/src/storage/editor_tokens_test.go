package storage_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"chronicles-decree/server/src/storage"
)

// tokenColumns are the six editor compare tokens added by profile v22.
var tokenColumns = []struct{ table, column string }{
	{"user", "updated_at"},
	{"api", "updated_at"},
	{"connections", "updated_at"},
	{"quick_reply", "updated_at_token"},
	{"lorebook_book", "updated_at_token"},
	{"lorebook", "updated_at_token"},
}

// pinProfileVersion rewrites the single schema_version row, simulating a
// profile last opened by an older build.
func pinProfileVersion(t *testing.T, store *storage.Manager, version int) {
	t.Helper()
	ctx := context.Background()
	if _, err := store.Core().ExecContext(ctx, `DELETE FROM schema_version`); err != nil {
		t.Fatalf("clear schema_version: %v", err)
	}
	if _, err := store.Core().ExecContext(ctx,
		`INSERT INTO schema_version (version) VALUES (?)`, version); err != nil {
		t.Fatalf("pin version %d: %v", version, err)
	}
}

// revokeTokenColumns drops the six v22 columns so the store keeps its rows in
// the exact pre-v22 shape.
func revokeTokenColumns(t *testing.T, store *storage.Manager) {
	t.Helper()
	for _, target := range tokenColumns {
		if _, err := store.Core().Exec(
			`ALTER TABLE ` + target.table + ` DROP COLUMN ` + target.column); err != nil {
			t.Fatalf("drop %s.%s: %v", target.table, target.column, err)
		}
	}
}

// tokenCount reports how many columns of that name the table has.
func tokenCount(t *testing.T, store *storage.Manager, table, name string) int {
	t.Helper()
	var n int
	if err := store.Core().QueryRow(
		`SELECT COUNT(*) FROM pragma_table_info(?) WHERE name = ?`, table, name).Scan(&n); err != nil {
		t.Fatalf("pragma %s.%s: %v", table, name, err)
	}
	return n
}

// assertTokenOrder parses two RFC3339Nano tokens and requires the second to be
// strictly newer; both writes happen inside one wall-clock second.
func assertTokenOrder(t *testing.T, label, first, second string) {
	t.Helper()
	if first == "" || second == "" {
		t.Fatalf("%s: empty token (%q, %q)", label, first, second)
	}
	firstTime, err := time.Parse(time.RFC3339Nano, first)
	if err != nil {
		t.Fatalf("%s: parse %q: %v", label, first, err)
	}
	secondTime, err := time.Parse(time.RFC3339Nano, second)
	if err != nil {
		t.Fatalf("%s: parse %q: %v", label, second, err)
	}
	if !secondTime.After(firstTime) {
		t.Fatalf("%s: token did not advance (%q -> %q)", label, first, second)
	}
}

// TestProfileEditorTokenColumns pins the six token columns on a fresh profile.
func TestProfileEditorTokenColumns(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	for _, target := range tokenColumns {
		if !column(t, store.Core(), target.table, target.column) {
			t.Fatalf("%s.%s missing", target.table, target.column)
		}
	}
}

// TestProfileEditorTokenUpgradeFromV21 pins the append-only upgrade: a v21
// profile with rows gains the token columns in place, keeps its rows, and the
// existing rows read as a null token.
func TestProfileEditorTokenUpgradeFromV21(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	store, err := storage.Open(dir)
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	ctx := context.Background()
	if err := store.UpdateUser(ctx, storage.UserRecord{ID: 1, Name: "User"}, ""); err != nil {
		t.Fatalf("UpdateUser: %v", err)
	}
	if _, err := store.UpsertQuickReply(ctx, storage.QuickReplyRecord{Name: "Hi", Text: "Hello"}, ""); err != nil {
		t.Fatalf("UpsertQuickReply: %v", err)
	}
	if _, err := store.PutLorebookBook(ctx, storage.LorebookBookRecord{Scope: "user", Name: "Lore"}); err != nil {
		t.Fatalf("PutLorebookBook: %v", err)
	}
	if _, err := store.PutCoreLorebook(ctx, storage.LorebookRecord{
		Scope: "user", Name: "Rule", Config: `{}`,
	}, ""); err != nil {
		t.Fatalf("PutCoreLorebook: %v", err)
	}
	revokeTokenColumns(t, store)
	pinProfileVersion(t, store, 21)
	if err := store.Close(); err != nil {
		t.Fatalf("close v21: %v", err)
	}

	upgraded, err := storage.Open(dir)
	if err != nil {
		t.Fatalf("reopen v21 profile: %v", err)
	}
	t.Cleanup(func() { _ = upgraded.Close() })
	if got := schemaVersion(t, upgraded.Core()); got != 22 {
		t.Fatalf("schema version = %d, want 22", got)
	}
	for _, target := range tokenColumns {
		if tokenCount(t, upgraded, target.table, target.column) != 1 {
			t.Fatalf("%s.%s missing after upgrade", target.table, target.column)
		}
	}
	rec, err := upgraded.GetUser(ctx)
	if err != nil {
		t.Fatalf("GetUser: %v", err)
	}
	if rec.Name != "User" || rec.UpdatedAt != "" {
		t.Fatalf("user row after upgrade = %+v", rec)
	}
	reply, err := upgraded.GetQuickReply(ctx, "Hi")
	if err != nil {
		t.Fatalf("GetQuickReply: %v", err)
	}
	if reply.Text != "Hello" || reply.UpdatedAtToken != "" {
		t.Fatalf("quick reply after upgrade = %+v", reply)
	}
	books, err := upgraded.ListLorebookBooks(ctx, "user")
	if err != nil || len(books) != 1 || books[0].UpdatedAtToken != "" {
		t.Fatalf("lorebook books after upgrade = %+v, err=%v", books, err)
	}
	rows, err := upgraded.ListCoreLorebooks(ctx, "user", "")
	if err != nil || len(rows) != 1 || rows[0].UpdatedAtToken != "" {
		t.Fatalf("lorebook entries after upgrade = %+v, err=%v", rows, err)
	}
}

// TestProfileEditorTokenRerunIsNoOp pins the column guard: v22 re-running over
// an already-migrated schema adds nothing and fails nothing.
func TestProfileEditorTokenRerunIsNoOp(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	store, err := storage.Open(dir)
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	pinProfileVersion(t, store, 21)
	if err := store.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}

	reopened, err := storage.Open(dir)
	if err != nil {
		t.Fatalf("reopen migrated profile: %v", err)
	}
	t.Cleanup(func() { _ = reopened.Close() })
	if got := schemaVersion(t, reopened.Core()); got != 22 {
		t.Fatalf("schema version = %d, want 22", got)
	}
	for _, target := range tokenColumns {
		if n := tokenCount(t, reopened, target.table, target.column); n != 1 {
			t.Fatalf("%s.%s count = %d, want 1", target.table, target.column, n)
		}
	}
}

// TestProfileEditorTokenPrecision pins sub-second precision: two writes to the
// same row inside one wall-clock second produce strictly increasing
// RFC3339Nano tokens.
func TestProfileEditorTokenPrecision(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()

	if err := store.UpdateUser(ctx, storage.UserRecord{ID: 1, Name: "User"}, ""); err != nil {
		t.Fatalf("UpdateUser first: %v", err)
	}
	firstUser, err := store.GetUser(ctx)
	if err != nil {
		t.Fatalf("GetUser first: %v", err)
	}
	if err := store.UpdateUser(ctx, storage.UserRecord{ID: 1, Name: "User"}, ""); err != nil {
		t.Fatalf("UpdateUser second: %v", err)
	}
	secondUser, err := store.GetUser(ctx)
	if err != nil {
		t.Fatalf("GetUser second: %v", err)
	}
	assertTokenOrder(t, "user", firstUser.UpdatedAt, secondUser.UpdatedAt)

	firstReply, err := store.UpsertQuickReply(ctx, storage.QuickReplyRecord{Name: "Hi", Text: "one"}, "")
	if err != nil {
		t.Fatalf("UpsertQuickReply first: %v", err)
	}
	secondReply, err := store.UpsertQuickReply(ctx, storage.QuickReplyRecord{Name: "Hi", Text: "two"}, "")
	if err != nil {
		t.Fatalf("UpsertQuickReply second: %v", err)
	}
	assertTokenOrder(t, "quick_reply", firstReply.UpdatedAtToken, secondReply.UpdatedAtToken)

	firstEntry, err := store.PutCoreLorebook(ctx, storage.LorebookRecord{
		Scope: "user", Name: "Rule", Config: `{}`,
	}, "")
	if err != nil {
		t.Fatalf("PutCoreLorebook first: %v", err)
	}
	secondEntry, err := store.PutCoreLorebook(ctx, storage.LorebookRecord{
		Scope: "user", Name: "Rule", Config: `{"description":"rule text"}`,
	}, "")
	if err != nil {
		t.Fatalf("PutCoreLorebook second: %v", err)
	}
	assertTokenOrder(t, "lorebook", firstEntry.UpdatedAtToken, secondEntry.UpdatedAtToken)
}

// TestProfileEditorTokenNullRowIsWritable pins the legacy path: a row without a
// token reads as empty, its first write succeeds unconditionally, and the write
// stores a token.
func TestProfileEditorTokenNullRowIsWritable(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	if err := store.UpdateUser(ctx, storage.UserRecord{ID: 1, Name: "User"}, ""); err != nil {
		t.Fatalf("UpdateUser: %v", err)
	}
	if _, err := store.UpsertQuickReply(ctx, storage.QuickReplyRecord{Name: "Hi", Text: "Hello"}, ""); err != nil {
		t.Fatalf("UpsertQuickReply: %v", err)
	}
	if _, err := store.PutCoreLorebook(ctx, storage.LorebookRecord{
		Scope: "user", Name: "Rule", Config: `{}`,
	}, ""); err != nil {
		t.Fatalf("PutCoreLorebook: %v", err)
	}
	for _, stmt := range []string{
		`UPDATE user SET updated_at = NULL`,
		`UPDATE quick_reply SET updated_at_token = NULL`,
		`UPDATE lorebook SET updated_at_token = NULL`,
	} {
		if _, err := store.Core().ExecContext(ctx, stmt); err != nil {
			t.Fatalf("clear token: %v", err)
		}
	}

	legacy, err := store.GetUser(ctx)
	if err != nil {
		t.Fatalf("GetUser null token: %v", err)
	}
	if legacy.UpdatedAt != "" {
		t.Fatalf("null token read as %q", legacy.UpdatedAt)
	}
	written, err := store.UpdateUserTx(ctx, "", func(rec storage.UserRecord) (storage.UserRecord, error) {
		return rec, nil
	})
	if err != nil {
		t.Fatalf("UpdateUserTx null token: %v", err)
	}
	if _, err := time.Parse(time.RFC3339Nano, written.UpdatedAt); err != nil || written.UpdatedAt == "" {
		t.Fatalf("first user write token = %q, err=%v", written.UpdatedAt, err)
	}

	reply, err := store.GetQuickReply(ctx, "Hi")
	if err != nil || reply.UpdatedAtToken != "" {
		t.Fatalf("quick reply null token = %+v, err=%v", reply, err)
	}
	if _, err := store.UpsertQuickReply(ctx, storage.QuickReplyRecord{Name: "Hi", Text: "Hello"}, ""); err != nil {
		t.Fatalf("UpsertQuickReply null token: %v", err)
	}

	entry, err := store.GetCoreLorebook(ctx, "user", "", "Rule")
	if err != nil || entry.UpdatedAtToken != "" {
		t.Fatalf("lorebook null token = %+v, err=%v", entry, err)
	}
	if _, err := store.PutCoreLorebook(ctx, storage.LorebookRecord{
		Scope: "user", Name: "Rule", Config: `{}`,
	}, ""); err != nil {
		t.Fatalf("PutCoreLorebook null token: %v", err)
	}
}

// TestConditionalWrites pins the A-12 storage seam per repository: a matching
// token writes and bumps, a stale token returns ErrConflict and leaves the row
// unchanged, and an empty token writes unconditionally.
func TestConditionalWrites(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()

	// user
	if err := store.UpdateUser(ctx, storage.UserRecord{ID: 1, Name: "User"}, ""); err != nil {
		t.Fatalf("UpdateUser: %v", err)
	}
	user, err := store.GetUser(ctx)
	if err != nil {
		t.Fatalf("GetUser: %v", err)
	}
	if _, err := store.UpdateUserTx(ctx, "stale", func(rec storage.UserRecord) (storage.UserRecord, error) {
		rec.Name = "Changed"
		return rec, nil
	}); !errors.Is(err, storage.ErrConflict) {
		t.Fatalf("stale user write = %v, want ErrConflict", err)
	}
	staleRow, err := store.GetUser(ctx)
	if err != nil || staleRow.Name != "User" || staleRow.UpdatedAt != user.UpdatedAt {
		t.Fatalf("stale user write changed row = %+v, err=%v", staleRow, err)
	}
	written, err := store.UpdateUserTx(ctx, user.UpdatedAt, func(rec storage.UserRecord) (storage.UserRecord, error) {
		return rec, nil
	})
	if err != nil || written.UpdatedAt == user.UpdatedAt {
		t.Fatalf("user write with matching token = %+v, err=%v", written, err)
	}

	// api + connection
	createdAPI, err := store.CreateAPI(ctx, storage.APIRecord{
		Name: "acct", Connection: "https://api.example/v1", API: "openai",
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	firstAPI, err := store.GetAPI(ctx, createdAPI.ID)
	if err != nil {
		t.Fatalf("GetAPI: %v", err)
	}
	if _, err := store.UpdateAPI(ctx, createdAPI.ID, storage.APIRecord{
		Name: "renamed", Connection: firstAPI.Connection, API: firstAPI.API,
	}, "stale"); !errors.Is(err, storage.ErrConflict) {
		t.Fatalf("stale api write = %v, want ErrConflict", err)
	}
	unchangedAPI, err := store.GetAPI(ctx, createdAPI.ID)
	if err != nil || unchangedAPI.Name != "acct" || unchangedAPI.UpdatedAt != firstAPI.UpdatedAt {
		t.Fatalf("stale api write changed row = %+v, err=%v", unchangedAPI, err)
	}
	updatedAPI, err := store.UpdateAPI(ctx, createdAPI.ID, storage.APIRecord{
		Name: "renamed", Connection: firstAPI.Connection, API: firstAPI.API,
	}, firstAPI.UpdatedAt)
	if err != nil || updatedAPI.UpdatedAt == firstAPI.UpdatedAt {
		t.Fatalf("api write with matching token = %+v, err=%v", updatedAPI, err)
	}

	createdConn, err := store.CreateConnection(ctx, storage.ConnectionRecord{
		Type: "chat", Name: "main", APIID: createdAPI.ID,
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	firstConn, err := store.GetConnection(ctx, createdConn.ID)
	if err != nil {
		t.Fatalf("GetConnection: %v", err)
	}
	if _, err := store.UpdateConnection(ctx, createdConn.ID, storage.ConnectionRecord{
		Type: firstConn.Type, Name: "renamed", APIID: firstConn.APIID,
	}, "stale"); !errors.Is(err, storage.ErrConflict) {
		t.Fatalf("stale connection write = %v, want ErrConflict", err)
	}
	unchangedConn, err := store.GetConnection(ctx, createdConn.ID)
	if err != nil || unchangedConn.Name != "main" || unchangedConn.UpdatedAt != firstConn.UpdatedAt {
		t.Fatalf("stale connection write changed row = %+v, err=%v", unchangedConn, err)
	}
	updatedConn, err := store.UpdateConnection(ctx, createdConn.ID, storage.ConnectionRecord{
		Type: firstConn.Type, Name: "renamed", APIID: firstConn.APIID,
	}, firstConn.UpdatedAt)
	if err != nil || updatedConn.UpdatedAt == firstConn.UpdatedAt {
		t.Fatalf("connection write with matching token = %+v, err=%v", updatedConn, err)
	}

	// quick reply
	firstReply, err := store.UpsertQuickReply(ctx, storage.QuickReplyRecord{Name: "Hi", Text: "one"}, "")
	if err != nil {
		t.Fatalf("UpsertQuickReply: %v", err)
	}
	if _, err := store.UpsertQuickReply(ctx, storage.QuickReplyRecord{Name: "Hi", Text: "two"}, "stale"); !errors.Is(err, storage.ErrConflict) {
		t.Fatalf("stale quick reply write = %v, want ErrConflict", err)
	}
	unchangedReply, err := store.GetQuickReply(ctx, "Hi")
	if err != nil || unchangedReply.Text != "one" || unchangedReply.UpdatedAtToken != firstReply.UpdatedAtToken {
		t.Fatalf("stale quick reply write changed row = %+v, err=%v", unchangedReply, err)
	}
	updatedReply, err := store.UpsertQuickReply(ctx, storage.QuickReplyRecord{Name: "Hi", Text: "two"}, firstReply.UpdatedAtToken)
	if err != nil || updatedReply.UpdatedAtToken == firstReply.UpdatedAtToken {
		t.Fatalf("quick reply matching token = %+v, err=%v", updatedReply, err)
	}

	// lorebook book (whole-book replace) + entry
	book, err := store.PutLorebookBook(ctx, storage.LorebookBookRecord{Scope: "user", Name: "Lore"})
	if err != nil {
		t.Fatalf("PutLorebookBook: %v", err)
	}
	rows := []storage.LorebookRecord{{
		Scope: "user", Book: "Lore", Name: "Rule", Config: `{"description":"rule"}`, Enabled: true,
	}}
	if err := store.ReplaceCoreLorebooks(ctx, "user", "Lore", rows, "stale"); !errors.Is(err, storage.ErrConflict) {
		t.Fatalf("stale book replace = %v, want ErrConflict", err)
	}
	unchangedBook, err := store.GetLorebookBook(ctx, "user", "Lore")
	if err != nil || unchangedBook.UpdatedAtToken != book.UpdatedAtToken {
		t.Fatalf("stale book replace bumped token = %+v, err=%v", unchangedBook, err)
	}
	if err := store.ReplaceCoreLorebooks(ctx, "user", "Lore", rows, book.UpdatedAtToken); err != nil {
		t.Fatalf("book replace with matching token: %v", err)
	}
	replacedBook, err := store.GetLorebookBook(ctx, "user", "Lore")
	if err != nil || replacedBook.UpdatedAtToken == book.UpdatedAtToken {
		t.Fatalf("book token did not bump = %+v, err=%v", replacedBook, err)
	}

	entry, err := store.PutCoreLorebook(ctx, storage.LorebookRecord{
		Scope: "user", Book: "Lore", Name: "Rule", Config: `{"description":"one"}`, Enabled: true,
	}, "")
	if err != nil {
		t.Fatalf("PutCoreLorebook: %v", err)
	}
	if _, err := store.PutCoreLorebook(ctx, storage.LorebookRecord{
		Scope: "user", Book: "Lore", Name: "Rule", Config: `{"description":"two"}`, Enabled: true,
	}, "stale"); !errors.Is(err, storage.ErrConflict) {
		t.Fatalf("stale entry write = %v, want ErrConflict", err)
	}
	unchangedEntry, err := store.GetCoreLorebook(ctx, "user", "Lore", "Rule")
	if err != nil || unchangedEntry.Config != `{"description":"one"}` || unchangedEntry.UpdatedAtToken != entry.UpdatedAtToken {
		t.Fatalf("stale entry write changed row = %+v, err=%v", unchangedEntry, err)
	}
	updatedEntry, err := store.PutCoreLorebook(ctx, storage.LorebookRecord{
		Scope: "user", Book: "Lore", Name: "Rule", Config: `{"description":"two"}`, Enabled: true,
	}, entry.UpdatedAtToken)
	if err != nil || updatedEntry.UpdatedAtToken == entry.UpdatedAtToken {
		t.Fatalf("entry write with matching token = %+v, err=%v", updatedEntry, err)
	}
}

// TestConditionalCharacterAndPromptbookRevision pins the integer-revision
// fallback: the revision is max(unix_now, previous+1), so a second write in the
// same tick still yields a different token; the second write with the first
// token is rejected, and a failed compare does not bump. The stored revision is
// pinned into the future so the clamp path runs deterministically instead of
// depending on the wall clock.
func TestConditionalCharacterAndPromptbookRevision(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	const futureRevision = int64(4102444800) // 2100-01-01

	inserted, err := store.InsertCharacter(ctx, storage.CharacterRecord{Name: "Mira"})
	if err != nil {
		t.Fatalf("InsertCharacter: %v", err)
	}
	if _, err := store.Core().ExecContext(ctx,
		`UPDATE character SET updated_at = ? WHERE id = ?`, futureRevision, inserted.ID); err != nil {
		t.Fatalf("pin character revision: %v", err)
	}
	first, err := store.GetCharacter(ctx, inserted.ID)
	if err != nil {
		t.Fatalf("GetCharacter: %v", err)
	}
	rec := first
	rec.Note = "edited"
	second, err := store.UpdateCharacter(ctx, rec, first.UpdatedAt)
	if err != nil {
		t.Fatalf("UpdateCharacter first: %v", err)
	}
	if second.UpdatedAt != first.UpdatedAt+1 {
		t.Fatalf("character revision = %d, want %d", second.UpdatedAt, first.UpdatedAt+1)
	}
	rec = second
	rec.Note = "stale attempt"
	if _, err := store.UpdateCharacter(ctx, rec, first.UpdatedAt); !errors.Is(err, storage.ErrConflict) {
		t.Fatalf("stale character write = %v, want ErrConflict", err)
	}
	afterStale, err := store.GetCharacter(ctx, inserted.ID)
	if err != nil || afterStale.Note != "edited" || afterStale.UpdatedAt != second.UpdatedAt {
		t.Fatalf("stale character write changed row = %+v, err=%v", afterStale, err)
	}

	if _, err := store.UpsertPromptbook(ctx, storage.PromptbookRecord{Name: "style", Text: "one"}, 0); err != nil {
		t.Fatalf("UpsertPromptbook: %v", err)
	}
	if _, err := store.Core().ExecContext(ctx,
		`UPDATE promptbook SET updated_at = ? WHERE name = ?`, futureRevision, "style"); err != nil {
		t.Fatalf("pin promptbook revision: %v", err)
	}
	firstEntry, err := store.GetPromptbook(ctx, "style")
	if err != nil {
		t.Fatalf("GetPromptbook: %v", err)
	}
	secondEntry, err := store.UpsertPromptbook(ctx, storage.PromptbookRecord{Name: "style", Text: "two"}, firstEntry.UpdatedAt)
	if err != nil {
		t.Fatalf("UpsertPromptbook second: %v", err)
	}
	if secondEntry.UpdatedAt != firstEntry.UpdatedAt+1 {
		t.Fatalf("promptbook revision = %d, want %d", secondEntry.UpdatedAt, firstEntry.UpdatedAt+1)
	}
	if _, err := store.UpsertPromptbook(ctx, storage.PromptbookRecord{Name: "style", Text: "stale"}, firstEntry.UpdatedAt); !errors.Is(err, storage.ErrConflict) {
		t.Fatalf("stale promptbook write = %v, want ErrConflict", err)
	}
	afterStaleEntry, err := store.GetPromptbook(ctx, "style")
	if err != nil || afterStaleEntry.Text != "two" || afterStaleEntry.UpdatedAt != secondEntry.UpdatedAt {
		t.Fatalf("stale promptbook write changed row = %+v, err=%v", afterStaleEntry, err)
	}
}
