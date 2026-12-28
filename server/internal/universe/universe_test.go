package universe_test

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/identity"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/universe"
)

var testNow = time.Date(2026, 11, 15, 12, 0, 0, 0, time.UTC)

func openDB(t *testing.T) *storage.DB {
	t.Helper()
	db, err := storage.Open(context.Background(), filepath.Join(t.TempDir(), "profile.db"), storage.Profile)
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func newManager(t *testing.T, hooks universe.Hooks) *universe.Manager {
	t.Helper()
	m := universe.New(openDB(t), func() time.Time { return testNow }, hooks)
	return m
}

func TestUniverseCRUDAndIdentity(t *testing.T) {
	t.Parallel()
	m := newManager(t, universe.Hooks{})
	ctx := context.Background()

	card, err := m.Create(ctx, universe.CardInput{
		Name: "Mira", CreatedBy: "Alice", Version: "1.0", Tags: []string{"scout"},
		Data: universe.CardData{
			Note: "note",
			Instructions: []universe.InstructionSet{
				{Name: "base", Instructions: "Speak.", Scope: []string{"user"}},
			},
			Scenarios: []universe.Scenario{{Name: "night", Greetings: []string{"Hello"}}},
		},
	})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if card.ID == "" || card.Name != "7L7_Mira" || card.DisplayName != "Mira" {
		t.Fatalf("created = %+v", card)
	}
	if card.Fingerprint == "" || card.Revision != 1 || card.CreatedAt != testNow.UnixMilli() {
		t.Fatalf("metadata = %+v", card)
	}

	// Same display on the same day allocates the next slot.
	slot, err := m.Create(ctx, universe.CardInput{Name: "Mira"})
	if err != nil {
		t.Fatalf("second Create: %v", err)
	}
	if slot.Name != "7L70_Mira" || slot.Version != "1.0" || slot.Tags == nil {
		t.Fatalf("slot = %+v", slot)
	}

	// Get / GetByName / List deterministic.
	if got, err := m.Get(ctx, card.ID); err != nil || got.Name != card.Name {
		t.Fatalf("Get = %+v, %v", got, err)
	}
	if got, err := m.GetByName(ctx, "7L7_Mira"); err != nil || got.ID != card.ID {
		t.Fatalf("GetByName = %+v, %v", got, err)
	}
	if _, err := m.Get(ctx, "missing"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing Get = %v", err)
	}
	list, err := m.List(ctx)
	if err != nil || len(list) != 2 || list[0].Name != "7L70_Mira" || list[1].Name != "7L7_Mira" {
		t.Fatalf("List = %+v, %v", list, err)
	}

	// Update rename keeps the stored code and bumps revision.
	updated, err := m.Update(ctx, card.ID, 1, universe.CardInput{
		Name: "Mira Two", CreatedBy: "Alice", Version: "1.1", Tags: []string{"scout", "lead"},
		Data: universe.CardData{Note: "changed"},
	})
	if err != nil {
		t.Fatalf("Update: %v", err)
	}
	if updated.Name != "7L7_Mira Two" || updated.DisplayName != "Mira Two" || updated.Revision != 2 || updated.CreatedAt != card.CreatedAt {
		t.Fatalf("updated = %+v", updated)
	}
	if updated.Fingerprint == card.Fingerprint {
		t.Fatal("fingerprint did not change")
	}

	// Stale revision conflicts with the current entity.
	_, err = m.Update(ctx, card.ID, 1, universe.CardInput{Name: "Nope"})
	if !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("stale update = %v", err)
	}
	if ae, _ := apperr.From(err); ae == nil || ae.Details["current"] == nil {
		t.Fatalf("conflict missing current: %v", err)
	}

	// Rename collision conflicts (an entity with the same creation code).
	third, err := m.Create(ctx, universe.CardInput{Name: "Other"})
	if err != nil {
		t.Fatalf("third Create: %v", err)
	}
	if _, err := m.Update(ctx, third.ID, 1, universe.CardInput{Name: "Mira Two"}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("rename collision = %v", err)
	}

	// Delete CAS.
	if err := m.Delete(ctx, card.ID, 1); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("stale delete = %v", err)
	}
	if err := m.Delete(ctx, card.ID, 2); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if _, err := m.Get(ctx, card.ID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Get deleted = %v", err)
	}
}

