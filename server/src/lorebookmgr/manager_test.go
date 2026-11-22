package lorebookmgr_test

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/lorebookmgr"
	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/notify"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/universe"
)

type fakeCompressor struct{}

func (fakeCompressor) Compress(_ context.Context, text string, _ float64) (string, error) {
	if len(text) > 4 {
		text = text[:4]
	}
	return "short:" + text, nil
}

func spec(desc string, keywords ...string) lorebooks.Spec {
	return lorebooks.Spec{
		Description: desc,
		Keyword:     &lorebooks.Keyword{List: keywords},
	}
}

// TestNotifiesEntryChanges pins the change-bus payloads the scroll
// subscriber maps: chat entry edits carry scope+chat id+entry id, whole-book
// writes use replaced/deleted with no entry id.
func TestNotifiesEntryChanges(t *testing.T) {
	t.Parallel()
	m, _, chatID := newStack(t)
	ctx := context.Background()
	chat := target(lorebookmgr.TypeChat, strconv.FormatInt(chatID, 10))
	var got []notify.Change
	m.SetNotifier(func(c notify.Change) { got = append(got, c) })

	created, err := m.CreateEntry(ctx, chat, "bus-rule", spec("bus rule", "bus"))
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if _, err := m.UpdateEntry(ctx, chat, "bus-rule", spec("bus rule 2", "bus")); err != nil {
		t.Fatalf("update: %v", err)
	}
	if err := m.DeleteEntry(ctx, chat, "bus-rule"); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if _, err := m.PutBook(ctx, chat, map[string]lorebooks.Spec{"whole": spec("whole book")}); err != nil {
		t.Fatalf("put book: %v", err)
	}
	if err := m.DeleteBook(ctx, chat); err != nil {
		t.Fatalf("delete book: %v", err)
	}

	wantActions := []notify.Action{
		notify.ActionAdded, notify.ActionUpdated, notify.ActionDeleted,
		notify.ActionReplaced, notify.ActionDeleted,
	}
	if len(got) != len(wantActions) {
		t.Fatalf("emissions = %d (%+v), want %d", len(got), got, len(wantActions))
	}
	for i, want := range wantActions {
		c := got[i]
		if c.Kind != notify.KindLorebook || c.Scope != notify.ScopeChat ||
			c.ChatID != chatID || c.Target != strconv.FormatInt(chatID, 10) || c.Action != want {
			t.Fatalf("emission %d = %+v, want chat action %q", i, c, want)
		}
		if i < 3 && c.RefID != created.ID {
			t.Fatalf("emission %d ref id = %d, want entry id %d", i, c.RefID, created.ID)
		}
	}

	// Universe lorebook writes persist the card through universe.Save; the
	// manager must publish exactly one precise lorebook change, not a second
	// whole-card invalidation.
	got = nil
	if _, err := m.CreateEntry(ctx, target(lorebookmgr.TypeUniverse, "CYOA"), "u-rule", spec("u")); err != nil {
		t.Fatalf("universe create: %v", err)
	}
	if len(got) != 1 || got[0].Scope != notify.ScopeUniverse || got[0].Action != notify.ActionAdded {
		t.Fatalf("universe emissions = %+v, want one added change", got)
	}
}

func newStack(t *testing.T) (*lorebookmgr.Manager, *storage.Manager, int64) {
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
	ctx := context.Background()
	if err := store.UpdateUser(ctx, storage.UserRecord{ID: 1, Name: "Tester"}); err != nil {
		t.Fatalf("UpdateUser: %v", err)
	}
	root := filepath.Join(t.TempDir(), "templates", "universe")
	dir := filepath.Join(root, "CYOA")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "universe.json"),
		[]byte(`{"name":"CYOA","instructions":[],"scenarios":[]}`), 0o644); err != nil {
		t.Fatalf("write card: %v", err)
	}
	universes := universe.New(root)
	if err := universes.Load(); err != nil {
		t.Fatalf("universe load: %v", err)
	}
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	if err := store.SetUniverseSetting(ctx, chatID, "universe.name", "CYOA"); err != nil {
		t.Fatalf("stamp universe: %v", err)
	}
	return lorebookmgr.New(store, universes), store, chatID
}

