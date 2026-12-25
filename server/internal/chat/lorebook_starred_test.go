package chat

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

func TestChatLorebookBooksAndEntriesCRUD(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Lore"})

	if _, err := env.mgr.CreateLorebook(ctx, chat.ID, "   "); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("blank book name err = %v", err)
	}
	ch, unsub := env.subscribeChanges()
	defer unsub()
	env.clock.Advance(time.Millisecond)
	book, err := env.mgr.CreateLorebook(ctx, chat.ID, "  Book One  ")
	if err != nil {
		t.Fatalf("CreateLorebook: %v", err)
	}
	if book.Name != "Book One" || book.Revision != 1 || book.CreatedAt != env.nowMs() || book.UpdatedAt != env.nowMs() {
		t.Fatalf("book = %+v", book)
	}
	changes := drainChanges(ch)
	if len(changes) != 1 || changes[0].Kind != scroll.ChangeLorebook || changes[0].RefID != book.ID || changes[0].Action != scroll.LorebookAdded || changes[0].ChatID != chat.ID {
		t.Fatalf("create book changes = %+v", changes)
	}
	if _, err := env.mgr.CreateLorebook(ctx, chat.ID, "Book One"); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("duplicate book err = %v", err)
	} else {
		ae, _ := apperr.From(err)
		cur, ok := ae.Details["current"].(ChatLorebook)
		if !ok || cur.ID != book.ID || cur.Name != "Book One" {
			t.Fatalf("duplicate current = %#v", ae.Details["current"])
		}
	}
	alpha, err := env.mgr.CreateLorebook(ctx, chat.ID, "Alpha")
	if err != nil {
		t.Fatalf("CreateLorebook Alpha: %v", err)
	}
	drainChanges(ch)
	books, err := env.mgr.ListLorebooks(ctx, chat.ID)
	if err != nil {
		t.Fatalf("ListLorebooks: %v", err)
	}
	if len(books) != 2 || books[0].ID != alpha.ID || books[1].ID != book.ID {
		t.Fatalf("ListLorebooks order = %+v, want Alpha then Book One", books)
	}
	// Update CAS/validation/rename.
	if _, err := env.mgr.UpdateLorebook(ctx, chat.ID, book.ID, 9, "X"); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("UpdateLorebook stale err = %v", err)
	}
	if _, err := env.mgr.UpdateLorebook(ctx, chat.ID, book.ID, 1, " "); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("UpdateLorebook blank err = %v", err)
	}
	if _, err := env.mgr.UpdateLorebook(ctx, chat.ID, book.ID, 1, "Alpha"); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("UpdateLorebook duplicate err = %v", err)
	}
	env.clock.Advance(time.Millisecond)
	drainChanges(ch)
	renamed, err := env.mgr.UpdateLorebook(ctx, chat.ID, book.ID, 1, "Renamed")
	if err != nil {
		t.Fatalf("UpdateLorebook: %v", err)
	}
	if renamed.Name != "Renamed" || renamed.Revision != 2 || renamed.UpdatedAt != env.nowMs() {
		t.Fatalf("renamed = %+v", renamed)
	}
	changes = drainChanges(ch)
	if len(changes) != 1 || changes[0].Action != scroll.LorebookUpdated || changes[0].RefID != book.ID {
		t.Fatalf("update book changes = %+v", changes)
	}

	// Entry validation and normalization through the lore hook.
	rawSpec := json.RawMessage(`{"description":"A hero","surfaces":["universe","user","universe"]}`)
	wantSpec, err := lore.NormalizeSpecJSON("Hero", rawSpec)
	if err != nil {
		t.Fatalf("NormalizeSpecJSON: %v", err)
	}
	if _, err := env.mgr.CreateLorebookEntry(ctx, chat.ID, book.ID, LorebookEntryInput{Key: " ", Position: 0, Spec: rawSpec}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("blank entry key err = %v", err)
	}
	if _, err := env.mgr.CreateLorebookEntry(ctx, chat.ID, book.ID, LorebookEntryInput{Key: "Bad", Position: 0, Spec: json.RawMessage(`{"description":""}`)}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("invalid spec err = %v", err)
	}
	if _, err := env.mgr.CreateLorebookEntry(ctx, chat.ID, book.ID, LorebookEntryInput{Key: "Bad", Position: 0, Spec: json.RawMessage(`{"description":"x","bogus":1}`)}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown spec field err = %v", err)
	}
	if _, err := env.mgr.CreateLorebookEntry(ctx, chat.ID, "missing-book", LorebookEntryInput{Key: "Hero", Position: 0, Spec: rawSpec}); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing book entry err = %v", err)
	}
	drainChanges(ch)
	entry, err := env.mgr.CreateLorebookEntry(ctx, chat.ID, book.ID, LorebookEntryInput{Key: "  Hero  ", Position: 5, Spec: rawSpec})
	if err != nil {
		t.Fatalf("CreateLorebookEntry: %v", err)
	}
	if entry.Key != "Hero" || entry.Position != 5 || entry.Revision != 1 || string(entry.Spec) != string(wantSpec) {
		t.Fatalf("entry = %+v spec=%s wantSpec=%s", entry, entry.Spec, wantSpec)
	}
	changes = drainChanges(ch)
	if len(changes) != 1 || changes[0].Action != scroll.LorebookAdded || changes[0].RefID != entry.ID {
		t.Fatalf("entry create changes = %+v", changes)
	}
	if _, err := env.mgr.CreateLorebookEntry(ctx, chat.ID, book.ID, LorebookEntryInput{Key: "Hero", Position: 1, Spec: rawSpec}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("duplicate entry key err = %v", err)
	} else {
		ae, _ := apperr.From(err)
		cur, ok := ae.Details["current"].(ChatLorebookEntry)
		if !ok || cur.ID != entry.ID || cur.Key != "Hero" {
			t.Fatalf("duplicate entry current = %#v", ae.Details["current"])
		}
	}
	// Same key in a different book is allowed.
	otherEntry, err := env.mgr.CreateLorebookEntry(ctx, chat.ID, alpha.ID, LorebookEntryInput{Key: "Hero", Position: 0, Spec: json.RawMessage(`{"description":"Another hero"}`)})
	if err != nil {
		t.Fatalf("entry same key other book: %v", err)
	}
	_, _ = otherEntry, alpha

	// Entries ordered by (position, id).
	second, _ := env.mgr.CreateLorebookEntry(ctx, chat.ID, book.ID, LorebookEntryInput{Key: "Second", Position: 1, Spec: json.RawMessage(`{"description":"Second"}`)})
	third, _ := env.mgr.CreateLorebookEntry(ctx, chat.ID, book.ID, LorebookEntryInput{Key: "Third", Position: 1, Spec: json.RawMessage(`{"description":"Third"}`)})
	drainChanges(ch)
	_, entries, err := env.mgr.GetLorebook(ctx, chat.ID, book.ID)
	if err != nil {
		t.Fatalf("GetLorebook: %v", err)
	}
	if len(entries) != 3 {
		t.Fatalf("entries = %d", len(entries))
	}
	if entries[0].Position != 1 || entries[1].Position != 1 || entries[2].ID != entry.ID || entries[2].Position != 5 {
		t.Fatalf("entry order = %+v", entries)
	}
	if !((entries[0].ID == second.ID && entries[1].ID == third.ID) || (entries[0].ID == third.ID && entries[1].ID == second.ID)) {
		t.Fatalf("same-position entries order = %s, %s", entries[0].ID, entries[1].ID)
	}

	// Update entry CAS/duplicate/spec validation and valid update.
	if _, err := env.mgr.UpdateLorebookEntry(ctx, chat.ID, book.ID, entry.ID, 99, LorebookEntryInput{Key: "Hero", Position: 5, Spec: rawSpec}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("UpdateEntry stale err = %v", err)
	}
	if _, err := env.mgr.UpdateLorebookEntry(ctx, chat.ID, book.ID, entry.ID, 1, LorebookEntryInput{Key: "Second", Position: 5, Spec: rawSpec}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("UpdateEntry duplicate key err = %v", err)
	}
	if _, err := env.mgr.UpdateLorebookEntry(ctx, chat.ID, book.ID, entry.ID, 1, LorebookEntryInput{Key: "Hero", Position: 5, Spec: json.RawMessage(`{"description":""}`)}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("UpdateEntry invalid spec err = %v", err)
	}
	env.clock.Advance(time.Millisecond)
	drainChanges(ch)
	updatedEntry, err := env.mgr.UpdateLorebookEntry(ctx, chat.ID, book.ID, entry.ID, 1, LorebookEntryInput{
		Key: "Hero Two", Position: 2, Spec: json.RawMessage(`{"description":"Updated hero","enabled":false}`),
	})
	if err != nil {
		t.Fatalf("UpdateLorebookEntry: %v", err)
	}
	if updatedEntry.Key != "Hero Two" || updatedEntry.Position != 2 || updatedEntry.Revision != 2 {
		t.Fatalf("updated entry = %+v", updatedEntry)
	}
	changes = drainChanges(ch)
	if len(changes) != 1 || changes[0].Action != scroll.LorebookUpdated || changes[0].RefID != entry.ID {
		t.Fatalf("entry update changes = %+v", changes)
	}

	// Starred note enabled sync on entry update and reference preservation on
	// entry delete.
	note, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{
		EntryID: entry.ID, LorebookID: book.ID, BookScope: "chat", Comment: "ref",
	})
	if err != nil {
		t.Fatalf("CreateStarred attach: %v", err)
	}
	// The entry is enabled:false (from the update above) and the note says so;
	// enabling the entry carries over to it.
	if note.Enabled {
		t.Fatal("the note of a disabled entry reads enabled")
	}
	drainChanges(ch)
	updatedEntry, err = env.mgr.UpdateLorebookEntry(ctx, chat.ID, book.ID, entry.ID, 2, LorebookEntryInput{
		Key: "Hero Two", Position: 2, Spec: json.RawMessage(`{"description":"Updated hero","enabled":true}`),
	})
	if err != nil {
		t.Fatalf("UpdateEntry sync: %v", err)
	}
	notes, _ := env.mgr.ListStarred(ctx, chat.ID)
	if len(notes) != 1 || !notes[0].Enabled || notes[0].Revision != 2 || notes[0].Title != "Hero Two" || notes[0].Text != "Updated hero" {
		t.Fatalf("note after entry sync = %+v", notes)
	}
	// Entry delete leaves the starred note as a missing reference.
	if err := env.mgr.DeleteLorebookEntry(ctx, chat.ID, book.ID, entry.ID, 99); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("DeleteEntry stale err = %v", err)
	}
	drainChanges(ch)
	if err := env.mgr.DeleteLorebookEntry(ctx, chat.ID, book.ID, entry.ID, updatedEntry.Revision); err != nil {
		t.Fatalf("DeleteLorebookEntry: %v", err)
	}
	changes = drainChanges(ch)
	if len(changes) != 1 || changes[0].Action != scroll.LorebookDeleted || changes[0].RefID != entry.ID {
		t.Fatalf("entry delete changes = %+v", changes)
	}
	notes, _ = env.mgr.ListStarred(ctx, chat.ID)
	if len(notes) != 1 || notes[0].Title != "" || notes[0].Text != "" || notes[0].EntryID != entry.ID || !notes[0].Missing {
		t.Fatalf("missing reference note = %+v", notes)
	}

	// Delete book cascades entries and leaves starred notes.
	if err := env.mgr.DeleteLorebook(ctx, chat.ID, book.ID, 99); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("DeleteBook stale err = %v", err)
	}
	drainChanges(ch)
	if err := env.mgr.DeleteLorebook(ctx, chat.ID, book.ID, renamed.Revision); err != nil {
		t.Fatalf("DeleteLorebook: %v", err)
	}
	changes = drainChanges(ch)
	if len(changes) != 1 || changes[0].Action != scroll.LorebookDeleted || changes[0].RefID != book.ID {
		t.Fatalf("book delete changes = %+v", changes)
	}
	if _, _, err := env.mgr.GetLorebook(ctx, chat.ID, book.ID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("GetLorebook after delete err = %v", err)
	}
	notes, _ = env.mgr.ListStarred(ctx, chat.ID)
	if len(notes) != 1 {
		t.Fatalf("starred note lost on book delete: %+v", notes)
	}
}