func TestUniverseCreatedDate(t *testing.T) {
	t.Parallel()
	m := newManager(t, universe.Hooks{})
	ctx := context.Background()

	dated, err := m.Create(ctx, universe.CardInput{Name: "Dated", CreatedDate: "2024-02-29"})
	if err != nil {
		t.Fatalf("Create custom date: %v", err)
	}
	code2024, err := identity.CodeForDate("2024-02-29")
	if err != nil {
		t.Fatal(err)
	}
	if dated.Name != code2024+"_Dated" || dated.DisplayName != "Dated" || dated.CreatedDate != "2024-02-29" {
		t.Fatalf("dated create = %+v", dated)
	}
	slot, err := m.Create(ctx, universe.CardInput{Name: "Dated", CreatedDate: "2024-02-29"})
	if err != nil || slot.Name != code2024+"0_Dated" || slot.CreatedDate != "2024-02-29" {
		t.Fatalf("dated slot create = %+v, %v", slot, err)
	}
	today, err := m.Create(ctx, universe.CardInput{Name: "Today"})
	if err != nil || today.Name != "7L7_Today" || today.CreatedDate != "2026-11-15" {
		t.Fatalf("today create = %+v, %v", today, err)
	}
	if got, err := m.Get(ctx, dated.ID); err != nil || got.CreatedDate != "2024-02-29" {
		t.Fatalf("Get created_date = %+v, %v", got, err)
	}

	// Update with created_date recomputes the code; absent preserves it.
	code2025, err := identity.CodeForDate("2025-01-02")
	if err != nil {
		t.Fatal(err)
	}
	moved, err := m.Update(ctx, dated.ID, 1, universe.CardInput{Name: "Dated", CreatedDate: "2025-01-02"})
	if err != nil || moved.Name != code2025+"_Dated" || moved.DisplayName != "Dated" || moved.CreatedDate != "2025-01-02" {
		t.Fatalf("update date = %+v, %v", moved, err)
	}
	kept, err := m.Update(ctx, dated.ID, 2, universe.CardInput{Name: "Dated Renamed"})
	if err != nil || kept.Name != code2025+"_Dated Renamed" || kept.CreatedDate != "2025-01-02" {
		t.Fatalf("update keep date = %+v, %v", kept, err)
	}
	code2026, err := identity.CodeForDate("2026-03-04")
	if err != nil {
		t.Fatal(err)
	}
	prefixed, err := m.Update(ctx, dated.ID, 3, universe.CardInput{Name: code2025 + "_Prefixed Name", CreatedDate: "2026-03-04"})
	if err != nil || prefixed.Name != code2026+"_Prefixed Name" || prefixed.DisplayName != "Prefixed Name" || prefixed.CreatedDate != "2026-03-04" {
		t.Fatalf("update prefixed name = %+v, %v", prefixed, err)
	}

	// Blank display and invalid dates are rejected on create and update.
	if _, err := m.Create(ctx, universe.CardInput{Name: "  ", CreatedDate: "2026-03-05"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("blank create = %v", err)
	}
	if _, err := m.Update(ctx, dated.ID, 4, universe.CardInput{Name: " ", CreatedDate: "2026-03-05"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("blank update = %v", err)
	}
	for _, bad := range []string{"2024-02-30", "2024-1-2", "2024/01/02", "1999-12-31", "2100-01-01", "nope"} {
		if _, err := m.Create(ctx, universe.CardInput{Name: "Bad Date", CreatedDate: bad}); !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("create invalid date %q = %v, want validation", bad, err)
		}
		if _, err := m.Update(ctx, dated.ID, 4, universe.CardInput{Name: "Dated", CreatedDate: bad}); !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("update invalid date %q = %v, want validation", bad, err)
		}
	}
}