func target(t lorebookmgr.Type, id string) lorebookmgr.Target {
	return lorebookmgr.Target{Type: t, ID: id}
}

// TestBooksAndBulk pins list/book/bulk create/replace/delete.
func TestBooksAndBulk(t *testing.T) {
	t.Parallel()
	m, _, chatID := newStack(t)
	ctx := context.Background()
	chat := target(lorebookmgr.TypeChat, strconv.FormatInt(chatID, 10))
	for _, tc := range []struct {
		t    lorebookmgr.Target
		name string
	}{
		{target(lorebookmgr.TypeUser, "Tester"), "user-rule"},
		{target(lorebookmgr.TypeUniverse, "CYOA"), "universe-rule"},
		{chat, "chat-rule"},
	} {
		if _, err := m.CreateEntry(ctx, tc.t, tc.name, spec(tc.name, "gate")); err != nil {
			t.Fatalf("CreateEntry %s: %v", tc.name, err)
		}
	}

	books, err := m.Books(ctx, lorebookmgr.BookQuery{Return: lorebookmgr.ReturnEntries})
	if err != nil {
		t.Fatalf("Books: %v", err)
	}
	if len(books) != 3 {
		t.Fatalf("books = %+v", books)
	}
	for i, want := range []lorebookmgr.Type{lorebookmgr.TypeUser, lorebookmgr.TypeUniverse, lorebookmgr.TypeChat} {
		if books[i].Type != want || books[i].Count != 1 {
			t.Fatalf("book %d = %+v", i, books[i])
		}
		names := books[i].EntryNames()
		if len(names) != 1 {
			t.Fatalf("book entries = %#v", names)
		}
	}
	// The JSON contract stays `entries: [names]` for return=entries.
	entriesJSON, err := json.Marshal(books[0])
	if err != nil {
		t.Fatalf("marshal entries book: %v", err)
	}
	var entriesView struct {
		Entries []string `json:"entries"`
	}
	if err := json.Unmarshal(entriesJSON, &entriesView); err != nil {
		t.Fatalf("unmarshal entries book: %v", err)
	}
	if len(entriesView.Entries) != 1 || entriesView.Entries[0] != "user-rule" {
		t.Fatalf("entries JSON = %s", entriesJSON)
	}

	// Complete mode carries full specs; books mode omits entries entirely.
	complete, err := m.Books(ctx, lorebookmgr.BookQuery{Return: lorebookmgr.ReturnComplete})
	if err != nil {
		t.Fatalf("Books complete: %v", err)
	}
	specs := complete[0].EntrySpecs()
	if specs["user-rule"].Description != "user-rule" {
		t.Fatalf("complete entries = %#v", specs)
	}
	// ...and `entries: {name: spec}` for return=complete.
	completeJSON, err := json.Marshal(complete[0])
	if err != nil {
		t.Fatalf("marshal complete book: %v", err)
	}
	var completeView struct {
		Entries map[string]lorebooks.Spec `json:"entries"`
	}
	if err := json.Unmarshal(completeJSON, &completeView); err != nil {
		t.Fatalf("unmarshal complete book: %v", err)
	}
	if completeView.Entries["user-rule"].Description != "user-rule" {
		t.Fatalf("complete JSON = %s", completeJSON)
	}
	summaries, err := m.Books(ctx, lorebookmgr.BookQuery{})
	if err != nil {
		t.Fatalf("Books default: %v", err)
	}
	if len(summaries[0].EntryNames()) != 0 || summaries[0].EntrySpecs() != nil {
		t.Fatalf("default books should omit entries: %#v", summaries[0])
	}
	summaryJSON, err := json.Marshal(summaries[0])
	if err != nil {
		t.Fatalf("marshal summary book: %v", err)
	}
	if strings.Contains(string(summaryJSON), `"entries"`) {
		t.Fatalf("summary JSON should omit entries: %s", summaryJSON)
	}
	// q matches entry names when entry data is requested.
	matched, err := m.Books(ctx, lorebookmgr.BookQuery{
		Return: lorebookmgr.ReturnEntries, Query: "chat-rule",
	})
	if err != nil || len(matched) != 1 || matched[0].Type != lorebookmgr.TypeChat {
		t.Fatalf("entry-name filter = %+v, %v", matched, err)
	}

	book, err := m.Book(ctx, chat)
	if err != nil {
		t.Fatalf("Book: %v", err)
	}
	if len(book.Entries) != 1 || book.Entries["chat-rule"].Description != "chat-rule" {
		t.Fatalf("book = %+v", book)
	}

	// Bulk create fails while entries exist.
	if _, err := m.CreateBook(ctx, chat, nil); !errors.Is(err, storage.ErrInUse) {
		t.Fatalf("CreateBook existing = %v", err)
	}
	// Bulk replace.
	book, err = m.PutBook(ctx, chat, map[string]lorebooks.Spec{
		"only": spec("Only."),
	})
	if err != nil {
		t.Fatalf("PutBook: %v", err)
	}
	if len(book.Entries) != 1 {
		t.Fatalf("bulk replace = %+v", book)
	}
	if _, ok := book.Entries["only"]; !ok {
		t.Fatalf("bulk replace missing only: %+v", book)
	}
	// Bulk delete.
	if err := m.DeleteBook(ctx, chat); err != nil {
		t.Fatalf("DeleteBook: %v", err)
	}
	book, err = m.Book(ctx, chat)
	if err != nil || len(book.Entries) != 0 {
		t.Fatalf("book after delete = %+v, %v", book, err)
	}
	// Bulk create now succeeds.
	if _, err := m.CreateBook(ctx, chat, map[string]lorebooks.Spec{"new": spec("New.")}); err != nil {
		t.Fatalf("CreateBook empty: %v", err)
	}
}

