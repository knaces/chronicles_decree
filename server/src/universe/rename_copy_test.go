package universe_test

import (
	"errors"
	"strings"
	"testing"

	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/universe"
)

// TestRenameKeepsCardAndCharacters pins that a rename keeps the creation
// code, the local character rows, and the image gallery.
func TestRenameKeepsCardAndCharacters(t *testing.T) {
	t.Parallel()
	m, _ := newManager(t, "")
	created := mustSave(t, m, universe.Universe{Name: "Old", Note: "meta"})
	if _, _, err := m.CreateCharacter(created.Name, universe.CharacterCard{Name: "Knight"}); err != nil {
		t.Fatalf("create character: %v", err)
	}
	withImage, err := m.AddImage(created.Name, []byte("png"), ".png", "", nil)
	if err != nil {
		t.Fatalf("AddImage: %v", err)
	}
	image := withImage.Images[0].File

	renamed, err := m.Rename(created.Name, "New")
	if err != nil {
		t.Fatalf("Rename: %v", err)
	}
	if identity.CodeOf(renamed.Name) != identity.CodeOf(created.Name) || identity.DisplayName(renamed.Name) != "New" {
		t.Fatalf("renamed = %q from %q", renamed.Name, created.Name)
	}
	if _, ok := m.Get(created.Name); ok {
		t.Fatal("old name still loads")
	}
	got, ok := m.Get(renamed.Name)
	if !ok || got.Name != renamed.Name {
		t.Fatalf("new name = %+v, ok=%v", got, ok)
	}
	if len(got.Characters) != 1 || got.Characters[0].Key != "Knight" {
		t.Fatalf("characters after rename = %+v", got.Characters)
	}
	if _, err := m.ImageFile(renamed.Name, image); err != nil {
		t.Fatalf("image did not move: %v", err)
	}

	if _, err := m.Save(universe.Universe{Name: "Other"}, false, ""); err != nil {
		t.Fatalf("Save Other: %v", err)
	}
	if _, err := m.Rename(renamed.Name, "Other"); !errors.Is(err, universe.ErrExists) {
		t.Fatalf("conflict rename = %v", err)
	}
}

// TestDuplicateUniverseMentionsCreationDate pins the conflict detail that
// disambiguates a same-day duplicate.
func TestDuplicateUniverseMentionsCreationDate(t *testing.T) {
	t.Parallel()
	m, _ := newManager(t, "")
	if _, err := m.Save(universe.Universe{Name: "Old"}, false, ""); err != nil {
		t.Fatalf("Save: %v", err)
	}
	_, err := m.Save(universe.Universe{Name: "Old"}, false, "")
	if !errors.Is(err, universe.ErrExists) || !strings.Contains(err.Error(), "created 2026-11-15") {
		t.Fatalf("duplicate error = %v", err)
	}
}

// TestCopyDefaultNames pins the copy naming rule: today's code, " COPY", then
// " COPY 2"; an explicit duplicate name still conflicts.
func TestCopyDefaultNames(t *testing.T) {
	t.Parallel()
	m, _ := newManager(t, "")
	base := mustSave(t, m, universe.Universe{Name: "Base"})
	first, err := m.Copy(base.Name, "")
	if err != nil {
		t.Fatalf("first copy: %v", err)
	}
	if identity.DisplayName(first.Name) != "Base COPY" {
		t.Fatalf("first copy name = %q", first.Name)
	}
	second, err := m.Copy(base.Name, "")
	if err != nil {
		t.Fatalf("second copy: %v", err)
	}
	if identity.DisplayName(second.Name) != "Base COPY 2" {
		t.Fatalf("second copy name = %q", second.Name)
	}
	if _, err := m.Copy(base.Name, "Base COPY"); !errors.Is(err, universe.ErrExists) {
		t.Fatalf("explicit duplicate copy = %v", err)
	}
}