func bundled(key, name string) universe.Character {
	return universe.Character{Key: key, SheetInput: character.SheetInput{Name: name}}
}

// A bundled character is a full character card, and its content does not depend
// on the day the universe was saved.
func TestUniverseBundledCharacters(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	m := newManager(t, universe.Hooks{})
	mira := bundled("mira", " Mira ")
	mira.Data.Personality = "calm"
	dated := bundled("jax", "Jax")
	dated.CreatedDate = "2026-11-15"
	card, err := m.Create(ctx, universe.CardInput{Name: "World", Data: universe.CardData{
		Characters: []universe.Character{mira, dated}, LorebookDefaultOff: true, CharactersDefaultOn: true,
	}})
	if err != nil {
		t.Fatal(err)
	}
	got, ok := card.Data.Character("mira")
	if !ok || got.Name != "Mira" || got.CreatedDate != "" || got.Data.Personality != "calm" {
		t.Fatalf("mira = %+v", got)
	}
	if got, _ = card.Data.Character("jax"); got.Name != "Jax" || got.CreatedDate != "2026-11-15" {
		t.Fatalf("jax = %+v", got)
	}
	if !card.Data.LorebookDefaultOff || !card.Data.CharactersDefaultOn {
		t.Fatalf("defaults = %+v", card.Data)
	}
	var in universe.CardInput
	if err := library.DecodeStrictJSON([]byte(`{"name":"W","data":{"cast":[]}}`), &in); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("cast field err = %v", err)
	}
}