func TestChatLoreEntriesViews(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Views"})
	zeta := env.appendLorebook(t, chat.ID, "Zeta")
	alpha := env.appendLorebook(t, chat.ID, "Alpha")
	z1, err := env.mgr.CreateLorebookEntry(ctx, chat.ID, zeta.ID, LorebookEntryInput{Key: "Z1", Position: 2, Spec: json.RawMessage(`{"description":"z1"}`)})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.mgr.CreateLorebookEntry(ctx, chat.ID, alpha.ID, LorebookEntryInput{Key: "A2", Position: 5, Spec: json.RawMessage(`{"description":"a2"}`)}); err != nil {
		t.Fatal(err)
	}
	a1, err := env.mgr.CreateLorebookEntry(ctx, chat.ID, alpha.ID, LorebookEntryInput{Key: "A1", Position: 1, Spec: json.RawMessage(`{"description":"a1","transient":true}`)})
	if err != nil {
		t.Fatal(err)
	}
	views, err := env.mgr.ChatLoreEntries(ctx, chat.ID)
	if err != nil {
		t.Fatalf("ChatLoreEntries: %v", err)
	}
	if len(views) != 3 {
		t.Fatalf("views = %+v", views)
	}
	wantOrder := []struct {
		book string
		key  string
		pos  int
	}{
		{"Alpha", "A1", 1},
		{"Alpha", "A2", 5},
		{"Zeta", "Z1", 2},
	}
	for i, w := range wantOrder {
		v := views[i]
		if v.ID != int64(i+1) || v.Home != lore.HomeChat || v.BookName != w.book || v.Key != w.key || v.Position != w.pos {
			t.Errorf("view %d = %+v, want %+v", i, v, w)
		}
		if len(v.Spec) == 0 {
			t.Errorf("view %d missing spec", i)
		}
	}
	if views[0].BookID != alpha.ID || views[0].Key != a1.Key || views[2].BookID != zeta.ID || views[2].Key != z1.Key {
		t.Fatalf("view book/key mismatch: %+v", views)
	}
	if string(views[0].Spec) != string(a1.Spec) || string(views[2].Spec) != string(z1.Spec) {
		t.Fatalf("view specs mismatch: %s / %s", views[0].Spec, views[2].Spec)
	}

	// ChatLoreEntriesTx returns the same views from a caller transaction.
	sess, err := env.store.Acquire(ctx, chat.ID)
	if err != nil {
		t.Fatal(err)
	}
	defer sess.Release()
	var txViews []LoreEntryView
	if err := sess.DB.Read(ctx, func(tx storage.Tx) error {
		var gerr error
		txViews, gerr = env.mgr.ChatLoreEntriesTx(ctx, tx)
		return gerr
	}); err != nil {
		t.Fatalf("ChatLoreEntriesTx: %v", err)
	}
	if len(txViews) != len(views) {
		t.Fatalf("tx views = %d, want %d", len(txViews), len(views))
	}
	for i := range views {
		if txViews[i].ID != views[i].ID || txViews[i].BookName != views[i].BookName ||
			txViews[i].Key != views[i].Key || string(txViews[i].Spec) != string(views[i].Spec) {
			t.Fatalf("tx view %d = %+v, want %+v", i, txViews[i], views[i])
		}
	}
}

