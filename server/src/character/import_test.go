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
		Name: "Mira", Description: "Scout.", Source: "universe:X", SourceKey: "mira",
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
	changed.Description = "Veteran scout."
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
	if action != "overwritten" || over.Description != "Veteran scout." || over.ID != saved.ID {
		t.Fatalf("overwrite = %+v %q", over, action)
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
