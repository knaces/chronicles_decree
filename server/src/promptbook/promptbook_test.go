package promptbook_test

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/library"
	"chronicles-decree/server/src/promptbook"
	"chronicles-decree/server/src/promptscope"
	"chronicles-decree/server/src/storage"
)

var testNow = time.Date(2026, 11, 15, 12, 0, 0, 0, time.UTC)

func newManagerWithStore(t *testing.T) (*promptbook.Manager, *storage.Manager) {
	t.Helper()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Fatalf("storage close: %v", err)
		}
	})
	m := promptbook.New(store)
	m.SetClock(func() time.Time { return testNow })
	return m, store
}

func newManager(t *testing.T) *promptbook.Manager {
	m, _ := newManagerWithStore(t)
	return m
}

// TestEntryUpdatedAtTokenRoundTrip pins the bundle envelope token: a row read
// leaves it empty, an entry without the key marshals without it, one with it
// round-trips, and an import carries (tolerates) it without persisting it.
func TestEntryUpdatedAtTokenRoundTrip(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	entry, err := m.Upsert(ctx, promptbook.Entry{Name: "token", Text: "Text."})
	if err != nil {
		t.Fatalf("Upsert: %v", err)
	}
	if entry.UpdatedAtToken != "" {
		t.Fatalf("row read carries a token: %q", entry.UpdatedAtToken)
	}

	plain := promptbook.Entry{Name: "style", Text: "Text."}
	raw, err := json.Marshal(plain)
	if err != nil {
		t.Fatalf("Marshal plain: %v", err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("Unmarshal plain: %v", err)
	}
	if _, ok := doc["updated_at_token"]; ok {
		t.Fatalf("empty token was serialized: %s", raw)
	}

	const token = "2026-12-13T10:00:00.123456789Z"
	stamped := promptbook.Entry{Name: "style", Text: "Text.", UpdatedAtToken: token}
	raw, err = json.Marshal(stamped)
	if err != nil {
		t.Fatalf("Marshal stamped: %v", err)
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("Unmarshal stamped: %v", err)
	}
	if doc["updated_at_token"] != token {
		t.Fatalf("token round-trip = %v, want %q", doc["updated_at_token"], token)
	}

	imported, _, err := m.Import(ctx, stamped, library.ModeSkip)
	if err != nil {
		t.Fatalf("Import with token: %v", err)
	}
	if imported.UpdatedAtToken != "" {
		t.Fatalf("imported entry kept the envelope token: %q", imported.UpdatedAtToken)
	}
}

// TestUpsertValidation pins required name/text, trimming, and the canonical
// name stamp for a new display.
func TestUpsertValidation(t *testing.T) {
	t.Parallel()
	m, store := newManagerWithStore(t)
	ctx := context.Background()

	if _, err := m.Upsert(ctx, promptbook.Entry{Text: "x"}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("empty name = %v, want ErrValidation", err)
	}
	if _, err := m.Upsert(ctx, promptbook.Entry{Name: "n"}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("empty text = %v, want ErrValidation", err)
	}
	entry, err := m.Upsert(ctx, promptbook.Entry{Name: "  style  ", Text: "  Write tersely.  "})
	if err != nil {
		t.Fatalf("Upsert: %v", err)
	}
	if entry.Name != "7L7_style" || entry.Text != "Write tersely." || entry.Created != "2026-11-15" {
		t.Fatalf("canonical entry = %+v", entry)
	}
	if entry.Placement != promptbook.PlacementInstruction ||
		len(entry.Scope) != 3 || entry.Scope[0] != promptscope.User {
		t.Fatalf("default placement/scope = %+v", entry)
	}
	post, err := m.Upsert(ctx, promptbook.Entry{
		Name: "post", Text: "Tail.", Placement: "POST",
		Scope: []promptscope.Surface{"universe", "user", "USER"},
	})
	if err != nil {
		t.Fatalf("post Upsert: %v", err)
	}
	if post.Placement != promptbook.PlacementPost ||
		len(post.Scope) != 2 || post.Scope[0] != promptscope.User || post.Scope[1] != promptscope.Universe {
		t.Fatalf("normalized post = %+v", post)
	}
	if _, err := m.Upsert(ctx, promptbook.Entry{Name: "bad", Text: "x", Placement: "middle"}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("bad placement = %v", err)
	}
	if _, err := m.Upsert(ctx, promptbook.Entry{Name: "bad", Text: "x", Scope: []promptscope.Surface{"camera"}}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("bad scope = %v", err)
	}
	rec, err := store.GetPromptbook(ctx, post.Name)
	if err != nil {
		t.Fatalf("stored post: %v", err)
	}
	if rec.Scope != `["user","universe"]` {
		t.Fatalf("stored scope = %q", rec.Scope)
	}
}

// TestLegacyStoredScopeDecodesToAll pins backward compatibility: a row written
// before D-127 (empty scope column) behaves as every surface.
func TestLegacyStoredScopeDecodesToAll(t *testing.T) {
	t.Parallel()
	m, store := newManagerWithStore(t)
	ctx := context.Background()
	rec, err := store.UpsertPromptbook(ctx, storage.PromptbookRecord{
		Name: "7L7_legacy", Text: "Old entry.", Placement: promptbook.PlacementInstruction,
	}, 0)
	if err != nil {
		t.Fatalf("seed legacy: %v", err)
	}
	entry, err := m.Get(ctx, rec.Name)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if !entry.Scope.Equal(promptscope.All()) {
		t.Fatalf("legacy scope = %v, want all", entry.Scope)
	}
}

// TestUpsertByDisplayUpdatesSameEntry pins that a display-name PUT updates the
// existing canonical entry instead of allocating a second one.
func TestUpsertByDisplayUpdatesSameEntry(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	first, err := m.Upsert(ctx, promptbook.Entry{Name: "style", Text: "one"})
	if err != nil {
		t.Fatalf("first: %v", err)
	}
	second, err := m.Upsert(ctx, promptbook.Entry{Name: "style", Text: "two"})
	if err != nil {
		t.Fatalf("second: %v", err)
	}
	if second.Name != first.Name || second.Text != "two" {
		t.Fatalf("updated = %+v (first %+v)", second, first)
	}
	list, err := m.List(ctx)
	if err != nil || len(list) != 1 {
		t.Fatalf("list = %+v, %v", list, err)
	}
}

// TestManagerCRUD pins get/list/delete and the missing errors.
func TestManagerCRUD(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()

	if _, err := m.Get(ctx, "nope"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("get missing = %v, want ErrNotFound", err)
	}
	if err := m.Delete(ctx, "nope"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("delete missing = %v, want ErrNotFound", err)
	}
	a, err := m.Upsert(ctx, promptbook.Entry{Name: "a", Text: "A"})
	if err != nil {
		t.Fatalf("Upsert a: %v", err)
	}
	if _, err := m.Upsert(ctx, promptbook.Entry{Name: "b", Text: "B"}); err != nil {
		t.Fatalf("Upsert b: %v", err)
	}
	list, err := m.List(ctx)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(list) != 2 {
		t.Fatalf("list = %+v", list)
	}
	if err := m.Delete(ctx, a.Name); err != nil {
		t.Fatalf("Delete: %v", err)
	}
}

// TestResolve pins reference order, dedupe, and dangling refs over canonical
// entries.
func TestResolve(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	names := make([]string, 0, 3)
	for _, e := range []promptbook.Entry{
		{Name: "a", Text: "A text"},
		{Name: "b", Text: "B text"},
		{Name: "c", Text: "C text"},
	} {
		saved, err := m.Upsert(ctx, e)
		if err != nil {
			t.Fatalf("Upsert %s: %v", e.Name, err)
		}
		names = append(names, saved.Name)
	}

	got, err := m.Resolve(ctx, []string{names[1], "missing", names[0], names[1], " ", names[2]})
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}
	gotNames := make([]string, len(got))
	for i, e := range got {
		gotNames[i] = e.Name
	}
	want := []string{names[1], names[0], names[2]}
	if len(gotNames) != len(want) {
		t.Fatalf("resolved = %v, want %v", gotNames, want)
	}
	for i := range want {
		if gotNames[i] != want[i] {
			t.Fatalf("resolved = %v, want %v", gotNames, want)
		}
	}
}

