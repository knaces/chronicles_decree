package character_test

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"chronicles-decree/server/src/character"
)

// TestImportSheetModes pins skip/overwrite/copy for shared sheets and
// that provenance is cleared on import.
func TestImportSheetModes(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()

	shared := character.Character{
		Name: "Mira", Description: character.Entry{Content: "Scout."}, Source: "universe:X", SourceKey: "mira",
	}
	saved, action, err := m.ImportSheet(ctx, shared, "skip")
	if err != nil {
		t.Fatalf("import: %v", err)
	}
	want := testCode + "_Mira"
	if action != "added" || saved.Name != want || saved.Source != "" || saved.SourceKey != "" {
		t.Fatalf("import = %+v %q", saved, action)
	}

	// Identical re-import is a duplicate, never a copy.
	if _, action, err := m.ImportSheet(ctx, shared, "copy"); err != nil || action != "duplicate" {
		t.Fatalf("duplicate = %q, %v", action, err)
	}

	// Different content, skip mode: unchanged.
	changed := shared
	changed.Description = character.Entry{Content: "Veteran scout."}
	if _, action, err := m.ImportSheet(ctx, changed, "skip"); err != nil || action != "skipped" {
		t.Fatalf("skip = %q, %v", action, err)
	}

	// Different content, copy mode: next slot, display name kept.
	copied, action, err := m.ImportSheet(ctx, changed, "copy")
	if err != nil {
		t.Fatalf("copy: %v", err)
	}
	if action != "renamed" || copied.Name != testCode+"0_Mira" {
		t.Fatalf("copy = %+v %q", copied, action)
	}

	over, action, err := m.ImportSheet(ctx, changed, "overwrite")
	if err != nil {
		t.Fatalf("overwrite: %v", err)
	}
	if action != "overwritten" || over.Description.Content != "Veteran scout." || over.ID != saved.ID {
		t.Fatalf("overwrite = %+v %q", over, action)
	}
}

// TestImportSheetUpgrade pins the universe-style upgrade rule: the same
// creator with a strictly higher version updates in place even in skip mode.
func TestImportSheetUpgrade(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()

	incoming := character.Character{
		Name:        "Mira",
		CreatedBy:   "knace",
		Version:     "1.0",
		Description: character.Entry{Content: "Scout."},
	}
	saved, action, err := m.ImportSheet(ctx, incoming, "skip")
	if err != nil || action != "added" {
		t.Fatalf("import = %+v %q %v", saved, action, err)
	}

	// Same creator, lower version, different content: skipped.
	lower := incoming
	lower.Version = "0.9"
	lower.Description = character.Entry{Content: "Rookie."}
	if got, action, err := m.ImportSheet(ctx, lower, "skip"); err != nil || action != "skipped" ||
		got.Description.Content != "Scout." {
		t.Fatalf("lower = %q %v %+v", action, err, got)
	}

	// Same creator, higher version: updated in place even in skip mode.
	higher := incoming
	higher.Version = "1.1"
	higher.Description = character.Entry{Content: "Veteran scout."}
	got, action, err := m.ImportSheet(ctx, higher, "skip")
	if err != nil || action != "updated" {
		t.Fatalf("upgrade = %q %v", action, err)
	}
	if got.ID != saved.ID || got.Description.Content != "Veteran scout." || got.Version != "1.1" {
		t.Fatalf("upgraded = %+v (was %+v)", got, saved)
	}

	// A different creator never auto-upgrades.
	other := incoming
	other.CreatedBy = "someone-else"
	other.Version = "9.0"
	if _, action, err := m.ImportSheet(ctx, other, "skip"); err != nil || action != "skipped" {
		t.Fatalf("other creator = %q %v", action, err)
	}

	// Unparsable versions never auto-upgrade.
	odd := incoming
	odd.Version = "next"
	if _, action, err := m.ImportSheet(ctx, odd, "skip"); err != nil || action != "skipped" {
		t.Fatalf("odd version = %q %v", action, err)
	}
}

// TestAssetDir pins the reserved per-character asset directory.
func TestAssetDir(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	dir := m.AssetDir("Mira the/Scout")
	if !strings.Contains(filepath.ToSlash(dir), "/characters/Mira-the_Scout") {
		t.Fatalf("asset dir = %q", dir)
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "portrait.png"), []byte("png"), 0o644); err != nil {
		t.Fatalf("write: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "portrait.png")); err != nil {
		t.Fatalf("asset missing: %v", err)
	}
}
