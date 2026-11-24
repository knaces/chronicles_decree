package backup_test

import (
	"archive/zip"
	"bytes"
	"context"
	"database/sql"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"chronicles-decree/server/src/backup"
	"chronicles-decree/server/src/storage"

	_ "modernc.org/sqlite"
)

func seedData(t *testing.T) string {
	t.Helper()
	ctx := context.Background()
	dataDir := t.TempDir()
	system, err := storage.OpenSystem(dataDir)
	if err != nil {
		t.Fatalf("OpenSystem: %v", err)
	}
	userDir := filepath.Join(dataDir, "users", "1")
	if err := os.MkdirAll(userDir, 0o755); err != nil {
		t.Fatalf("user dir: %v", err)
	}
	profile, err := storage.Open(userDir)
	if err != nil {
		t.Fatalf("Open profile: %v", err)
	}
	if _, err := profile.CreateChat(ctx); err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	if err := os.MkdirAll(filepath.Join(dataDir, "shared"), 0o755); err != nil {
		t.Fatalf("shared dir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dataDir, "shared", "note.txt"), []byte("original"), 0o644); err != nil {
		t.Fatalf("write note: %v", err)
	}
	if err := profile.Close(); err != nil {
		t.Fatalf("close profile: %v", err)
	}
	if err := system.Close(); err != nil {
		t.Fatalf("close system: %v", err)
	}
	return dataDir
}

func TestManagerCreateListDownloadRestore(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	dataDir := seedData(t)
	m := backup.New(dataDir)

	created, err := m.Create(ctx)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if created.Name == "" || created.Files == 0 {
		t.Fatalf("created = %+v", created)
	}
	list, err := m.List()
	if err != nil || len(list) != 1 || list[0].Name != created.Name {
		t.Fatalf("List = %+v, %v", list, err)
	}
	summary, manifest, err := m.Get(created.Name)
	if err != nil || summary.Name != created.Name || manifest.Format != storage.BackupFormat {
		t.Fatalf("Get = %+v %+v %v", summary, manifest, err)
	}

	var zipped bytes.Buffer
	if err := m.WriteZip(&zipped, created.Name); err != nil {
		t.Fatalf("WriteZip: %v", err)
	}
	zr, err := zip.NewReader(bytes.NewReader(zipped.Bytes()), int64(zipped.Len()))
	if err != nil {
		t.Fatalf("zip reader: %v", err)
	}
	names := map[string]bool{}
	for _, file := range zr.File {
		names[file.Name] = true
	}
	if !names["manifest.json"] || !names[storage.SystemFile] {
		t.Fatalf("zip files = %v", names)
	}

	// Change the live data, stage the backup, and apply on the next start.
	if err := os.WriteFile(filepath.Join(dataDir, "shared", "note.txt"), []byte("changed"), 0o644); err != nil {
		t.Fatalf("write changed note: %v", err)
	}
	pending, err := m.StageRestore(ctx, created.Name)
	if err != nil {
		t.Fatalf("StageRestore: %v", err)
	}
	if pending.Source != created.Name {
		t.Fatalf("pending = %+v", pending)
	}
	if got, ok, err := m.Pending(); err != nil || !ok || got.Source != created.Name {
		t.Fatalf("Pending = %+v %v %v", got, ok, err)
	}
	if err := backup.ApplyPending(dataDir); err != nil {
		t.Fatalf("ApplyPending: %v", err)
	}
	body, err := os.ReadFile(filepath.Join(dataDir, "shared", "note.txt"))
	if err != nil || string(body) != "original" {
		t.Fatalf("restored note = %q, %v", body, err)
	}
	if _, ok, err := m.Pending(); err != nil || ok {
		t.Fatalf("pending after apply = %+v %v", pending, err)
	}
	if err := m.Delete(created.Name); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if _, _, err := m.Get(created.Name); err == nil {
		t.Fatal("deleted backup still readable")
	}
}

func TestApplyPendingRefusesAfterFailureMarker(t *testing.T) {
	t.Parallel()
	dataDir := t.TempDir()
	marker := filepath.Join(dataDir, "restore.failed.json")
	body := `{"state":{"stage":".restore-staging","old":".restore-old-1","phase":"moving_new"},"error":"boom","at":"2026-11-22T00:00:00Z"}`
	if err := os.WriteFile(marker, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	err := backup.ApplyPending(dataDir)
	if err == nil || !strings.Contains(err.Error(), "previous restore failed") {
		t.Fatalf("ApplyPending = %v, want a refused restore", err)
	}
	if _, statErr := os.Stat(marker); statErr != nil {
		t.Fatalf("failure marker removed: %v", statErr)
	}
}

func TestApplyPendingRollsBackInterruptedSwap(t *testing.T) {
	t.Parallel()
	dataDir := t.TempDir()
	oldDir := filepath.Join(dataDir, ".restore-old-1")
	stageDir := filepath.Join(dataDir, ".restore-staging")
	if err := os.MkdirAll(filepath.Join(oldDir, "shared"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(stageDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(oldDir, "shared", "note.txt"), []byte("live"), 0o644); err != nil {
		t.Fatal(err)
	}
	state := `{"stage":".restore-staging","old":".restore-old-1","phase":"moving_old","moved_old":["shared"]}`
	if err := os.WriteFile(filepath.Join(dataDir, "restore.state.json"), []byte(state), 0o600); err != nil {
		t.Fatal(err)
	}

	err := backup.ApplyPending(dataDir)
	if err == nil || !strings.Contains(err.Error(), "rolled back") {
		t.Fatalf("ApplyPending = %v, want a rolled-back notice", err)
	}
	body, readErr := os.ReadFile(filepath.Join(dataDir, "shared", "note.txt"))
	if readErr != nil || string(body) != "live" {
		t.Fatalf("live note after rollback = %q, %v", body, readErr)
	}
	if _, statErr := os.Stat(filepath.Join(dataDir, "restore.state.json")); !os.IsNotExist(statErr) {
		t.Fatalf("state marker survived rollback: %v", statErr)
	}
}

func TestManagerRejectsPathNames(t *testing.T) {
	t.Parallel()
	m := backup.New(t.TempDir())
	for _, name := range []string{"", ".", "..", "../escape", `a\b`} {
		if _, _, err := m.Get(name); err == nil {
			t.Fatalf("Get(%q) should fail", name)
		}
	}
}

func TestZipRoundTripContent(t *testing.T) {
	t.Parallel()
	dataDir := seedData(t)
	m := backup.New(dataDir)
	created, err := m.Create(context.Background())
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	var zipped bytes.Buffer
	if err := m.WriteZip(&zipped, created.Name); err != nil {
		t.Fatalf("WriteZip: %v", err)
	}
	zr, err := zip.NewReader(bytes.NewReader(zipped.Bytes()), int64(zipped.Len()))
	if err != nil {
		t.Fatalf("zip reader: %v", err)
	}
	var note string
	for _, file := range zr.File {
		if file.Name != "shared/note.txt" {
			continue
		}
		rc, err := file.Open()
		if err != nil {
			t.Fatalf("open zip entry: %v", err)
		}
		data, err := io.ReadAll(rc)
		_ = rc.Close()
		if err != nil {
			t.Fatalf("read zip entry: %v", err)
		}
		note = string(data)
	}
	if note != "original" {
		t.Fatalf("zip note = %q", note)
	}
}

// TestStageRestoreRejectsNewerSchema pins A-18: a snapshot written by a newer
// build is refused before it replaces live data.
func TestStageRestoreRejectsNewerSchema(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	dataDir := seedData(t)
	m := backup.New(dataDir)
	created, err := m.Create(ctx)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	path := filepath.Join(m.Root(), created.Name, storage.SystemFile)
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatalf("open snapshot: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO schema_version (version) VALUES (?)`, 999); err != nil {
		_ = db.Close()
		t.Fatalf("bump snapshot schema: %v", err)
	}
	if err := db.Close(); err != nil {
		t.Fatalf("close snapshot: %v", err)
	}
	if _, err := m.StageRestore(ctx, created.Name); err == nil || !strings.Contains(err.Error(), "newer than this build") {
		t.Fatalf("StageRestore = %v, want a newer-schema refusal", err)
	}
	if _, ok, err := m.Pending(); err != nil || ok {
		t.Fatalf("pending after refusal = %v, %v", ok, err)
	}
	if _, err := os.Stat(filepath.Join(dataDir, ".restore-staging")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("staging survived refusal: %v", err)
	}
}