func (e *chatEnv) appendLorebook(t *testing.T, chatID, name string) ChatLorebook {
	t.Helper()
	b, err := e.mgr.CreateLorebook(context.Background(), chatID, name)
	if err != nil {
		t.Fatalf("CreateLorebook(%q): %v", name, err)
	}
	return b
}

func TestStarredQuickNotesAlwaysOnAndSync(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Notes"})

	if _, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{Title: "x", Text: "  "}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("blank quick title err = %v", err)
	}
	if _, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{Title: "T", Text: "  "}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("blank quick text err = %v", err)
	}
	neg := -1
	if _, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{Title: "T", Text: "x", Position: &neg}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("negative position err = %v", err)
	}

	ch, unsub := env.subscribeChanges()
	defer unsub()
	env.clock.Advance(time.Millisecond)
	note, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{
		Title: "  Hero  ", Text: "  Brave  ", Comment: "first note",
	})
	if err != nil {
		t.Fatalf("CreateStarred quick: %v", err)
	}
	if note.BookScope != "chat" || note.Title != "Hero" || note.Text != "Brave" || !note.Enabled ||
		note.Position != 0 || note.Revision != 1 || note.Comment != "first note" ||
		note.EntryID == "" || note.LorebookID == "" || note.CreatedAt != env.nowMs() {
		t.Fatalf("quick note = %+v", note)
	}
	changes := drainChanges(ch)
	if len(changes) != 1 || changes[0].Kind != scroll.ChangeLorebook || changes[0].Action != scroll.LorebookAdded || changes[0].RefID != note.EntryID {
		t.Fatalf("quick note changes = %+v", changes)
	}
	book, entries, err := env.mgr.GetLorebook(ctx, chat.ID, note.LorebookID)
	if err != nil {
		t.Fatalf("GetLorebook notes: %v", err)
	}
	if book.Name != NotesBookName || len(entries) != 1 {
		t.Fatalf("notes book=%+v entries=%d", book, len(entries))
	}
	entry := entries[0]
	if entry.Key != "Hero" || entry.Position != 0 || entry.ID != note.EntryID {
		t.Fatalf("quick note entry = %+v", entry)
	}
	var spec lore.Spec
	if err := json.Unmarshal(entry.Spec, &spec); err != nil {
		t.Fatalf("decode quick spec: %v", err)
	}
	if spec.Enabled == nil || !*spec.Enabled || spec.Description != "Brave" ||
		spec.Transient == nil || !*spec.Transient || spec.IgnoreBudget == nil || !*spec.IgnoreBudget {
		t.Fatalf("quick note spec = %+v", spec)
	}
	if spec.Probability != nil || spec.OnTurnCount != nil || (spec.Match != nil && (spec.Match.Keyword != nil || spec.Match.ScoreMatch != nil)) {
		t.Fatalf("quick note configured a trigger method: %+v", spec)
	}
	ne, err := lore.Normalize("Hero", spec)
	if err != nil {
		t.Fatalf("lore.Normalize quick spec: %v", err)
	}
	if !ne.Enabled || !ne.Transient || !ne.IgnoreBudget || len(ne.Keywords) != 0 || ne.ProbabilitySet || ne.TurnCount != 0 {
		t.Fatalf("normalized quick note not always-on/ignore-budget: %+v", ne)
	}

	// Second quick note reuses Notes book, gets next position/entry position,
	// respects explicit enabled=false and position.
	env.clock.Advance(time.Millisecond)
	disabled := false
	pos := 5
	second, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{
		Title: "Villain", Text: "Sneaky", Enabled: &disabled, Position: &pos,
	})
	if err != nil {
		t.Fatalf("CreateStarred second: %v", err)
	}
	if second.LorebookID != note.LorebookID || second.Position != 5 || second.Enabled || second.Revision != 1 {
		t.Fatalf("second note = %+v", second)
	}
	book, entries, _ = env.mgr.GetLorebook(ctx, chat.ID, note.LorebookID)
	if book.Name != NotesBookName || len(entries) != 2 {
		t.Fatalf("notes book after second = %+v entries=%d", book, len(entries))
	}
	if entries[1].Key != "Villain" || entries[1].Position != 1 {
		t.Fatalf("second quick entry = %+v", entries[1])
	}
	var spec2 lore.Spec
	_ = json.Unmarshal(entries[1].Spec, &spec2)
	if spec2.Enabled == nil || *spec2.Enabled {
		t.Fatalf("second spec enabled = %+v", spec2)
	}
	if _, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{Title: "Hero", Text: "dup"}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("duplicate quick title err = %v", err)
	} else {
		ae, _ := apperr.From(err)
		cur, ok := ae.Details["current"].(ChatLorebookEntry)
		if !ok || cur.ID != note.EntryID || cur.Key != "Hero" {
			t.Fatalf("duplicate quick current = %#v", ae.Details["current"])
		}
	}
	notes, err := env.mgr.ListStarred(ctx, chat.ID)
	if err != nil || len(notes) != 2 || notes[0].ID != note.ID || notes[1].ID != second.ID {
		t.Fatalf("ListStarred = %+v, %v", notes, err)
	}
}