// TestImportModes pins duplicate/update/copy/added behavior with creator and
// version metadata.
func TestImportModes(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	base, err := m.Upsert(ctx, promptbook.Entry{
		Name: "Shared", Text: "v1", CreatedBy: "me", Version: "1.0",
		Scope: promptscope.Set{promptscope.User},
	})
	if err != nil {
		t.Fatalf("seed: %v", err)
	}

	same := promptbook.Entry{
		Name: base.Name, Text: "v1", CreatedBy: "me", Version: "1.0",
		Scope: promptscope.Set{promptscope.User},
	}
	if _, action, err := m.Import(ctx, same, library.ModeSkip); err != nil || action != library.ActionDuplicate {
		t.Fatalf("identical = %q, %v", action, err)
	}
	differentScope := promptbook.Entry{
		Name: base.Name, Text: "v1", CreatedBy: "me", Version: "1.0",
		Scope: promptscope.Set{promptscope.Universe},
	}
	if _, action, err := m.Import(ctx, differentScope, library.ModeSkip); err != nil || action == library.ActionDuplicate {
		t.Fatalf("scope difference treated as duplicate = %q, %v", action, err)
	}
	newer := promptbook.Entry{
		Name: base.Name, Text: "v2", CreatedBy: "me", Version: "1.1",
	}
	if _, action, err := m.Import(ctx, newer, library.ModeSkip); err != nil || action != library.ActionUpdated {
		t.Fatalf("upgrade = %q, %v", action, err)
	}
	got, err := m.Get(ctx, base.Name)
	if err != nil || got.Text != "v2" {
		t.Fatalf("updated entry = %+v, %v", got, err)
	}
	copied, action, err := m.Import(ctx, promptbook.Entry{
		Name: base.Name, Text: "v3", CreatedBy: "me", Version: "1.1",
	}, library.ModeCopy)
	if err != nil || action != library.ActionRenamed || copied.Name == base.Name {
		t.Fatalf("copy = %+v, %q, %v", copied, action, err)
	}
	if copied.Name != "7L70_Shared" {
		t.Fatalf("copy name = %q, want the next identity slot", copied.Name)
	}
	added, action, err := m.Import(ctx, promptbook.Entry{Name: "Other", Text: "new"}, library.ModeSkip)
	if err != nil || action != library.ActionAdded || added.Name != "7L7_Other" {
		t.Fatalf("added = %+v, %q, %v", added, action, err)
	}
}

