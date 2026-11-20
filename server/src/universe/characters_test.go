package universe_test

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/universe"
)

// newCardManager builds a writable universe root with one card and a pinned
// creation clock, so allocated keys and identity codes are deterministic.
func newCardManager(t *testing.T) (*universe.Manager, string) {
	t.Helper()
	root := filepath.Join(t.TempDir(), "universe")
	writeFixture(t, root, "CYOA", cyoaJSON)
	m := universe.New(root)
	m.SetClock(fixedClock())
	if err := m.Load(); err != nil {
		t.Fatalf("Load: %v", err)
	}
	return m, root
}

// readCard decodes one written card file.
func readCard(t *testing.T, root, universeFolder, key string) universe.CharacterCard {
	t.Helper()
	path := filepath.Join(root, universeFolder, "characters", key+".json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read card %s: %v", path, err)
	}
	var card universe.CharacterCard
	if err := json.Unmarshal(raw, &card); err != nil {
		t.Fatalf("decode card %s: %v", path, err)
	}
	return card
}

// TestCharacterCardCreate pins identity stamping, key allocation, the
// documented entry defaults on disk, and manual-duplicate conflicts.
func TestCharacterCardCreate(t *testing.T) {
	t.Parallel()
	m, root := newCardManager(t)

	updated, card, err := m.CreateCharacter("CYOA", universe.CharacterCard{
		Name: "Mira", Note: "scout",
		Description: character.Entry{Content: "A sharp-eyed scout."},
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

	written := readCard(t, root, "CYOA", "Mira")
	if written.Note != "scout" || written.Description.Content != "A sharp-eyed scout." {
		t.Fatalf("written card = %+v", written)
	}
	// Shared sheet defaults: description always-on, notes transient with the
	// fuzzy {{self}} keyword, so an authored card renders like an import.
	if written.Description.OnTurnCount == nil || *written.Description.OnTurnCount != 1 {
		t.Fatalf("description defaults = %+v", written.Description)
	}
	if written.Notes.Transient == nil || !*written.Notes.Transient {
		t.Fatalf("notes transient default = %+v", written.Notes)
	}
	if written.Notes.Keyword == nil || len(written.Notes.Keyword.List) != 1 ||
		written.Notes.Keyword.List[0] != "{{self}}" {
		t.Fatalf("notes keyword default = %+v", written.Notes.Keyword)
	}

	// A second manual card with the same display name is a conflict.
	if _, _, err := m.CreateCharacter("CYOA", universe.CharacterCard{Name: "Mira"}); !errors.Is(err, universe.ErrExists) {
		t.Fatalf("duplicate create err = %v, want ErrExists", err)
	}
	// A missing universe is not found.
	if _, _, err := m.CreateCharacter("nope", universe.CharacterCard{Name: "X"}); !errors.Is(err, universe.ErrNotFound) {
		t.Fatalf("missing universe err = %v, want ErrNotFound", err)
	}
	if _, _, err := m.CreateCharacter("CYOA", universe.CharacterCard{}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("empty name err = %v, want validation", err)
	}
}

// TestCharacterCardUpdate pins the stable key/identity code, the display
// rename, and the version bump on save.
func TestCharacterCardUpdate(t *testing.T) {
	t.Parallel()
	m, root := newCardManager(t)

	if _, _, err := m.CreateCharacter("CYOA", universe.CharacterCard{Name: "Mira", Version: "1.2"}); err != nil {
		t.Fatalf("create: %v", err)
	}
	if _, _, err := m.CreateCharacter("CYOA", universe.CharacterCard{Name: "Scout"}); err != nil {
		t.Fatalf("create scout: %v", err)
	}

	_, renamed, err := m.UpdateCharacter("CYOA", "Mira", universe.CharacterCard{
		Name: "Mira Vance", Version: "1.2",
		Description: character.Entry{Content: "Renamed."},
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
	// The file keeps the stable key; a name-derived file is not created.
	if _, err := os.Stat(filepath.Join(root, "CYOA", "characters", "MiraVance.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("rename moved the file: %v", err)
	}

	// An explicit version is respected instead of bumped.
	_, bumped, err := m.UpdateCharacter("CYOA", "Mira", universe.CharacterCard{
		Name: "Mira Vance", Version: "2.0",
	})
	if err != nil {
		t.Fatalf("update version: %v", err)
	}
	if bumped.Version != "2.0" {
		t.Fatalf("explicit version = %q, want 2.0", bumped.Version)
	}

	// Renaming onto another card's name is a conflict.
	if _, _, err := m.UpdateCharacter("CYOA", "Scout", universe.CharacterCard{
		Name: "Mira Vance", Version: "1",
	}); !errors.Is(err, universe.ErrExists) {
		t.Fatalf("name conflict err = %v, want ErrExists", err)
	}
	if _, _, err := m.UpdateCharacter("CYOA", "missing", universe.CharacterCard{Name: "X"}); !errors.Is(err, universe.ErrNotFound) {
		t.Fatalf("missing card err = %v, want ErrNotFound", err)
	}
	if _, _, err := m.UpdateCharacter("CYOA", "../evil", universe.CharacterCard{Name: "X"}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("traversal key err = %v, want validation", err)
	}
}

// TestCharacterCardCopyDelete pins identity allocation on duplicate and the
// file removal on delete.
func TestCharacterCardCopyDelete(t *testing.T) {
	t.Parallel()
	m, _ := newCardManager(t)

	if _, _, err := m.CreateCharacter("CYOA", universe.CharacterCard{
		Name: "Mira", Version: "1.0", Note: "source",
		Description: character.Entry{Content: "Scout."},
	}); err != nil {
		t.Fatalf("create: %v", err)
	}

	updated, copied, err := m.CopyCharacter("CYOA", "Mira", "")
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

	// An explicit display name still takes today's code and conflicts when
	// the canonical name exists.
	if _, _, err := m.CopyCharacter("CYOA", "Mira", "Mira Vance"); err != nil {
		t.Fatalf("copy with name: %v", err)
	}
	if _, _, err := m.CopyCharacter("CYOA", "Mira", "Mira"); !errors.Is(err, universe.ErrExists) {
		t.Fatalf("explicit duplicate err = %v, want ErrExists", err)
	}

	if _, err := m.DeleteCharacter("CYOA", "Mira-2"); err != nil {
		t.Fatalf("DeleteCharacter: %v", err)
	}
	if _, ok := func() (universe.CharacterCard, bool) {
		card, _ := m.Get("CYOA")
		return card.Character("Mira-2")
	}(); ok {
		t.Fatal("deleted card still loads")
	}
	if _, err := m.DeleteCharacter("CYOA", "Mira-2"); !errors.Is(err, universe.ErrNotFound) {
		t.Fatalf("second delete err = %v, want ErrNotFound", err)
	}
}

// TestCharacterCardEntryValidation pins the shared sheet contract for prose
// blocks and extra lore entries.
func TestCharacterCardEntryValidation(t *testing.T) {
	t.Parallel()
	m, _ := newCardManager(t)

	bad := universe.CharacterCard{Name: "Broken"}
	bad.Description = character.Entry{Content: "Text.", TurnType: "bogus"}
	if _, _, err := m.CreateCharacter("CYOA", bad); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("invalid turn type err = %v, want validation", err)
	}

	_, _, err := m.CreateCharacter("CYOA", universe.CharacterCard{
		Name:    "Lore",
		Entries: map[string]lorebooks.Spec{"": {Description: "nameless"}},
	})
	if !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("empty entry name err = %v, want validation", err)
	}
	_, _, err = m.CreateCharacter("CYOA", universe.CharacterCard{
		Name:    "Lore",
		Entries: map[string]lorebooks.Spec{"Realm": {}},
	})
	if !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("empty entry description err = %v, want validation", err)
	}
	_, _, err = m.CreateCharacter("CYOA", universe.CharacterCard{
		Name:    "Lore",
		Entries: map[string]lorebooks.Spec{"Realm": {Description: "Old.", TurnType: "bogus"}},
	})
	if !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("invalid entry trigger err = %v, want validation", err)
	}

	// A valid extra entry round-trips, with whitespace in the key trimmed.
	_, card, err := m.CreateCharacter("CYOA", universe.CharacterCard{
		Name:    "Lore",
		Entries: map[string]lorebooks.Spec{" Realm ": {Description: "The realm is old."}},
	})
	if err != nil {
		t.Fatalf("valid entry: %v", err)
	}
	if _, ok := card.Entries["Realm"]; !ok {
		t.Fatalf("entries = %+v", card.Entries)
	}
}

// TestCharacterCardTemplateReadOnly pins that templates stay read-only and a
// private copy accepts cards.
func TestCharacterCardTemplateReadOnly(t *testing.T) {
	t.Parallel()
	templates := filepath.Join(t.TempDir(), "templates", "universe")
	writeFixture(t, templates, "CYOA", cyoaJSON)
	private := filepath.Join(t.TempDir(), "private")

	m := universe.NewOverlay(templates, private)
	m.SetClock(fixedClock())
	if err := m.Load(); err != nil {
		t.Fatalf("Load: %v", err)
	}
	if _, _, err := m.CreateCharacter("CYOA", universe.CharacterCard{Name: "Mira"}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("template create err = %v, want validation", err)
	}

	copied, err := m.Copy("CYOA", "MyCYOA")
	if err != nil {
		t.Fatalf("Copy: %v", err)
	}
	if _, card, err := m.CreateCharacter(copied.Name, universe.CharacterCard{Name: "Mira"}); err != nil {
		t.Fatalf("private create: %v", err)
	} else if card.Key != "Mira" {
		t.Fatalf("private key = %q", card.Key)
	}
}
