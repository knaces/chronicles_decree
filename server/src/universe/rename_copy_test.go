package universe_test

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/universe"
)

// TestRenameMovesFolderAndCard pins the folder==name invariant: a rename keeps
// the creation code, moves the folder and its characters, and rewrites the card
// file to the new canonical name.
func TestRenameMovesFolderAndCard(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	m := universe.New(root)
	m.SetClock(fixedClock())
	if err := m.Load(); err != nil {
		t.Fatalf("Load: %v", err)
	}
	created, err := m.Save(universe.Universe{Name: "Old", Note: "meta"}, false)
	if err != nil {
		t.Fatalf("Save: %v", err)
	}
	oldFolder := filepath.Join(root, created.Name)
	if err := os.MkdirAll(filepath.Join(oldFolder, "characters"), 0o755); err != nil {
		t.Fatalf("mkdir characters: %v", err)
	}
	if err := os.WriteFile(filepath.Join(oldFolder, "characters", "knight.json"), []byte(`{"name":"Knight"}`), 0o644); err != nil {
		t.Fatalf("write character: %v", err)
	}

	renamed, err := m.Rename(created.Name, "New")
	if err != nil {
		t.Fatalf("Rename: %v", err)
	}
	if identity.CodeOf(renamed.Name) != identity.CodeOf(created.Name) || identity.DisplayName(renamed.Name) != "New" {
		t.Fatalf("renamed = %q from %q", renamed.Name, created.Name)
	}
	newFolder := filepath.Join(root, renamed.Name)
	if _, err := os.Stat(filepath.Join(newFolder, renamed.Name+".json")); err != nil {
		t.Fatalf("new card file: %v", err)
	}
	if _, err := os.Stat(filepath.Join(newFolder, "characters", "knight.json")); err != nil {
		t.Fatalf("character did not move: %v", err)
	}
	if _, err := os.Stat(oldFolder); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("old folder still exists: %v", err)
	}
	if _, ok := m.Get(created.Name); ok {
		t.Fatal("old name still loads")
	}
	if got, ok := m.Get(renamed.Name); !ok || got.Name != renamed.Name {
		t.Fatalf("new name = %+v, ok=%v", got, ok)
	}

	// A rename onto an existing canonical name is a conflict.
	if _, err := m.Save(universe.Universe{Name: "Other"}, false); err != nil {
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
	root := t.TempDir()
	m := universe.New(root)
	m.SetClock(fixedClock())
	if err := m.Load(); err != nil {
		t.Fatalf("Load: %v", err)
	}
	if _, err := m.Save(universe.Universe{Name: "Old"}, false); err != nil {
		t.Fatalf("Save: %v", err)
	}
	_, err := m.Save(universe.Universe{Name: "Old"}, false)
	if !errors.Is(err, universe.ErrExists) || !strings.Contains(err.Error(), "created 2026-11-15") {
		t.Fatalf("duplicate error = %v", err)
	}
}

// TestCopyDefaultNames pins the copy naming rule: today's code, " COPY", then
// " COPY 2"; an explicit duplicate name still conflicts.
func TestCopyDefaultNames(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	m := universe.New(root)
	m.SetClock(fixedClock())
	if err := m.Load(); err != nil {
		t.Fatalf("Load: %v", err)
	}
	base, err := m.Save(universe.Universe{Name: "Base"}, false)
	if err != nil {
		t.Fatalf("Save: %v", err)
	}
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
	if _, err := os.Stat(filepath.Join(root, first.Name, first.Name+".json")); err != nil {
		t.Fatalf("copy card: %v", err)
	}
	if _, err := m.Copy(base.Name, "Base COPY"); !errors.Is(err, universe.ErrExists) {
		t.Fatalf("explicit duplicate copy = %v", err)
	}
}
