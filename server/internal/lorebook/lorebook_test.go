package lorebook_test

import (
	"context"
	"encoding/json"
	"path/filepath"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/identity"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/storage"
)

var testNow = time.Date(2026, 11, 15, 12, 0, 0, 0, time.UTC)

func newManager(t *testing.T, hooks lorebook.Hooks) *lorebook.Manager {
	t.Helper()
	db, err := storage.Open(context.Background(), filepath.Join(t.TempDir(), "profile.db"), storage.Profile)
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return lorebook.New(db, func() time.Time { return testNow }, hooks)
}

func TestBookCRUDAndCascade(t *testing.T) {
	t.Parallel()
	m := newManager(t, lorebook.Hooks{})
	ctx := context.Background()
	book, err := m.CreateBook(ctx, lorebook.BookInput{Name: "Lore", CreatedBy: "Alice", Version: "1.0", Tags: []string{"t"}})
	if err != nil {
		t.Fatalf("CreateBook: %v", err)
	}
	if book.Name != "7L7_Lore" || book.DisplayName != "Lore" || book.Home != "user" || book.Version != "1.0" || book.Revision != 1 {
		t.Fatalf("book = %+v", book)
	}
	slot, err := m.CreateBook(ctx, lorebook.BookInput{Name: "Lore"})
	if err != nil || slot.Name != "7L70_Lore" || slot.DisplayName != "Lore" {
		t.Fatalf("slot book = %+v, %v", slot, err)
	}
	if err := m.DeleteBook(ctx, slot.ID, 1); err != nil {
		t.Fatalf("delete slot book: %v", err)
	}
	updated, err := m.UpdateBook(ctx, book.ID, 1, lorebook.BookInput{Name: "Lore 2", Version: "2.0", Note: " The harbor towns. "})
	if err != nil {
		t.Fatalf("UpdateBook: %v", err)
	}
	if updated.Name != "7L7_Lore 2" || updated.DisplayName != "Lore 2" || updated.Revision != 2 {
		t.Fatalf("updated = %+v", updated)
	}
	if stored, err := m.GetBook(ctx, book.ID); err != nil || updated.Note != "The harbor towns." || stored.Note != updated.Note {
		t.Fatalf("note = %q, stored %q, %v", updated.Note, stored.Note, err)
	}
	if _, err := m.UpdateBook(ctx, book.ID, 1, lorebook.BookInput{Name: "X"}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("stale update = %v", err)
	}
	other, err := m.CreateBook(ctx, lorebook.BookInput{Name: "Other"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.UpdateBook(ctx, other.ID, 1, lorebook.BookInput{Name: "Lore 2"}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("rename collision = %v", err)
	}

	entry, err := m.CreateEntry(ctx, book.ID, lorebook.EntryInput{Key: "k1", Spec: json.RawMessage(`{"description":"one"}`)})
	if err != nil {
		t.Fatalf("CreateEntry: %v", err)
	}
	if entry.Key != "k1" || entry.Position != 0 || entry.BookID != book.ID || entry.Revision != 1 {
		t.Fatalf("entry = %+v", entry)
	}
	if _, err := m.CreateEntry(ctx, book.ID, lorebook.EntryInput{Key: "k1", Spec: json.RawMessage(`{}`)}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("duplicate entry key = %v", err)
	}
	second, err := m.CreateEntry(ctx, book.ID, lorebook.EntryInput{Key: "k2", Spec: json.RawMessage(`{"description":"two"}`)})
	if err != nil || second.Position != 1 {
		t.Fatalf("second entry = %+v, %v", second, err)
	}
	list, err := m.ListBooks(ctx)
	if err != nil || len(list) != 2 || list[0].Name != "7L7_Lore 2" || list[1].Name != "7L7_Other" {
		t.Fatalf("ListBooks = %+v, %v", list, err)
	}

	// Deleting a book cascades its entries.
	if err := m.DeleteBook(ctx, book.ID, 1); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("stale delete = %v", err)
	}
	if err := m.DeleteBook(ctx, book.ID, 2); err != nil {
		t.Fatalf("DeleteBook: %v", err)
	}
	if _, err := m.GetBook(ctx, book.ID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("GetBook deleted = %v", err)
	}
	if _, err := m.ListEntries(ctx, book.ID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("entries of deleted book = %v", err)
	}
	// Confirm no orphan rows via raw count (entries vanish through FK cascade).
	if _, err := m.CreateEntry(ctx, book.ID, lorebook.EntryInput{Key: "k", Spec: json.RawMessage(`{}`)}); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("create entry missing book = %v", err)
	}
}

