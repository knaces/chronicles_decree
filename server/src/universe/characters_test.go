package universe_test

import (
	"errors"
	"testing"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/universe"
)

// newCardManager builds a manager with one card so character allocation is
// deterministic.
func newCardManager(t *testing.T) *universe.Manager {
	t.Helper()
	m, _ := newManager(t, "")
	card, err := universe.ParseUniverse([]byte(cyoaJSON))
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	mustSave(t, m, *card)
	return m
}

func entry(text string) character.Entry { return character.Entry{Content: text} }

func universeName(t *testing.T, m *universe.Manager) string {
	t.Helper()
	names := m.Names()
	if len(names) != 1 {
		t.Fatalf("names = %v", names)
	}
	return names[0]
}

// TestCharacterCardCreate pins identity stamping, key allocation, entry
// defaults, and manual-duplicate conflicts.
func TestCharacterCardCreate(t *testing.T) {
	t.Parallel()
	m := newCardManager(t)
	name := universeName(t, m)

	updated, card, err := m.CreateCharacter(name, universe.CharacterCard{
		Name: "Mira", Note: "scout", Description: entry("A sharp-eyed scout."),
	})
	if err != nil {
		t.Fatalf("CreateCharacter: %v", err)
	}
	if card.Key != "Mira" {
		t.Fatalf("key = %q, want Mira", card.Key)
	}
	if want := testCode + "_Mira"; card.Name != want {
		t.Fatalf("name = %q, want %q", card.Name, want)
	}
	if len(updated.Characters) != 1 || updated.Characters[0].Key != "Mira" {
		t.Fatalf("universe characters = %+v", updated.Characters)
	}
	stored, ok := updated.Character("Mira")
	if !ok || stored.Note != "scout" || stored.Description.Content != "A sharp-eyed scout." {
		t.Fatalf("stored card = %+v", stored)
	}
	if stored.Description.OnTurnCount == nil || *stored.Description.OnTurnCount != 1 {
		t.Fatalf("description defaults = %+v", stored.Description)
	}
	if stored.Notes.Transient == nil || !*stored.Notes.Transient {
		t.Fatalf("notes transient default = %+v", stored.Notes)
	}
	if stored.Notes.Keyword == nil || len(stored.Notes.Keyword.List) != 1 ||
		stored.Notes.Keyword.List[0] != "{{self}}" {
		t.Fatalf("notes keyword default = %+v", stored.Notes.Keyword)
	}

	if _, _, err := m.CreateCharacter(name, universe.CharacterCard{Name: "Mira"}); !errors.Is(err, universe.ErrExists) {
		t.Fatalf("duplicate create err = %v, want ErrExists", err)
	}
	if _, _, err := m.CreateCharacter("nope", universe.CharacterCard{Name: "X"}); !errors.Is(err, universe.ErrNotFound) {
		t.Fatalf("missing universe err = %v, want ErrNotFound", err)
	}
	if _, _, err := m.CreateCharacter(name, universe.CharacterCard{}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("empty name err = %v, want validation", err)
	}
}

// TestCharacterCardUpdate pins the stable key/identity code, display rename,
// and version bump on save.
func TestCharacterCardUpdate(t *testing.T) {
	t.Parallel()
	m := newCardManager(t)
	name := universeName(t, m)

	if _, _, err := m.CreateCharacter(name, universe.CharacterCard{Name: "Mira", Version: "1.2"}); err != nil {
		t.Fatalf("create: %v", err)
	}
	if _, _, err := m.CreateCharacter(name, universe.CharacterCard{Name: "Scout"}); err != nil {
		t.Fatalf("create scout: %v", err)
	}
	_, renamed, err := m.UpdateCharacter(name, "Mira", universe.CharacterCard{
		Name: "Mira Vance", Version: "1.2", Description: entry("Renamed."),
	})
	if err != nil {
		t.Fatalf("UpdateCharacter: %v", err)
	}
	if renamed.Key != "Mira" {
		t.Fatalf("key = %q, want the stable Mira", renamed.Key)
	}
	if want := testCode + "_Mira Vance"; renamed.Name != want {
		t.Fatalf("name = %q, want %q", renamed.Name, want)
	}
	if renamed.Version != "1.3" {
		t.Fatalf("version = %q, want bumped 1.3", renamed.Version)
	}
	_, bumped, err := m.UpdateCharacter(name, "Mira", universe.CharacterCard{
		Name: "Mira Vance", Version: "2.0",
	})
	if err != nil {
		t.Fatalf("update version: %v", err)
	}
	if bumped.Version != "2.0" {
		t.Fatalf("explicit version = %q, want 2.0", bumped.Version)
	}
	if _, _, err := m.UpdateCharacter(name, "Scout", universe.CharacterCard{
		Name: "Mira Vance", Version: "1",
	}); !errors.Is(err, universe.ErrExists) {
		t.Fatalf("name conflict err = %v, want ErrExists", err)
	}
	if _, _, err := m.UpdateCharacter(name, "missing", universe.CharacterCard{Name: "X"}); !errors.Is(err, universe.ErrNotFound) {
		t.Fatalf("missing card err = %v, want ErrNotFound", err)
	}
	if _, _, err := m.UpdateCharacter(name, "../evil", universe.CharacterCard{Name: "X"}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("traversal key err = %v, want validation", err)
	}
}