func TestUniverseValidationAndHooks(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	m := newManager(t, universe.Hooks{})

	bad := []universe.CardInput{
		{Name: ""},
		{Name: "7L7_Bad"},
		{Name: "Mira", Version: "draft"},
		{Name: "Mira", Data: universe.CardData{Instructions: []universe.InstructionSet{{Name: "a", Instructions: " "}}}},
		{Name: "Mira", Data: universe.CardData{
			Instructions: []universe.InstructionSet{{Name: "a", Instructions: "x"}},
			Scenarios:    []universe.Scenario{{Name: "a"}},
		}},
		{Name: "Mira", Data: universe.CardData{Lorebook: []universe.LoreEntry{{Key: "a", Spec: json.RawMessage(`[]`)}}}},
		{Name: "Mira", Data: universe.CardData{Lorebook: []universe.LoreEntry{
			{Key: "a", Spec: json.RawMessage(`{}`)}, {Key: "a", Spec: json.RawMessage(`{}`)},
		}}},
		{Name: "Mira", Data: universe.CardData{Regex: json.RawMessage(`[]`)}},
		{Name: "Mira", Data: universe.CardData{Characters: []universe.Character{bundled("a", "")}}},
		{Name: "Mira", Data: universe.CardData{Characters: []universe.Character{bundled("A b", "A")}}},
		{Name: "Mira", Data: universe.CardData{Characters: []universe.Character{bundled("a", "A"), bundled("a", "B")}}},
		{Name: "Mira", Data: universe.CardData{Characters: []universe.Character{bundled("a", "A"), bundled("b", "A")}}},
		{Name: "Mira", Data: universe.CardData{Extensions: []universe.ExtensionDefinition{{UID: ""}}}},
	}
	for i, in := range bad {
		if _, err := m.Create(ctx, in); !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("bad[%d] = %v, want validation", i, err)
		}
	}

	// Strict decode rejects unknown fields, including a forbidden promptbook ref.
	var input universe.CardInput
	err := library.DecodeStrictJSON([]byte(`{"name":"Mira","data":{"promptbook":["x"]}}`), &input)
	if !apperr.Is(err, apperr.CodeValidation) || !strings.Contains(library.ErrorText(err), "promptbook") {
		t.Fatalf("promptbook field err = %v", err)
	}
	var top universe.CardInput
	err = library.DecodeStrictJSON([]byte(`{"name":"Mira","extra":1}`), &top)
	if !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown field err = %v", err)
	}

	// Hooks are called and their normalized values stored.
	calledScope, calledRegex, calledLore := false, false, false
	hooked := newManager(t, universe.Hooks{
		NormalizeScope: func(raw []string) ([]string, error) {
			calledScope = true
			return []string{"user"}, nil
		},
		ValidateRegex: func(raw json.RawMessage) error {
			calledRegex = true
			return apperr.Validation("bad regex", "regex")
		},
		NormalizeLoreSpec: func(key string, raw json.RawMessage) (json.RawMessage, error) {
			calledLore = true
			return json.RawMessage(`{"description":"normalized"}`), nil
		},
	})
	if _, err := hooked.Create(ctx, universe.CardInput{Name: "Reg", Data: universe.CardData{
		Instructions: []universe.InstructionSet{{Name: "i", Instructions: "x", Scope: []string{"party"}}},
		Lorebook:     []universe.LoreEntry{{Key: "k", Spec: json.RawMessage(`{"description":"raw"}`)}},
	}}); err != nil {
		t.Fatalf("hooked create: %v", err)
	}
	if !calledScope || !calledLore {
		t.Fatalf("hooks not called: scope=%v lore=%v", calledScope, calledLore)
	}
	if _, err := hooked.Create(ctx, universe.CardInput{Name: "BadRegex", Data: universe.CardData{
		Regex: json.RawMessage(`{"request":[]}`),
	}}); !apperr.Is(err, apperr.CodeValidation) || !calledRegex {
		t.Fatalf("regex hook err = %v called=%v", err, calledRegex)
	}
	list, err := hooked.List(ctx)
	if err != nil || len(list) != 1 {
		t.Fatalf("hooked list = %+v, %v", list, err)
	}
	if got := list[0].Data.Instructions[0].Scope; len(got) != 1 || got[0] != "user" {
		t.Fatalf("normalized scope = %v", got)
	}
	if got := string(list[0].Data.Lorebook[0].Spec); got != `{"description":"normalized"}` {
		t.Fatalf("normalized spec = %s", got)
	}
}

func TestUniverseLoreEntriesHomes(t *testing.T) {
	t.Parallel()
	m := newManager(t, universe.Hooks{})
	ctx := context.Background()
	card, err := m.Create(ctx, universe.CardInput{Name: "Mira", Data: universe.CardData{
		Lorebook: []universe.LoreEntry{
			{Key: "b", Position: 1, Spec: json.RawMessage(`{"description":"B"}`)},
			{Key: "a", Position: 1, Spec: json.RawMessage(`{"description":"A"}`)},
			{Key: "c", Position: 0, Spec: json.RawMessage(`{"description":"C"}`)},
		},
	}})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	views, err := m.CardLoreEntries(ctx, card.ID)
	if err != nil {
		t.Fatalf("CardLoreEntries: %v", err)
	}
	if len(views) != 3 || views[0].Key != "c" || views[1].Key != "a" || views[2].Key != "b" {
		t.Fatalf("order = %+v", views)
	}
	for i, view := range views {
		if view.ID != int64(i+1) || view.Home != "universe" || view.BookID != card.ID || view.BookName != card.Name {
			t.Fatalf("view[%d] = %+v", i, view)
		}
	}
	all, err := m.LoreEntries(ctx)
	if err != nil || len(all) != 3 || all[0].Home != "universe" {
		t.Fatalf("LoreEntries = %+v, %v", all, err)
	}
	if _, err := m.CardLoreEntries(ctx, "missing"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing CardLoreEntries = %v", err)
	}
}