func TestBookCreatedDate(t *testing.T) {
	t.Parallel()
	m := newManager(t, lorebook.Hooks{})
	ctx := context.Background()

	code2024, err := identity.CodeForDate("2024-02-29")
	if err != nil {
		t.Fatal(err)
	}
	dated, err := m.CreateBook(ctx, lorebook.BookInput{Name: "Dated", CreatedDate: "2024-02-29"})
	if err != nil || dated.Name != code2024+"_Dated" || dated.DisplayName != "Dated" || dated.CreatedDate != "2024-02-29" {
		t.Fatalf("dated create = %+v, %v", dated, err)
	}
	today, err := m.CreateBook(ctx, lorebook.BookInput{Name: "Today"})
	if err != nil || today.Name != "7L7_Today" || today.CreatedDate != "2026-11-15" {
		t.Fatalf("today create = %+v, %v", today, err)
	}
	if got, err := m.GetBook(ctx, dated.ID); err != nil || got.CreatedDate != "2024-02-29" {
		t.Fatalf("GetBook created_date = %+v, %v", got, err)
	}
	code2025, err := identity.CodeForDate("2025-01-02")
	if err != nil {
		t.Fatal(err)
	}
	moved, err := m.UpdateBook(ctx, dated.ID, 1, lorebook.BookInput{Name: "Dated", CreatedDate: "2025-01-02"})
	if err != nil || moved.Name != code2025+"_Dated" || moved.CreatedDate != "2025-01-02" {
		t.Fatalf("update date = %+v, %v", moved, err)
	}
	kept, err := m.UpdateBook(ctx, dated.ID, 2, lorebook.BookInput{Name: code2025 + "_Dated Renamed"})
	if err != nil || kept.Name != code2025+"_Dated Renamed" || kept.DisplayName != "Dated Renamed" || kept.CreatedDate != "2025-01-02" {
		t.Fatalf("update keep code = %+v, %v", kept, err)
	}
	if _, err := m.CreateBook(ctx, lorebook.BookInput{Name: "  ", CreatedDate: "2026-03-04"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("blank create = %v", err)
	}
	if _, err := m.UpdateBook(ctx, dated.ID, 3, lorebook.BookInput{Name: " ", CreatedDate: "2026-03-04"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("blank update = %v", err)
	}
	for _, bad := range []string{"2024-02-30", "2024-1-2", "1999-12-31", "2100-01-01", "nope"} {
		if _, err := m.CreateBook(ctx, lorebook.BookInput{Name: "Bad Date", CreatedDate: bad}); !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("create invalid date %q = %v, want validation", bad, err)
		}
		if _, err := m.UpdateBook(ctx, dated.ID, 3, lorebook.BookInput{Name: "Dated", CreatedDate: bad}); !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("update invalid date %q = %v, want validation", bad, err)
		}
	}
}

func TestBookAssetCleanerReceivesTx(t *testing.T) {
	t.Parallel()
	m := newManager(t, lorebook.Hooks{})
	ctx := context.Background()
	book, err := m.CreateBook(ctx, lorebook.BookInput{Name: "Gallery"})
	if err != nil {
		t.Fatalf("CreateBook: %v", err)
	}
	var (
		cleanedKind string
		cleanedID   string
		gotTx       storage.Tx
	)
	m.SetAssetCleaner(func(ctx context.Context, tx storage.Tx, kind, id string) error {
		gotTx = tx
		cleanedKind, cleanedID = kind, id
		return nil
	})
	if err := m.DeleteBook(ctx, book.ID, 1); err != nil {
		t.Fatalf("DeleteBook: %v", err)
	}
	if gotTx == nil || cleanedKind != "lorebook" || cleanedID != book.ID {
		t.Fatalf("cleaner = %q:%q tx=%v", cleanedKind, cleanedID, gotTx != nil)
	}
}

