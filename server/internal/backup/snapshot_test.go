package backup

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func writeFiles(t *testing.T, paths ...string) {
	t.Helper()
	for _, p := range paths {
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
		if err := os.WriteFile(p, []byte("x"), 0o644); err != nil {
			t.Fatalf("write: %v", err)
		}
	}
}

func TestCreateSkipsStrayDatabasesAndMediaTemps(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	kept := "shared/.media-notes.txt"
	writeFiles(t, filepath.Join(f.dataDir, filepath.FromSlash(kept)))
	skipped := []string{"shared/Thumbs.db", "stray.db", "users/acct1/chats/Thumbs.db", "shared/.media-123"}
	for _, rel := range skipped {
		writeFiles(t, filepath.Join(f.dataDir, filepath.FromSlash(rel)))
	}
	m := newTestManager(f.dataDir, f.systemDB, nil, Options{})
	created, err := m.Create(ctx)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	dir := filepath.Join(m.Root(), created.Name)
	manifest, err := readManifest(dir)
	if err != nil {
		t.Fatalf("readManifest: %v", err)
	}
	if !containsPath(manifest, kept) {
		t.Errorf("manifest lacks %q", kept)
	}
	for _, rel := range skipped {
		if containsPath(manifest, rel) {
			t.Errorf("manifest includes %q", rel)
		}
	}
	if err := validateStageCompat(ctx, dir, manifest); err != nil {
		t.Fatalf("backup is not restorable: %v", err)
	}
}

// vanishingContext removes files on the second Err call: the walk's first
// entry, after it has listed the root directory.
type vanishingContext struct {
	context.Context
	paths []string
	calls int
}

func (c *vanishingContext) Err() error {
	if c.calls++; c.calls == 2 {
		for _, p := range c.paths {
			_ = os.RemoveAll(p)
		}
	}
	return nil
}

func TestCopyDataTreeToleratesVanishedEntries(t *testing.T) {
	data, out := t.TempDir(), t.TempDir()
	gone := []string{filepath.Join(data, "b.png"), filepath.Join(data, "c")}
	writeFiles(t, filepath.Join(data, "a.txt"), gone[0], filepath.Join(gone[1], "d.png"))
	m := &Manager{dataDir: data}
	if err := m.copyDataTree(&vanishingContext{Context: context.Background(), paths: gone}, out, time.Time{}); err != nil {
		t.Fatalf("copyDataTree: %v", err)
	}
	if _, err := os.Stat(filepath.Join(out, "a.txt")); err != nil {
		t.Fatalf("surviving file not copied: %v", err)
	}
}