// TestEntryCRUD pins create/get/update/delete and conflict semantics.
func TestEntryCRUD(t *testing.T) {
	t.Parallel()
	m, _, chatID := newStack(t)
	ctx := context.Background()
	for _, tc := range []lorebookmgr.Target{
		target(lorebookmgr.TypeUser, "Tester"),
		target(lorebookmgr.TypeUniverse, "CYOA"),
		target(lorebookmgr.TypeChat, strconv.FormatInt(chatID, 10)),
	} {
		entry, err := m.CreateEntry(ctx, tc, "gate", spec("The gate is sealed.", "gate"))
		if err != nil {
			t.Fatalf("CreateEntry %s: %v", tc.Type, err)
		}
		if entry.Name != "gate" || entry.Enabled != true {
			t.Fatalf("entry = %+v", entry)
		}
		if _, err := m.CreateEntry(ctx, tc, "gate", spec("dup")); !errors.Is(err, storage.ErrInUse) {
			t.Fatalf("duplicate %s = %v", tc.Type, err)
		}
		updated, err := m.UpdateEntry(ctx, tc, "gate", spec("Updated.", "gate"))
		if err != nil || updated.Description != "Updated." {
			t.Fatalf("UpdateEntry %s = %+v, %v", tc.Type, updated, err)
		}
		if _, err := m.UpdateEntry(ctx, tc, "missing", spec("x")); !errors.Is(err, storage.ErrNotFound) {
			t.Fatalf("update missing %s = %v", tc.Type, err)
		}
		got, ok, err := m.GetEntry(ctx, tc, "gate")
		if err != nil || !ok || got.Description != "Updated." {
			t.Fatalf("GetEntry %s = %+v, %v, %v", tc.Type, got, ok, err)
		}
		if err := m.DeleteEntry(ctx, tc, "gate"); err != nil {
			t.Fatalf("DeleteEntry %s: %v", tc.Type, err)
		}
		if _, ok, _ := m.GetEntry(ctx, tc, "gate"); ok {
			t.Fatalf("entry %s survived delete", tc.Type)
		}
		if err := m.DeleteEntry(ctx, tc, "gate"); !errors.Is(err, storage.ErrNotFound) {
			t.Fatalf("delete missing %s = %v", tc.Type, err)
		}
	}
}