func TestStarredReferenceOnlyCreatePublishesNothing(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "RefPublish"})
	book := env.appendLorebook(t, chat.ID, "Book")
	entry, err := env.mgr.CreateLorebookEntry(ctx, chat.ID, book.ID, LorebookEntryInput{
		Key: "E1", Position: 0, Spec: json.RawMessage(`{"description":"Entry text"}`),
	})
	if err != nil {
		t.Fatalf("CreateLorebookEntry: %v", err)
	}
	env.profileEntries["pb"] = map[string][2]string{"p1": {"Profile Title", "Profile Text"}}
	ch, unsub := env.subscribeChanges()
	defer unsub()
	// Attaching an existing chat or profile entry is reference-only.
	if _, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{EntryID: entry.ID, LorebookID: book.ID, BookScope: "chat"}); err != nil {
		t.Fatalf("CreateStarred chat attach: %v", err)
	}
	if _, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{EntryID: "p1", LorebookID: "pb", BookScope: "profile"}); err != nil {
		t.Fatalf("CreateStarred profile attach: %v", err)
	}
	if changes := drainChanges(ch); len(changes) != 0 {
		t.Fatalf("reference-only starred create published %+v", changes)
	}
	// Quick notes create a new G1 entry and still publish Lorebook Added.
	quick, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{Title: "Quick", Text: "Body"})
	if err != nil {
		t.Fatalf("CreateStarred quick: %v", err)
	}
	changes := drainChanges(ch)
	if len(changes) != 1 || changes[0].Kind != scroll.ChangeLorebook ||
		changes[0].Action != scroll.LorebookAdded || changes[0].RefID != quick.EntryID {
		t.Fatalf("quick note changes = %+v, want one lorebook added", changes)
	}
}