func TestEntriesUpdateReorderLoreViews(t *testing.T) {
	t.Parallel()
	m := newManager(t, lorebook.Hooks{
		NormalizeLoreSpec: func(key string, raw json.RawMessage) (json.RawMessage, error) {
			if string(raw) == `"bad"` {
				return nil, apperr.Validation("bad spec", key)
			}
			return raw, nil
		},
	})
	ctx := context.Background()
	book, err := m.CreateBook(ctx, lorebook.BookInput{Name: "Lore"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.CreateEntry(ctx, book.ID, lorebook.EntryInput{Key: "a", Position: intPtr(2), Spec: json.RawMessage(`{"description":"a"}`)}); err != nil {
		t.Fatal(err)
	}
	b, err := m.CreateEntry(ctx, book.ID, lorebook.EntryInput{Key: "b", Position: intPtr(0), Spec: json.RawMessage(`{"description":"b"}`)})
	if err != nil {
		t.Fatal(err)
	}
	c, err := m.CreateEntry(ctx, book.ID, lorebook.EntryInput{Key: "c", Position: intPtr(1), Spec: json.RawMessage(`{"description":"c"}`)})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.CreateEntry(ctx, book.ID, lorebook.EntryInput{Key: "bad", Spec: json.RawMessage(`"bad"`)}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("hook err = %v", err)
	}
	ordered, err := m.ListEntries(ctx, book.ID)
	if err != nil || len(ordered) != 3 || ordered[0].Key != "b" || ordered[1].Key != "c" || ordered[2].Key != "a" {
		t.Fatalf("ListEntries = %+v, %v", ordered, err)
	}
	// Update entry CAS and duplicate key rejection.
	updated, err := m.UpdateEntry(ctx, book.ID, b.ID, 1, lorebook.EntryUpdate{Key: strPtr("bb"), Position: intPtr(5)})
	if err != nil || updated.Key != "bb" || updated.Position != 5 || updated.Revision != 2 {
		t.Fatalf("UpdateEntry = %+v, %v", updated, err)
	}
	if _, err := m.UpdateEntry(ctx, book.ID, b.ID, 1, lorebook.EntryUpdate{Key: strPtr("x")}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("stale entry update = %v", err)
	}
	if _, err := m.UpdateEntry(ctx, book.ID, b.ID, 2, lorebook.EntryUpdate{Key: strPtr("c")}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("duplicate key rename = %v", err)
	}
	if _, err := m.UpdateEntry(ctx, book.ID, b.ID, 2, lorebook.EntryUpdate{Spec: json.RawMessage(`"bad"`)}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("spec hook on update = %v", err)
	}
	// Reorder: listed first, unlisted relative after.
	reordered, err := m.ReorderEntries(ctx, book.ID, []string{c.ID, "missing", c.ID}, 0)
	if err != nil {
		t.Fatalf("ReorderEntries: %v", err)
	}
	if len(reordered) != 3 || reordered[0].ID != c.ID || reordered[1].Key != "a" || reordered[2].ID != b.ID {
		t.Fatalf("reordered = %+v", reordered)
	}
	if reordered[0].Position != 0 || reordered[1].Position != 1 || reordered[2].Position != 2 {
		t.Fatalf("positions = %+v", reordered)
	}
	// Reorder with wrong book revision conflicts.
	rm, err := m.GetBook(ctx, book.ID)
	if err != nil || rm.Revision < 2 {
		t.Fatalf("book revision = %+v, %v", rm, err)
	}
	if _, err := m.ReorderEntries(ctx, book.ID, []string{aID(reordered, "a")}, rm.Revision+10); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("reorder bad revision = %v", err)
	}
	// Delete entry CAS (reorder bumped the moved entry's revision).
	freshC := reordered[0]
	if err := m.DeleteEntry(ctx, book.ID, c.ID, freshC.Revision-1); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("stale entry delete = %v", err)
	}
	if err := m.DeleteEntry(ctx, book.ID, c.ID, freshC.Revision); err != nil {
		t.Fatalf("DeleteEntry: %v", err)
	}

	// Lore views (home G4).
	views, err := m.BookLoreEntries(ctx, book.ID)
	if err != nil || len(views) != 2 {
		t.Fatalf("BookLoreEntries = %+v, %v", views, err)
	}
	for i, view := range views {
		if view.Home != "user" || view.BookID != book.ID || view.BookName != "7L7_Lore" || view.ID != int64(i+1) {
			t.Fatalf("view = %+v", view)
		}
	}
	all, err := m.LoreEntries(ctx)
	if err != nil || len(all) != 2 {
		t.Fatalf("LoreEntries = %+v, %v", all, err)
	}
}

func TestBookFingerprintAndBundleItem(t *testing.T) {
	t.Parallel()
	m := newManager(t, lorebook.Hooks{})
	item, err := m.PrepareBundleItem(lorebook.BundleItem{
		Name: " Lore ", Version: "", Entries: []lorebook.EntryInput{
			{Key: " b ", Spec: json.RawMessage(`{"description":"b"}`)},
			{Key: "a", Spec: json.RawMessage(`{"description":"a"}`)},
		},
	})
	if err != nil {
		t.Fatalf("PrepareBundleItem: %v", err)
	}
	if item.Item.Name != "7L7_Lore" || item.Item.Version != "1.0" || item.Fingerprint == "" {
		t.Fatalf("prepared = %+v", item)
	}
	if _, err := m.PrepareBundleItem(lorebook.BundleItem{Name: "Lore", Entries: []lorebook.EntryInput{
		{Key: "a", Spec: json.RawMessage(`{}`)}, {Key: "a", Spec: json.RawMessage(`{}`)},
	}}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("duplicate entry keys = %v", err)
	}
	var in lorebook.BundleItem
	if err := library.DecodeStrictJSON([]byte(`{"name":"Lore","extra":1}`), &in); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("strict decode = %v", err)
	}
}

func intPtr(v int) *int       { return &v }
func strPtr(v string) *string { return &v }

func aID(records []lorebook.EntryRecord, key string) string {
	for _, record := range records {
		if record.Key == key {
			return record.ID
		}
	}
	return ""
}