func TestUniverseNotifierAndAssetCleaner(t *testing.T) {
	t.Parallel()
	m := newManager(t, universe.Hooks{})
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
	card, err := m.Create(ctx, universe.CardInput{Name: "Mira"})
	if err != nil {
		t.Fatal(err)
	}
	if len(changes) != 1 || changes[0] != "universe:"+card.ID {
		t.Fatalf("changes = %v", changes)
	}
	failCleaner := newManager(t, universe.Hooks{})
	failCleaner.SetAssetCleaner(func(ctx context.Context, tx storage.Tx, kind, id string) error {
		if tx == nil {
			return errors.New("missing transaction")
		}
		return errors.New("asset cleanup failed")
	})
	if _, err := failCleaner.Create(ctx, universe.CardInput{Name: "Blocker"}); err != nil {
		t.Fatal(err)
	}
	if err := failCleaner.Delete(ctx, "", 1); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing delete = %v", err)
	}
	blocker, _ := failCleaner.GetByName(ctx, "7L7_Blocker")
	if err := failCleaner.Delete(ctx, blocker.ID, 1); err == nil {
		t.Fatal("expected asset cleanup failure")
	}
	if got, err := failCleaner.Get(ctx, blocker.ID); err != nil || got.ID != blocker.ID {
		t.Fatalf("cleanup failure rolled back row: %+v, %v", got, err)
	}
	if err := m.Delete(ctx, card.ID, 1); err != nil {
		t.Fatal(err)
	}
	if cleaned != "universe:"+card.ID || cleanerTx == nil {
		t.Fatalf("cleaned = %q tx=%v", cleaned, cleanerTx != nil)
	}
}

func TestUniverseLoreEntryIDs(t *testing.T) {
	ctx := context.Background()
	m := newManager(t, universe.Hooks{})
	entry := func(id, key, text string) universe.LoreEntry {
		return universe.LoreEntry{ID: id, Key: key, Spec: json.RawMessage(`{"description":"` + text + `"}`)}
	}
	card, err := m.Create(ctx, universe.CardInput{Name: "World", Data: universe.CardData{Lorebook: []universe.LoreEntry{
		entry("Gate", "Gate", "g"), entry("", "Wall", "w"),
	}}})
	if err != nil {
		t.Fatal(err)
	}
	save := func(name string, entries []universe.LoreEntry, want ...string) {
		t.Helper()
		before := card.Fingerprint
		card, err = m.Update(ctx, card.ID, card.Revision, universe.CardInput{Name: card.Name, CreatedDate: card.CreatedDate, Data: universe.CardData{Lorebook: entries}})
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if name == "ids only" && card.Fingerprint != before {
			t.Errorf("ids changed the fingerprint")
		}
		for i, id := range want {
			if card.Data.Lorebook[i].ID != id {
				t.Errorf("%s: id of %q = %q, want %q", name, card.Data.Lorebook[i].Key, card.Data.Lorebook[i].ID, id)
			}
		}
	}
	if card.Data.Lorebook[0].ID != "" {
		t.Errorf("an id that is the name is stored: %q", card.Data.Lorebook[0].ID)
	}
	save("renamed", []universe.LoreEntry{entry("Gate", "Door", "d"), entry("", "Wall", "w")}, "Gate", "")
	save("ids only", []universe.LoreEntry{entry("", "Door", "d"), entry("", "Wall", "w")}, "Gate", "")
	// A new entry with the first name of another one gets an id of its own.
	save("name taken", []universe.LoreEntry{entry("Gate", "Door", "d"), entry("", "Gate", "new")}, "Gate", "Gate (2)")
	save("back to the first name", []universe.LoreEntry{entry("Gate", "Gate", "d"), entry("Gate (2)", "Door", "new")}, "", "Gate (2)")
	save("id twice", []universe.LoreEntry{entry("Gate", "Gate", "d"), entry("Gate", "Copy", "d")}, "", "")
	save("id of another card", []universe.LoreEntry{entry("", "Gate", "d"), entry("Tower", "Keep", "k")}, "", "Tower")
}