// TestMigrateLegacyNames pins D5: legacy plain names get today's code and
// profile/chat refs move with them.
func TestMigrateLegacyNames(t *testing.T) {
	t.Parallel()
	m, store := newManagerWithStore(t)
	ctx := context.Background()
	for _, rec := range []storage.PromptbookRecord{
		{Name: "Style", Text: "A"},
		{Name: "Tone", Text: "B"},
	} {
		if _, err := store.UpsertPromptbook(ctx, rec, 0); err != nil {
			t.Fatalf("seed %s: %v", rec.Name, err)
		}
	}
	if err := store.UpdateUser(ctx, storage.UserRecord{
		ID: 1, Name: "User",
		Config: `{"promptbook":["Style","Tone"],"other":1}`,
	}, ""); err != nil {
		t.Fatalf("user config: %v", err)
	}
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	if err := store.SetUniverseSetting(ctx, chatID, chatsettings.PromptbookRefs, `["Style"]`); err != nil {
		t.Fatalf("chat refs: %v", err)
	}

	if err := m.MigrateLegacyNames(ctx); err != nil {
		t.Fatalf("MigrateLegacyNames: %v", err)
	}
	list, err := m.List(ctx)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	byDisplay := map[string]string{}
	for _, entry := range list {
		byDisplay[entry.Created+"|"+entry.Name] = entry.Text
	}
	if byDisplay["2026-11-15|7L7_Style"] != "A" || byDisplay["2026-11-15|7L7_Tone"] != "B" {
		t.Fatalf("migrated = %+v", byDisplay)
	}
	profile, err := store.GetUser(ctx)
	if err != nil {
		t.Fatalf("GetUser: %v", err)
	}
	var config map[string]any
	if err := json.Unmarshal([]byte(profile.Config), &config); err != nil {
		t.Fatalf("config: %v", err)
	}
	refs, _ := config["promptbook"].([]any)
	if len(refs) != 2 || refs[0] != "7L7_Style" || refs[1] != "7L7_Tone" {
		t.Fatalf("profile refs = %+v", refs)
	}
	settings, err := store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		t.Fatalf("chat settings: %v", err)
	}
	var chatRefs []string
	_ = json.Unmarshal([]byte(settings[chatsettings.PromptbookRefs]), &chatRefs)
	if len(chatRefs) != 1 || chatRefs[0] != "7L7_Style" {
		t.Fatalf("chat refs = %+v", chatRefs)
	}
}
