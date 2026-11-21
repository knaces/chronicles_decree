package storage_test

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"chronicles-decree/server/src/storage"
)

// TestBackupData pins the backup layout: system/profile/chat DBs, per-profile
// assets/secrets/universes, the shared folder, and a readable manifest.
func TestBackupData(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	dataDir := t.TempDir()
	system, err := storage.OpenSystem(dataDir)
	if err != nil {
		t.Fatalf("OpenSystem: %v", err)
	}
	t.Cleanup(func() { _ = system.Close() })
	userDir := filepath.Join(dataDir, "users", "1")
	if err := os.MkdirAll(userDir, 0o755); err != nil {
		t.Fatalf("user dir: %v", err)
	}
	store, err := storage.Open(userDir)
	if err != nil {
		t.Fatalf("Open profile: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	if _, err := store.CreateChat(ctx); err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	for path, body := range map[string]string{
		filepath.Join(userDir, "secret.key"):                         "key",
		filepath.Join(userDir, "universes", "demo", "universe.json"): "{}",
		filepath.Join(userDir, "images", "1", "a.png"):               "png",
		filepath.Join(dataDir, "shared", "note.txt"):                 "note",
		filepath.Join(dataDir, "defaults", "configs", "local.json"):  `{"app":{"port":9000}}`,
	} {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatalf("mkdir %s: %v", path, err)
		}
		if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
			t.Fatalf("write %s: %v", path, err)
		}
	}

	outDir := filepath.Join(t.TempDir(), "backup")
	manifest, err := storage.BackupData(ctx, dataDir, outDir)
	if err != nil {
		t.Fatalf("BackupData: %v", err)
	}
	if manifest.Format != storage.BackupFormat || manifest.Version != storage.BackupVersion {
		t.Fatalf("manifest header = %+v", manifest)
	}
	for _, rel := range []string{
		storage.SystemFile,
		filepath.ToSlash(filepath.Join("users", "1", storage.ProfileFile)),
		filepath.ToSlash(filepath.Join("users", "1", "Chat_1.db")),
		filepath.ToSlash(filepath.Join("users", "1", "secret.key")),
		filepath.ToSlash(filepath.Join("users", "1", "universes", "demo", "universe.json")),
		filepath.ToSlash(filepath.Join("users", "1", "images", "1", "a.png")),
		filepath.ToSlash(filepath.Join("shared", "note.txt")),
		filepath.ToSlash(filepath.Join("defaults", "configs", "local.json")),
	} {
		if _, err := os.Stat(filepath.Join(outDir, rel)); err != nil {
			t.Fatalf("backup missing %s: %v", rel, err)
		}
	}
	read, err := storage.ReadBackupManifest(outDir)
	if err != nil {
		t.Fatalf("ReadBackupManifest: %v", err)
	}
	if read.CreatedAt == "" || len(read.Files) != len(manifest.Files) {
		t.Fatalf("manifest = %+v", read)
	}
	rows, err := storage.CheckData(ctx, outDir)
	if err != nil {
		t.Fatalf("CheckData: %v", err)
	}
	if len(rows) != 3 {
		t.Fatalf("backup databases = %d, want 3 (%+v)", len(rows), rows)
	}
	for _, row := range rows {
		if row.Integrity != "ok" {
			t.Fatalf("backup integrity = %+v", rows)
		}
	}
}