// TestCharacterCardCopyDelete pins identity allocation on duplicate and row
// removal on delete.
func TestCharacterCardCopyDelete(t *testing.T) {
	t.Parallel()
	m := newCardManager(t)
	name := universeName(t, m)

	if _, _, err := m.CreateCharacter(name, universe.CharacterCard{
		Name: "Mira", Version: "1.0", Note: "source", Description: entry("Scout."),
	}); err != nil {
		t.Fatalf("create: %v", err)
	}
	updated, copied, err := m.CopyCharacter(name, "Mira", "")
	if err != nil {
		t.Fatalf("CopyCharacter: %v", err)
	}
	if want := testCode + "0_Mira"; copied.Name != want {
		t.Fatalf("copied name = %q, want %q", copied.Name, want)
	}
	if copied.Key != "Mira-2" {
		t.Fatalf("copied key = %q, want Mira-2", copied.Key)
	}
	if copied.Description.Content != "Scout." || copied.Version != "1.0" {
		t.Fatalf("copied content = %+v", copied)
	}
	if len(updated.Characters) != 2 {
		t.Fatalf("characters = %+v", updated.Characters)
	}
	if _, _, err := m.CopyCharacter(name, "Mira", "Mira Vance"); err != nil {
		t.Fatalf("copy with name: %v", err)
	}
	if _, _, err := m.CopyCharacter(name, "Mira", "Mira"); !errors.Is(err, universe.ErrExists) {
		t.Fatalf("explicit duplicate err = %v, want ErrExists", err)
	}
	if _, err := m.DeleteCharacter(name, "Mira-2"); err != nil {
		t.Fatalf("DeleteCharacter: %v", err)
	}
	if card, _ := m.Get(name); func() bool { _, ok := card.Character("Mira-2"); return ok }() {
		t.Fatal("deleted card still loads")
	}
	if _, err := m.DeleteCharacter(name, "Mira-2"); !errors.Is(err, universe.ErrNotFound) {
		t.Fatalf("second delete err = %v, want ErrNotFound", err)
	}
}

// TestCharacterCardEntryValidation pins the shared sheet contract.
func TestCharacterCardEntryValidation(t *testing.T) {
	t.Parallel()
	m := newCardManager(t)
	name := universeName(t, m)

	bad := universe.CharacterCard{Name: "Broken"}
	bad.Description = character.Entry{Content: "Text.", TurnType: "bogus"}
	if _, _, err := m.CreateCharacter(name, bad); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("invalid turn type err = %v, want validation", err)
	}
	if _, _, err := m.CreateCharacter(name, universe.CharacterCard{
		Name: "Lore", Entries: map[string]lorebooks.Spec{"": {Description: "nameless"}},
	}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("empty entry name err = %v, want validation", err)
	}
	if _, _, err := m.CreateCharacter(name, universe.CharacterCard{
		Name: "Lore", Entries: map[string]lorebooks.Spec{"Realm": {}},
	}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("empty entry description err = %v, want validation", err)
	}
	if _, _, err := m.CreateCharacter(name, universe.CharacterCard{
		Name: "Lore", Entries: map[string]lorebooks.Spec{"Realm": {Description: "Old.", TurnType: "bogus"}},
	}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("invalid entry trigger err = %v, want validation", err)
	}
	_, card, err := m.CreateCharacter(name, universe.CharacterCard{
		Name: "Lore", Entries: map[string]lorebooks.Spec{" Realm ": {Description: "The realm is old."}},
	})
	if err != nil {
		t.Fatalf("valid entry: %v", err)
	}
	if _, ok := card.Entries["Realm"]; !ok {
		t.Fatalf("entries = %+v", card.Entries)
	}
}

// TestCharacterCardOnInstalledTemplate pins that an imported template card is
// a writable profile card.
func TestCharacterCardOnInstalledTemplate(t *testing.T) {
	t.Parallel()
	templates := t.TempDir()
	writeFixture(t, templates, "CYOA", cyoaJSON)
	m, _ := newManager(t, templates)
	installed, _, err := m.InstallTemplate("CYOA", "skip")
	if err != nil {
		t.Fatalf("install: %v", err)
	}
	if _, card, err := m.CreateCharacter(installed.Name, universe.CharacterCard{Name: "Mira"}); err != nil {
		t.Fatalf("create: %v", err)
	} else if card.Key != "Mira" {
		t.Fatalf("key = %q", card.Key)
	}
}