// TestResolveChat pins G1→G2→G4 merge for the scroll engine.
func TestResolveChat(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()
	for _, tc := range []struct {
		t    lorebookmgr.Target
		name string
	}{
		{target(lorebookmgr.TypeUser, "Tester"), "user"},
		{target(lorebookmgr.TypeUniverse, "CYOA"), "universe"},
		{target(lorebookmgr.TypeChat, strconv.FormatInt(chatID, 10)), "chat"},
	} {
		if _, err := m.CreateEntry(ctx, tc.t, tc.name, spec(tc.name, "gate")); err != nil {
			t.Fatalf("CreateEntry %s: %v", tc.name, err)
		}
	}
	if err := store.SetUniverseSetting(ctx, chatID, "lorebook.refs", `["Tester"]`); err != nil {
		t.Fatalf("attach user book: %v", err)
	}
	entries, err := m.ResolveChat(ctx, chatID)
	if err != nil {
		t.Fatalf("ResolveChat: %v", err)
	}
	if len(entries) != 3 {
		t.Fatalf("entries = %+v", entries)
	}
	for i, want := range []string{
		lorebooks.HomeChat, lorebooks.HomeUniverse, lorebooks.HomeUser,
	} {
		if entries[i].Home != want {
			t.Fatalf("entry %d home = %q, want %q", i, entries[i].Home, want)
		}
	}
}

// TestUserBooksAndChatFilter pins named user books, empty books, and
// chat-only attached visibility.
func TestUserBooksAndChatFilter(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	now := time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	m.SetNow(func() time.Time { return now })
	code := identity.Prefix(now)
	bookA := code + "_Book A"
	bookB := code + "_Book B"
	emptyBook := code + "_Empty"
	ctx := context.Background()
	if _, err := m.CreateEntry(ctx, target(lorebookmgr.TypeUser, "Book A"), "a", spec("A", "alpha")); err != nil {
		t.Fatalf("create Book A: %v", err)
	}
	if _, err := m.CreateEntry(ctx, target(lorebookmgr.TypeUser, "Book B"), "b", spec("B", "beta")); err != nil {
		t.Fatalf("create Book B: %v", err)
	}
	if _, err := m.CreateBook(ctx, target(lorebookmgr.TypeUser, "Empty"), nil); err != nil {
		t.Fatalf("create empty book: %v", err)
	}

	userBooks, err := m.Books(ctx, lorebookmgr.BookQuery{Type: lorebookmgr.TypeUser, Return: lorebookmgr.ReturnEntries})
	if err != nil {
		t.Fatalf("user books: %v", err)
	}
	if len(userBooks) != 3 {
		t.Fatalf("user books = %+v, want Book A, Book B, Empty", userBooks)
	}
	if userBooks[2].Name != emptyBook || userBooks[2].Count != 0 {
		t.Fatalf("empty book = %+v", userBooks[2])
	}

	// Without attachments, a chat sees only its own book and universe.
	chatBooks, err := m.Books(ctx, lorebookmgr.BookQuery{ChatID: chatID})
	if err != nil {
		t.Fatalf("chat books: %v", err)
	}
	if len(chatBooks) != 2 {
		t.Fatalf("chat books without attachments = %+v", chatBooks)
	}
	// Attach both user books by canonical name.
	attach := `["` + bookA + `","` + bookB + `"]`
	if err := store.SetUniverseSetting(ctx, chatID, "lorebook.refs", attach); err != nil {
		t.Fatalf("attach: %v", err)
	}
	chatBooks, err = m.Books(ctx, lorebookmgr.BookQuery{ChatID: chatID, Return: lorebookmgr.ReturnEntries})
	if err != nil {
		t.Fatalf("chat books attached: %v", err)
	}
	if len(chatBooks) != 4 {
		t.Fatalf("chat books attached = %+v", chatBooks)
	}
	// Only attached books (plus universe + chat) resolve into the prompt.
	if _, err := m.CreateEntry(ctx, target(lorebookmgr.TypeUser, "Book C"), "c", spec("C", "gamma")); err != nil {
		t.Fatalf("create Book C: %v", err)
	}
	entries, err := m.ResolveChat(ctx, chatID)
	if err != nil {
		t.Fatalf("ResolveChat: %v", err)
	}
	names := map[string]bool{}
	for _, entry := range entries {
		names[entry.Name] = true
	}
	if !names["a"] || !names["b"] || names["c"] {
		t.Fatalf("resolved entries = %+v", names)
	}
	// Deleting an empty book removes it from the list.
	if err := m.DeleteBook(ctx, target(lorebookmgr.TypeUser, emptyBook)); err != nil {
		t.Fatalf("delete empty book: %v", err)
	}
	userBooks, err = m.Books(ctx, lorebookmgr.BookQuery{Type: lorebookmgr.TypeUser})
	if err != nil || len(userBooks) != 3 {
		t.Fatalf("user books after delete = %+v, %v", userBooks, err)
	}
}