func TestStarredAttachExistingAndMissingReferences(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Attach"})
	book := env.appendLorebook(t, chat.ID, "Main")
	entry, err := env.mgr.CreateLorebookEntry(ctx, chat.ID, book.ID, LorebookEntryInput{
		Key: "E1", Position: 0, Spec: json.RawMessage(`{"description":"Entry text"}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	env.profileEntries["pb1"] = map[string][2]string{"p1": {"Profile Title", "Profile Text"}}

	if _, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{EntryID: entry.ID}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("missing book scope err = %v", err)
	}
	if _, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{EntryID: entry.ID, LorebookID: book.ID, BookScope: "bogus"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("bad scope err = %v", err)
	}
	if _, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{EntryID: entry.ID, BookScope: "chat"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("missing lorebook err = %v", err)
	}
	if _, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{EntryID: "missing", LorebookID: book.ID, BookScope: "chat"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("missing entry err = %v", err)
	}
	chatNote, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{
		EntryID: entry.ID, LorebookID: book.ID, BookScope: "chat", Title: "ignored", Text: "ignored", Comment: "chat ref",
	})
	if err != nil {
		t.Fatalf("attach chat: %v", err)
	}
	if chatNote.Title != "E1" || chatNote.Text != "Entry text" || !chatNote.Enabled || chatNote.BookScope != "chat" || chatNote.Revision != 1 {
		t.Fatalf("chat attach note = %+v", chatNote)
	}
	if _, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{EntryID: entry.ID, LorebookID: book.ID, BookScope: "chat"}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("duplicate attach err = %v", err)
	}

	profileNote, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{
		EntryID: "p1", LorebookID: "pb1", BookScope: "profile", Comment: "profile ref",
	})
	if err != nil {
		t.Fatalf("attach profile: %v", err)
	}
	if profileNote.Title != "Profile Title" || profileNote.Text != "Profile Text" || profileNote.BookScope != "profile" || profileNote.Position != 1 {
		t.Fatalf("profile attach note = %+v", profileNote)
	}
	if _, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{EntryID: "missing", LorebookID: "pb1", BookScope: "profile"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("missing profile entry err = %v", err)
	}
	if _, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{EntryID: "p1", LorebookID: "pb1", BookScope: "profile"}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("duplicate profile attach err = %v", err)
	}

	// Deleting the chat entry leaves the note listed as a missing reference.
	if err := env.mgr.DeleteLorebookEntry(ctx, chat.ID, book.ID, entry.ID, 1); err != nil {
		t.Fatal(err)
	}
	notes, _ := env.mgr.ListStarred(ctx, chat.ID)
	if len(notes) != 2 || notes[0].ID != chatNote.ID || notes[0].Title != "" || notes[0].Text != "" || !notes[0].Missing ||
		notes[1].ID != profileNote.ID || notes[1].Title != "Profile Title" || notes[1].Missing {
		t.Fatalf("notes after entry delete = %+v", notes)
	}
}

func TestStarredPatchDeleteAndReorder(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Patch"})
	book := env.appendLorebook(t, chat.ID, "Book")
	existingEntry, err := env.mgr.CreateLorebookEntry(ctx, chat.ID, book.ID, LorebookEntryInput{
		Key: "Existing", Position: 0, Spec: json.RawMessage(`{"description":"Existing text"}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	quick, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{Title: "Note", Text: "Body", Comment: "c"})
	if err != nil {
		t.Fatal(err)
	}
	attach, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{EntryID: existingEntry.ID, LorebookID: book.ID, BookScope: "chat"})
	if err != nil {
		t.Fatal(err)
	}
	env.profileEntries["pb"] = map[string][2]string{"pe": {"PT", "PText"}}
	prof, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{EntryID: "pe", LorebookID: "pb", BookScope: "profile"})
	if err != nil {
		t.Fatal(err)
	}

	// Comment/position patch with CAS.
	if _, err := env.mgr.PatchStarred(ctx, chat.ID, quick.ID, 9, StarredPatch{Comment: strPtr("x")}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("PatchStarred stale err = %v", err)
	} else {
		ae, _ := apperr.From(err)
		cur, ok := ae.Details["current"].(StarredNote)
		if !ok || cur.ID != quick.ID || cur.Revision != 1 || cur.Title != "Note" {
			t.Fatalf("conflict current = %#v", ae.Details["current"])
		}
	}
	neg := -3
	if _, err := env.mgr.PatchStarred(ctx, chat.ID, quick.ID, 1, StarredPatch{Position: &neg}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("negative position patch err = %v", err)
	}
	env.clock.Advance(time.Millisecond)
	patched, err := env.mgr.PatchStarred(ctx, chat.ID, quick.ID, 1, StarredPatch{Comment: strPtr("updated"), Position: intPtr(9)})
	if err != nil {
		t.Fatalf("PatchStarred comment/position: %v", err)
	}
	if patched.Comment != "updated" || patched.Position != 9 || patched.Revision != 2 || patched.UpdatedAt != env.nowMs() ||
		patched.Title != "Note" || patched.Text != "Body" {
		t.Fatalf("patched = %+v", patched)
	}

	// Title/Text patch updates the underlying chat entry and rejects duplicate
	// keys/blanks/profile scope/missing entries.
	dupEntry, err := env.mgr.CreateLorebookEntry(ctx, chat.ID, quick.LorebookID, LorebookEntryInput{
		Key: "Taken", Position: 5, Spec: json.RawMessage(`{"description":"taken"}`),
	})
	if err != nil {
		t.Fatalf("create duplicate title entry: %v", err)
	}
	if _, err := env.mgr.PatchStarred(ctx, chat.ID, quick.ID, 2, StarredPatch{Title: strPtr("Taken")}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("duplicate title patch err = %v", err)
	}
	if err := env.mgr.DeleteLorebookEntry(ctx, chat.ID, quick.LorebookID, dupEntry.ID, 1); err != nil {
		t.Fatalf("delete dup entry: %v", err)
	}
	if _, err := env.mgr.PatchStarred(ctx, chat.ID, quick.ID, 2, StarredPatch{Title: strPtr("  ")}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("blank title patch err = %v", err)
	}
	if _, err := env.mgr.PatchStarred(ctx, chat.ID, quick.ID, 2, StarredPatch{Text: strPtr("  ")}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("blank text patch err = %v", err)
	}
	if _, err := env.mgr.PatchStarred(ctx, chat.ID, prof.ID, 1, StarredPatch{Title: strPtr("X")}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("profile title patch err = %v", err)
	}
	if _, err := env.mgr.PatchStarred(ctx, chat.ID, prof.ID, 1, StarredPatch{Text: strPtr("X")}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("profile text patch err = %v", err)
	}
	ch, unsub := env.subscribeChanges()
	defer unsub()
	env.clock.Advance(time.Millisecond)
	renamed, err := env.mgr.PatchStarred(ctx, chat.ID, quick.ID, 2, StarredPatch{Title: strPtr("NewNote"), Text: strPtr("NewBody")})
	if err != nil {
		t.Fatalf("PatchStarred title/text: %v", err)
	}
	if renamed.Title != "NewNote" || renamed.Text != "NewBody" || renamed.Revision != 3 {
		t.Fatalf("renamed note = %+v", renamed)
	}
	_, bookEntries, _ := env.mgr.GetLorebook(ctx, chat.ID, quick.LorebookID)
	if len(bookEntries) != 1 {
		t.Fatalf("notes entries = %d", len(bookEntries))
	}
	var updatedEntry ChatLorebookEntry
	for _, e := range bookEntries {
		if e.ID == quick.EntryID {
			updatedEntry = e
		}
	}
	if updatedEntry.Key != "NewNote" || updatedEntry.Revision != 2 {
		t.Fatalf("underlying entry = %+v", updatedEntry)
	}
	var spec lore.Spec
	if err := json.Unmarshal(updatedEntry.Spec, &spec); err != nil || spec.Description != "NewBody" ||
		spec.Transient == nil || !*spec.Transient || spec.IgnoreBudget == nil || !*spec.IgnoreBudget {
		t.Fatalf("underlying spec = %+v, err %v", spec, err)
	}
	changes := drainChanges(ch)
	if len(changes) != 1 || changes[0].Kind != scroll.ChangeLorebook || changes[0].Action != scroll.LorebookUpdated || changes[0].RefID != quick.EntryID {
		t.Fatalf("patch title changes = %+v", changes)
	}

	// Enabled patch keeps chat entry spec synced; profile enabled updates only
	// the note.
	disabled := false
	env.clock.Advance(time.Millisecond)
	patched, err = env.mgr.PatchStarred(ctx, chat.ID, quick.ID, 3, StarredPatch{Enabled: &disabled})
	if err != nil {
		t.Fatalf("PatchStarred enabled false: %v", err)
	}
	if patched.Enabled || patched.Revision != 4 {
		t.Fatalf("disabled note = %+v", patched)
	}
	_, bookEntries, _ = env.mgr.GetLorebook(ctx, chat.ID, quick.LorebookID)
	for _, e := range bookEntries {
		if e.ID == quick.EntryID {
			var es lore.Spec
			if err := json.Unmarshal(e.Spec, &es); err != nil || es.Enabled == nil || *es.Enabled {
				t.Fatalf("entry enabled after note disable = %+v err %v", es, err)
			}
			if e.Revision != 3 {
				t.Fatalf("entry revision = %d, want 3", e.Revision)
			}
		}
	}
	profPatched, err := env.mgr.PatchStarred(ctx, chat.ID, prof.ID, 1, StarredPatch{Enabled: &disabled})
	if err != nil {
		t.Fatalf("PatchStarred profile enabled: %v", err)
	}
	if profPatched.Enabled || profPatched.Revision != 2 || profPatched.Title != "PT" {
		t.Fatalf("profile patched = %+v", profPatched)
	}
	// Missing entry resolves Missing and is remove-only: any patch rejects
	// validation while delete remains available.
	if err := env.mgr.DeleteLorebookEntry(ctx, chat.ID, attach.LorebookID, attach.EntryID, 1); err != nil {
		t.Fatal(err)
	}
	missingNotes, _ := env.mgr.ListStarred(ctx, chat.ID)
	foundMissing := false
	for _, n := range missingNotes {
		if n.ID == attach.ID {
			foundMissing = true
			if !n.Missing || n.Title != "" || n.Text != "" {
				t.Fatalf("missing note = %+v, want missing with empty title/text", n)
			}
		} else if n.Missing {
			t.Fatalf("present note marked missing: %+v", n)
		}
	}
	if !foundMissing {
		t.Fatalf("missing note not listed: %+v", missingNotes)
	}
	if _, err := env.mgr.PatchStarred(ctx, chat.ID, attach.ID, 1, StarredPatch{Title: strPtr("X")}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("patch missing entry title err = %v", err)
	}
	if _, err := env.mgr.PatchStarred(ctx, chat.ID, attach.ID, 1, StarredPatch{Enabled: &disabled}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("patch missing entry enabled err = %v", err)
	}
	if _, err := env.mgr.PatchStarred(ctx, chat.ID, attach.ID, 1, StarredPatch{Comment: strPtr("x")}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("patch missing entry comment err = %v", err)
	}

	// Delete removes only the reference row and publishes Deleted.
	drainChanges(ch)
	if err := env.mgr.DeleteStarred(ctx, chat.ID, attach.ID, 99); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("DeleteStarred stale err = %v", err)
	}
	if err := env.mgr.DeleteStarred(ctx, chat.ID, attach.ID, 1); err != nil {
		t.Fatalf("DeleteStarred: %v", err)
	}
	changes = drainChanges(ch)
	if len(changes) != 1 || changes[0].Action != scroll.LorebookDeleted || changes[0].RefID != attach.EntryID {
		t.Fatalf("delete starred changes = %+v", changes)
	}
	notes, _ := env.mgr.ListStarred(ctx, chat.ID)
	if len(notes) != 2 {
		t.Fatalf("notes after delete = %+v", notes)
	}
	for _, n := range notes {
		if n.ID == attach.ID {
			t.Fatal("deleted note still listed")
		}
	}

	// Reorder: listed first in order, unlisted preserve prior order; changed
	// rows bump revisions/positions and publish Updated for changed entries.
	// Current order: quick (pos 9), prof (pos 2? created positions were 0,1,2
	// then quick moved to 9 -> list order prof(2), quick(9)).
	notes, _ = env.mgr.ListStarred(ctx, chat.ID)
	if len(notes) != 2 {
		t.Fatalf("notes before reorder = %+v", notes)
	}
	var noteA, noteB StarredNote
	for _, n := range notes {
		if n.ID == quick.ID {
			noteA = n
		} else {
			noteB = n
		}
	}
	// Currently noteB before noteA by position; reorder [noteA, noteB] changes both.
	env.clock.Advance(time.Millisecond)
	drainChanges(ch)
	reordered, err := env.mgr.ReorderStarred(ctx, chat.ID, []string{noteA.ID, noteB.ID})
	if err != nil {
		t.Fatalf("ReorderStarred: %v", err)
	}
	if len(reordered) != 2 || reordered[0].ID != noteA.ID || reordered[1].ID != noteB.ID ||
		reordered[0].Position != 0 || reordered[1].Position != 1 {
		t.Fatalf("reorder result unexpected: %+v", reordered)
	}
	changes = drainChanges(ch)
	if len(changes) != 2 {
		t.Fatalf("reorder changes = %+v, want 2 updated", changes)
	}
	for _, c := range changes {
		if c.Kind != scroll.ChangeLorebook || c.Action != scroll.LorebookUpdated {
			t.Fatalf("reorder change = %+v", c)
		}
	}
	// Reorder validations.
	if _, err := env.mgr.ReorderStarred(ctx, chat.ID, []string{noteA.ID, noteA.ID}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("duplicate reorder id err = %v", err)
	}
	if _, err := env.mgr.ReorderStarred(ctx, chat.ID, []string{"unknown"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown reorder id err = %v", err)
	}
	if _, err := env.mgr.ReorderStarred(ctx, chat.ID, []string{" "}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("blank reorder id err = %v", err)
	}
	// Same order in place bumps nothing.
	drainChanges(ch)
	same, err := env.mgr.ReorderStarred(ctx, chat.ID, []string{noteA.ID, noteB.ID})
	if err != nil {
		t.Fatalf("ReorderStarred same: %v", err)
	}
	if len(same) != 2 || len(drainChanges(ch)) != 0 {
		t.Fatalf("same-order reorder published changes: %+v", same)
	}
	_ = strings.TrimSpace
}

