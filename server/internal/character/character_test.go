package character_test

import (
	"context"
	"encoding/json"
	"path/filepath"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/identity"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/storage"
)

var testNow = time.Date(2026, 11, 15, 12, 0, 0, 0, time.UTC)

func newManager(t *testing.T, hooks character.Hooks) *character.Manager {
	t.Helper()
	db, err := storage.Open(context.Background(), filepath.Join(t.TempDir(), "profile.db"), storage.Profile)
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return character.New(db, func() time.Time { return testNow }, hooks)
}

func TestCharacterCRUDAndIdentity(t *testing.T) {
	t.Parallel()
	m := newManager(t, character.Hooks{})
	ctx := context.Background()

	sheet, err := m.Create(ctx, character.SheetInput{
		Name: "Mira", CreatedBy: "Alice", Version: "1.0", Tags: []string{"scout"}, Persona: true,
		Data: character.SheetData{
			Note:        "Scout of the north road.",
			Description: character.Entry{Spec: lore.Spec{Description: "A scout."}},
			Notes:       character.Entry{Spec: lore.Spec{Description: "Quiet."}},
			Entries:     []character.LoreEntry{{Key: "gear", Position: 0, Spec: json.RawMessage(`{"description":"bow"}`)}},
			Personality: "calm",
			Example:     "hello",
		},
	})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if sheet.Name != "7L7_Mira" || sheet.DisplayName != "Mira" || !sheet.Persona || sheet.Fingerprint == "" {
		t.Fatalf("created = %+v", sheet)
	}
	if sheet.Data.Entries[0].Key != "gear" || sheet.Data.Description.Description != "A scout." ||
		sheet.Data.Personality != "calm" || sheet.Data.Example != "hello" {
		t.Fatalf("data = %+v", sheet.Data)
	}
	if stored, err := m.Get(ctx, sheet.ID); err != nil || stored.Data.Note != "Scout of the north road." {
		t.Fatalf("stored note = %q, %v", stored.Data.Note, err)
	}
	// Variant defaults materialize at write.
	if sheet.Data.Description.Enabled == nil || !*sheet.Data.Description.Enabled ||
		sheet.Data.Description.Transient == nil || *sheet.Data.Description.Transient ||
		sheet.Data.Description.IgnoreBudget == nil || *sheet.Data.Description.IgnoreBudget ||
		len(sheet.Data.Description.Surfaces) != 2 || sheet.Data.Description.Surfaces[0] != "user" ||
		sheet.Data.Description.Surfaces[1] != "party" || sheet.Data.Description.TurnType != lore.TurnAny {
		t.Fatalf("description variant defaults = %+v", sheet.Data.Description)
	}
	notes := sheet.Data.Notes
	if notes.Transient == nil || !*notes.Transient || notes.IgnoreBudget == nil || *notes.IgnoreBudget ||
		len(notes.Surfaces) != 1 || notes.Surfaces[0] != "user" ||
		notes.Scope.ActiveParty == nil || *notes.Scope.ActiveParty ||
		notes.Match == nil || notes.Match.Keyword == nil ||
		len(notes.Match.Keyword.List) != 1 || notes.Match.Keyword.List[0] != "{{self}}" ||
		notes.Match.Keyword.Fuzzy == nil || !*notes.Match.Keyword.Fuzzy || notes.TurnType != lore.TurnAny {
		t.Fatalf("notes variant defaults = %+v", notes)
	}
	// Second same-day create gets a slot.
	second, err := m.Create(ctx, character.SheetInput{Name: "Mira"})
	if err != nil || second.Name != "7L70_Mira" {
		t.Fatalf("second = %+v, %v", second, err)
	}
	// Update keeps stored code, CAS conflict returns current.
	updated, err := m.Update(ctx, sheet.ID, 1, character.SheetInput{
		Name: "Mira Prime", CreatedBy: "Alice", Version: "1.1", Tags: []string{"lead"}, Persona: true,
		Data: character.SheetData{Description: character.Entry{Spec: lore.Spec{Description: "Updated."}}},
	})
	if err != nil {
		t.Fatalf("Update: %v", err)
	}
	if updated.Name != "7L7_Mira Prime" || updated.Revision != 2 {
		t.Fatalf("updated = %+v", updated)
	}
	if _, err := m.Update(ctx, sheet.ID, 1, character.SheetInput{Name: "X"}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("stale update = %v", err)
	}
	third, err := m.Create(ctx, character.SheetInput{Name: "Other"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.Update(ctx, third.ID, 1, character.SheetInput{Name: "Mira Prime"}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("rename collision = %v", err)
	}
	list, err := m.List(ctx)
	if err != nil || len(list) != 3 || list[0].Name != "7L70_Mira" || list[1].Name != "7L7_Mira Prime" || list[2].Name != "7L7_Other" {
		t.Fatalf("List = %+v, %v", list, err)
	}
	if err := m.Delete(ctx, sheet.ID, 1); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("stale delete = %v", err)
	}
	if err := m.Delete(ctx, sheet.ID, 2); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Get(ctx, sheet.ID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Get deleted = %v", err)
	}
}

func TestCharacterCreatedDate(t *testing.T) {
	t.Parallel()
	m := newManager(t, character.Hooks{})
	ctx := context.Background()

	code2024, err := identity.CodeForDate("2024-02-29")
	if err != nil {
		t.Fatal(err)
	}
	dated, err := m.Create(ctx, character.SheetInput{Name: "Dated", CreatedDate: "2024-02-29"})
	if err != nil || dated.Name != code2024+"_Dated" || dated.DisplayName != "Dated" || dated.CreatedDate != "2024-02-29" {
		t.Fatalf("dated create = %+v, %v", dated, err)
	}
	today, err := m.Create(ctx, character.SheetInput{Name: "Today"})
	if err != nil || today.Name != "7L7_Today" || today.CreatedDate != "2026-11-15" {
		t.Fatalf("today create = %+v, %v", today, err)
	}
	if got, err := m.Get(ctx, dated.ID); err != nil || got.CreatedDate != "2024-02-29" {
		t.Fatalf("Get created_date = %+v, %v", got, err)
	}
	code2025, err := identity.CodeForDate("2025-01-02")
	if err != nil {
		t.Fatal(err)
	}
	moved, err := m.Update(ctx, dated.ID, 1, character.SheetInput{Name: "Dated", CreatedDate: "2025-01-02"})
	if err != nil || moved.Name != code2025+"_Dated" || moved.CreatedDate != "2025-01-02" {
		t.Fatalf("update date = %+v, %v", moved, err)
	}
	kept, err := m.Update(ctx, dated.ID, 2, character.SheetInput{Name: code2025 + "_Dated Renamed"})
	if err != nil || kept.Name != code2025+"_Dated Renamed" || kept.DisplayName != "Dated Renamed" || kept.CreatedDate != "2025-01-02" {
		t.Fatalf("update keep code = %+v, %v", kept, err)
	}
	if _, err := m.Create(ctx, character.SheetInput{Name: "  ", CreatedDate: "2026-03-04"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("blank create = %v", err)
	}
	if _, err := m.Update(ctx, dated.ID, 3, character.SheetInput{Name: " ", CreatedDate: "2026-03-04"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("blank update = %v", err)
	}
	for _, bad := range []string{"2024-02-30", "2024-1-2", "1999-12-31", "2100-01-01", "nope"} {
		if _, err := m.Create(ctx, character.SheetInput{Name: "Bad Date", CreatedDate: bad}); !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("create invalid date %q = %v, want validation", bad, err)
		}
		if _, err := m.Update(ctx, dated.ID, 3, character.SheetInput{Name: "Dated", CreatedDate: bad}); !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("update invalid date %q = %v, want validation", bad, err)
		}
	}
}

func TestCharacterValidationHooksAndLore(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	m := newManager(t, character.Hooks{})
	for i, in := range []character.SheetInput{
		{Name: ""},
		{Name: "7L7_Bad"},
		{Name: "Mira", Version: "draft"},
		{Name: "Mira", Data: character.SheetData{Entries: []character.LoreEntry{{Key: "", Spec: json.RawMessage(`{}`)}}}},
		{Name: "Mira", Data: character.SheetData{Entries: []character.LoreEntry{
			{Key: "a", Spec: json.RawMessage(`{}`)}, {Key: "a", Spec: json.RawMessage(`{}`)},
		}}},
		{Name: "Mira", Data: character.SheetData{Description: character.Entry{Spec: lore.Spec{Description: "x", Surfaces: []string{"bogus"}}}}},
		{Name: "Mira", Data: character.SheetData{Description: character.Entry{Spec: lore.Spec{Description: "x", Probability: func() *float64 { v := 101.0; return &v }()}}}},
	} {
		if _, err := m.Create(ctx, in); !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("bad[%d] = %v", i, err)
		}
	}
	var input character.SheetInput
	for _, raw := range []string{
		`{"name":"Mira","data":{"description":{"description":"x"},"promptbook":[]}}`,
		`{"name":"Mira","data":{"description":{"description":"x"},"config":{}}}`,
		`{"name":"Mira","data":{"description":{"content":"x"}}}`,
	} {
		if err := library.DecodeStrictJSON([]byte(raw), &input); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("strict decode %s err = %v", raw, err)
		}
	}

	hooked := newManager(t, character.Hooks{
		NormalizeLoreSpec: func(key string, raw json.RawMessage) (json.RawMessage, error) {
			return json.RawMessage(`{"description":"norm"}`), nil
		},
	})
	// Explicit variant overrides are preserved while omitted fields take the
	// variant defaults.
	override, err := hooked.Create(ctx, character.SheetInput{Name: "Over", Data: character.SheetData{
		Description: character.Entry{Spec: lore.Spec{
			Description: "desc", Enabled: func() *bool { v := false; return &v }(),
			Transient: func() *bool { v := true; return &v }(),
			Surfaces:  []string{"universe"},
		}},
		Notes: character.Entry{Spec: lore.Spec{
			Description: "note", Transient: func() *bool { v := false; return &v }(),
			Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"custom"}}},
		}},
	}})
	if err != nil {
		t.Fatalf("override create: %v", err)
	}
	if override.Data.Description.Enabled == nil || *override.Data.Description.Enabled ||
		override.Data.Description.Transient == nil || !*override.Data.Description.Transient ||
		len(override.Data.Description.Surfaces) != 1 || override.Data.Description.Surfaces[0] != "universe" {
		t.Fatalf("description overrides = %+v", override.Data.Description)
	}
	if override.Data.Notes.Transient == nil || *override.Data.Notes.Transient ||
		len(override.Data.Notes.Surfaces) != 1 || override.Data.Notes.Surfaces[0] != "user" ||
		override.Data.Notes.Match == nil || override.Data.Notes.Match.Keyword == nil ||
		len(override.Data.Notes.Match.Keyword.List) != 1 || override.Data.Notes.Match.Keyword.List[0] != "custom" {
		t.Fatalf("notes overrides = %+v", override.Data.Notes)
	}
	sheet, err := hooked.Create(ctx, character.SheetInput{Name: "Mira", Data: character.SheetData{
		Entries: []character.LoreEntry{
			{Key: "b", Position: 1, Spec: json.RawMessage(`{}`)},
			{Key: "a", Position: 1, Spec: json.RawMessage(`{}`)},
			{Key: "c", Position: 0, Spec: json.RawMessage(`{}`)},
		},
	}})
	if err != nil {
		t.Fatalf("hooked create: %v", err)
	}
	if string(sheet.Data.Entries[0].Spec) != `{"description":"norm"}` {
		t.Fatalf("normalized spec = %s", sheet.Data.Entries[0].Spec)
	}
	views, err := hooked.SheetLoreEntries(ctx, sheet.ID)
	if err != nil || len(views) != 3 || views[0].Key != "c" || views[1].Key != "a" || views[2].Key != "b" {
		t.Fatalf("SheetLoreEntries = %+v, %v", views, err)
	}
	for i, view := range views {
		if view.ID != int64(i+1) || view.Home != "character" || view.BookID != sheet.ID {
			t.Fatalf("view = %+v", view)
		}
	}
	all, err := hooked.LoreEntries(ctx)
	if err != nil || len(all) != 3 {
		t.Fatalf("LoreEntries = %+v, %v", all, err)
	}
}

func TestCharacterNotifierAndAssetCleaner(t *testing.T) {
	t.Parallel()
	m := newManager(t, character.Hooks{})
	ctx := context.Background()
	var changes []string
	m.SetNotifier(func(kind, id string) { changes = append(changes, kind+":"+id) })
	cleaned := ""
	var cleanerTx storage.Tx
	m.SetAssetCleaner(func(ctx context.Context, tx storage.Tx, kind, id string) error {
		cleanerTx = tx
		cleaned = kind + ":" + id
		return nil
	})
	sheet, err := m.Create(ctx, character.SheetInput{Name: "Mira"})
	if err != nil {
		t.Fatal(err)
	}
	if len(changes) != 1 || changes[0] != "character:"+sheet.ID {
		t.Fatalf("changes = %v", changes)
	}
	if err := m.Delete(ctx, sheet.ID, 1); err != nil {
		t.Fatal(err)
	}
	if cleaned != "character:"+sheet.ID || cleanerTx == nil {
		t.Fatalf("cleaned = %q tx=%v", cleaned, cleanerTx != nil)
	}
}