// TestValidation pins required ids and unknown books.
func TestValidation(t *testing.T) {
	t.Parallel()
	m, _, _ := newStack(t)
	ctx := context.Background()
	if _, err := m.Book(ctx, target(lorebookmgr.TypeUser, "SomeoneElse")); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("wrong user = %v", err)
	}
	if _, err := m.Book(ctx, target(lorebookmgr.TypeUniverse, "missing")); !errors.Is(err, universe.ErrNotFound) {
		t.Fatalf("missing universe = %v", err)
	}
	if _, err := m.Book(ctx, target(lorebookmgr.TypeChat, "999")); !errors.Is(err, storage.ErrChatNotFound) {
		t.Fatalf("missing chat = %v", err)
	}
	if _, err := m.Books(ctx, lorebookmgr.BookQuery{ID: "x"}); err == nil {
		t.Fatal("id without type should fail")
	}
}

// TestPreviewCompress pins the non-destructive preview path.
func TestPreviewCompress(t *testing.T) {
	t.Parallel()
	m, _, _ := newStack(t)
	ctx := context.Background()
	if _, err := m.PreviewCompress(ctx, "long text", 0.5); err == nil {
		t.Fatal("missing compressor should error")
	}
	m.SetCompressor(fakeCompressor{})
	out, err := m.PreviewCompress(ctx, "long text", 0.5)
	if err != nil || out != "short:long" {
		t.Fatalf("preview = %q %v", out, err)
	}
}

// TestCompressedUpdateNotifies pins the rebuild-triggering action.
func TestCompressedUpdateNotifies(t *testing.T) {
	t.Parallel()
	m, _, chatID := newStack(t)
	ctx := context.Background()
	chat := target(lorebookmgr.TypeChat, strconv.FormatInt(chatID, 10))
	var got []notify.Change
	m.SetNotifier(func(c notify.Change) { got = append(got, c) })

	if _, err := m.CreateEntry(ctx, chat, "compress-me", spec("original", "gate")); err != nil {
		t.Fatalf("create: %v", err)
	}
	if _, err := m.UpdateEntry(ctx, chat, "compress-me", lorebooks.Spec{
		Description: "original", Compressed: "short",
	}); err != nil {
		t.Fatalf("update: %v", err)
	}
	if len(got) != 2 || got[1].Action != notify.ActionCompressed {
		t.Fatalf("changes = %+v, want compressed action", got)
	}
}