// Starring is a link: neither the star nor its removal touches the entry.
func TestStarThenUnstarLeavesEntryUnchanged(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Star"})
	book := env.appendLorebook(t, chat.ID, "Places")
	before, err := env.mgr.CreateLorebookEntry(ctx, chat.ID, book.ID, LorebookEntryInput{
		Key: "Harbour", Position: 0,
		Spec: json.RawMessage(`{"enabled":false,"description":"Fog.","transient":false,"ignore_budget":false,"priority":7,"match":{"keyword":{"list":["harbour"]}}}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	env.clock.Advance(time.Millisecond)
	note, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{EntryID: before.ID, LorebookID: book.ID, BookScope: "chat"})
	if err != nil {
		t.Fatalf("star: %v", err)
	}
	if note.Enabled {
		t.Fatal("the note of a disabled entry reads enabled")
	}
	if err := env.mgr.DeleteStarred(ctx, chat.ID, note.ID, note.Revision); err != nil {
		t.Fatalf("unstar: %v", err)
	}
	_, entries, err := env.mgr.GetLorebook(ctx, chat.ID, book.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || !reflect.DeepEqual(entries[0], before) {
		t.Fatalf("entry after star and unstar = %+v, want %+v", entries, before)
	}
}

// A quick note lives nowhere else, so deleting it deletes its entry.
func TestDeletingQuickNoteDeletesItsEntry(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Quick"})
	note, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{Title: "Weather", Text: "It rains."})
	if err != nil {
		t.Fatal(err)
	}
	if err := env.mgr.DeleteStarred(ctx, chat.ID, note.ID, note.Revision); err != nil {
		t.Fatal(err)
	}
	if _, entries, err := env.mgr.GetLorebook(ctx, chat.ID, note.LorebookID); err != nil || len(entries) != 0 {
		t.Fatalf("notes entries = %+v err=%v, want none", entries, err)
	}
}

func TestStarredQuickNotesNoCapAndMoveToLorebook(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "ManyNotes"})
	bookID := ""
	entryID := ""
	// No arbitrary cap: quick-create many notes into the same Notes book.
	for i := 0; i < 64; i++ {
		note, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{
			Title: "Note" + strings.Repeat("x", i%3) + "-" + strings.Repeat("y", i),
			Text:  "Body " + strings.Repeat("z", i+1),
		})
		if err != nil {
			t.Fatalf("quick note %d: %v", i, err)
		}
		if note.Missing || note.BookScope != "chat" {
			t.Fatalf("quick note %d = %+v", i, note)
		}
		if bookID == "" {
			bookID = note.LorebookID
			entryID = note.EntryID
		}
	}
	book, entries, err := env.mgr.GetLorebook(ctx, chat.ID, bookID)
	if err != nil || book.Name != NotesBookName || len(entries) != 64 {
		t.Fatalf("notes book = %+v entries=%d err=%v", book, len(entries), err)
	}
	notes, err := env.mgr.ListStarred(ctx, chat.ID)
	if err != nil || len(notes) != 64 {
		t.Fatalf("starred count = %d err=%v", len(notes), err)
	}
	var first StarredNote
	for _, n := range notes {
		if n.EntryID == entryID {
			first = n
		}
	}
	if first.ID == "" {
		t.Fatalf("first note not found in %+v", notes)
	}

	ch, unsub := env.subscribeChanges()
	defer unsub()
	// Moving to a lorebook clears the transient/ignore_budget overrides so the
	// quick note becomes normal lore while keeping its key/text/enabled state.
	home := env.appendLorebook(t, chat.ID, "World")
	drainChanges(ch)
	promoted, err := env.mgr.PatchStarred(ctx, chat.ID, first.ID, first.Revision, StarredPatch{ToLorebook: home.ID})
	if err != nil {
		t.Fatalf("PatchStarred promote: %v", err)
	}
	if promoted.LorebookID != home.ID || promoted.Missing || promoted.Revision != first.Revision+1 || promoted.Title != first.Title || promoted.Text != first.Text {
		t.Fatalf("promoted note = %+v", promoted)
	}
	changes := drainChanges(ch)
	if len(changes) != 1 || changes[0].Kind != scroll.ChangeLorebook ||
		changes[0].Action != scroll.LorebookUpdated || changes[0].RefID != first.EntryID {
		t.Fatalf("promote changes = %+v", changes)
	}
	_, entriesAfter, err := env.mgr.GetLorebook(ctx, chat.ID, home.ID)
	if err != nil {
		t.Fatalf("GetLorebook after promote: %v", err)
	}
	var entry ChatLorebookEntry
	for _, e := range entriesAfter {
		if e.ID == first.EntryID {
			entry = e
		}
	}
	if entry.ID == "" {
		t.Fatalf("promoted entry missing from %+v", entriesAfter)
	}
	var spec lore.Spec
	if err := json.Unmarshal(entry.Spec, &spec); err != nil {
		t.Fatalf("decode promoted spec: %v", err)
	}
	if spec.Transient != nil || spec.IgnoreBudget != nil {
		t.Fatalf("promoted spec kept transient/ignore-budget overrides: %+v", spec)
	}
	normalized, err := lore.Normalize("Promoted", spec)
	if err != nil || normalized.Transient || normalized.IgnoreBudget {
		t.Fatalf("promoted spec normalized = %+v err=%v", normalized, err)
	}
	if spec.Description != first.Text || spec.Enabled == nil || !*spec.Enabled {
		t.Fatalf("promoted spec content = %+v", spec)
	}
	// It is an ordinary starred entry now, not a quick note.
	if _, err := env.mgr.PatchStarred(ctx, chat.ID, first.ID, promoted.Revision, StarredPatch{ToLorebook: home.ID}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("second move err = %v, want validation", err)
	}
	drainChanges(ch)

	// Profile pins reference library entries and cannot be promoted.
	env.profileEntries["pb"] = map[string][2]string{"pe": {"PT", "PText"}}
	prof, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{EntryID: "pe", LorebookID: "pb", BookScope: "profile"})
	if err != nil {
		t.Fatalf("profile attach: %v", err)
	}
	if _, err := env.mgr.PatchStarred(ctx, chat.ID, prof.ID, prof.Revision, StarredPatch{ToLorebook: home.ID}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("profile promote err = %v, want validation", err)
	}
}

func strPtr(s string) *string { return &s }
func intPtr(v int) *int       { return &v }

// A client names the note it creates, so one sent twice stays one note; a note
// without a title gets a free one.
func TestQuickNoteClientIDAndDefaultTitle(t *testing.T) {
	ctx := context.Background()
	env := newChatEnv(t)
	chat := env.createChat(CreateInput{Name: "Notes"})
	first, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{ID: "client-note-1", Text: "one"})
	if err != nil || first.ID != "client-note-1" || first.Title != "Note" {
		t.Fatalf("first = %+v, %v", first, err)
	}
	second, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{ID: "client-note-2", Text: "two"})
	if err != nil || second.Title != "Note 2" {
		t.Fatalf("second = %+v, %v", second, err)
	}
	_, err = env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{ID: "client-note-1", Text: "again"})
	if !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("resent create = %v, want conflict", err)
	}
	if notes, err := env.mgr.ListStarred(ctx, chat.ID); err != nil || len(notes) != 2 || notes[0].Text != "one" {
		t.Fatalf("notes after resend = %+v, %v", notes, err)
	}
	if _, err := env.mgr.CreateStarred(ctx, chat.ID, StarredCreateInput{ID: "no", Text: "x"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("short id = %v", err)
	}
}
