package backup

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

func TestBackupRestoreNameLookupFailure(t *testing.T) {
	for _, base := range []string{testClock().Format(nameTimeLayout), oldPrefix + "1"} {
		calls := 0
		_, err := availableName(t.TempDir(), base, func(string) (os.FileInfo, error) {
			calls++
			if calls > 1 {
				t.Fatal("retried a failed filesystem lookup")
			}
			return nil, os.ErrPermission
		})
		if !errors.Is(err, os.ErrPermission) || !strings.Contains(err.Error(), base) {
			t.Fatalf("lookup failure = %v", err)
		}
	}
}

func readFileString(t *testing.T, path string) string {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	return string(raw)
}

func assertStageRejected(t *testing.T, m *Manager, dataDir, backupName string) error {
	t.Helper()
	_, err := m.StageRestore(context.Background(), backupName)
	if err == nil {
		t.Fatalf("StageRestore(%q) succeeded, want error", backupName)
	}
	if _, ok, perr := m.Pending(); perr != nil || ok {
		t.Fatalf("pending after rejection = %v, %v", ok, perr)
	}
	if _, statErr := os.Stat(filepath.Join(dataDir, stagingName)); !errors.Is(statErr, os.ErrNotExist) {
		t.Fatalf("staging directory survived rejection: %v", statErr)
	}
	if _, statErr := os.Stat(filepath.Join(dataDir, stagingTempName)); !errors.Is(statErr, os.ErrNotExist) {
		t.Fatalf("staging temp directory survived rejection: %v", statErr)
	}
	if _, statErr := os.Stat(filepath.Join(dataDir, restoreStateName)); !errors.Is(statErr, os.ErrNotExist) {
		t.Fatalf("restore state survived rejection: %v", statErr)
	}
	if _, statErr := os.Stat(filepath.Join(dataDir, restoreFailedName)); !errors.Is(statErr, os.ErrNotExist) {
		t.Fatalf("restore failure marker survived rejection: %v", statErr)
	}
	return err
}

func TestStageRestoreRejectsChecksumMismatch(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	m := newTestManager(f.dataDir, f.systemDB, nil, Options{})
	created, err := m.Create(ctx)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	notePath := filepath.Join(m.Root(), created.Name, "shared", "note.txt")
	if err := os.WriteFile(notePath, []byte("tampered"), 0o644); err != nil {
		t.Fatal(err)
	}
	err = assertStageRejected(t, m, f.dataDir, created.Name)
	if !apperr.Is(err, apperr.CodeValidation) || !strings.Contains(err.Error(), "checksum") {
		t.Fatalf("StageRestore error = %v, want checksum validation", err)
	}
	if got := readFileString(t, filepath.Join(f.dataDir, "shared", "note.txt")); got != "original" {
		t.Fatalf("live note = %q, want untouched", got)
	}
}

func TestStageRestoreRejectsNewerSchema(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	m := newTestManager(f.dataDir, f.systemDB, nil, Options{})
	created, err := m.Create(ctx)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	upgradeBackupSystemSchema(t, filepath.Join(m.Root(), created.Name), 999)
	err = assertStageRejected(t, m, f.dataDir, created.Name)
	if !errors.Is(err, storage.ErrSchemaTooNew) {
		t.Fatalf("StageRestore error = %v, want ErrSchemaTooNew cause", err)
	}
	if !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("StageRestore error = %v, want validation code", err)
	}
	if got := readFileString(t, filepath.Join(f.dataDir, "shared", "note.txt")); got != "original" {
		t.Fatalf("live note = %q, want untouched", got)
	}
}

func TestStageRestoreRejectsUnsafeManifestPaths(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	m := newTestManager(f.dataDir, f.systemDB, nil, Options{})
	created, err := m.Create(ctx)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	backupDir := filepath.Join(m.Root(), created.Name)
	original, err := os.ReadFile(filepath.Join(backupDir, manifestName))
	if err != nil {
		t.Fatal(err)
	}
	cases := []string{
		"../escape.txt",
		"/absolute.txt",
		`windows\path.txt`,
		"nul\x00byte.txt",
		"manifest.json",
		"backups/evil.txt",
		".restore-staging/evil.txt",
		"users/acct1/profile.db-wal",
		"shared/../escape.txt",
	}
	for _, badPath := range cases {
		var manifest Manifest
		if err := json.Unmarshal(original, &manifest); err != nil {
			t.Fatalf("unmarshal manifest: %v", err)
		}
		manifest.Files[0].Path = badPath
		raw, err := json.MarshalIndent(manifest, "", "  ")
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(backupDir, manifestName), append(raw, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
		err = assertStageRejected(t, m, f.dataDir, created.Name)
		if !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("path %q error = %v, want validation", badPath, err)
		}
		if err := os.WriteFile(filepath.Join(backupDir, manifestName), original, 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func TestStageRestoreRejectsFormatVersionAndUnknownDB(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	m := newTestManager(f.dataDir, f.systemDB, nil, Options{})
	created, err := m.Create(ctx)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	backupDir := filepath.Join(m.Root(), created.Name)

	t.Run("format", func(t *testing.T) {
		mutateManifest(t, backupDir, func(mm *Manifest) { mm.Format = "other" })
		err := assertStageRejected(t, m, f.dataDir, created.Name)
		if !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("error = %v, want validation", err)
		}
		mutateManifest(t, backupDir, func(mm *Manifest) { mm.Format = Format })
	})
	t.Run("version", func(t *testing.T) {
		mutateManifest(t, backupDir, func(mm *Manifest) { mm.Version = Version + 1 })
		err := assertStageRejected(t, m, f.dataDir, created.Name)
		if !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("error = %v, want validation", err)
		}
		mutateManifest(t, backupDir, func(mm *Manifest) { mm.Version = Version })
	})
	t.Run("unknown db path", func(t *testing.T) {
		addManifestEntry(t, backupDir, "shared/evil.db", []byte("not a db"))
		err := assertStageRejected(t, m, f.dataDir, created.Name)
		if !apperr.Is(err, apperr.CodeValidation) || !strings.Contains(err.Error(), "unknown database path") {
			t.Fatalf("error = %v, want unknown database path validation", err)
		}
	})
}

func TestStageRestoreRejectsMissingAndUnexpectedFiles(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	m := newTestManager(f.dataDir, f.systemDB, nil, Options{})
	created, err := m.Create(ctx)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	backupDir := filepath.Join(m.Root(), created.Name)
	notePath := filepath.Join(backupDir, "shared", "note.txt")
	original, err := os.ReadFile(notePath)
	if err != nil {
		t.Fatal(err)
	}

	if err := os.Remove(notePath); err != nil {
		t.Fatal(err)
	}
	err = assertStageRejected(t, m, f.dataDir, created.Name)
	if !apperr.Is(err, apperr.CodeValidation) || !strings.Contains(err.Error(), "missing") {
		t.Fatalf("missing file error = %v", err)
	}
	if err := os.WriteFile(notePath, original, 0o644); err != nil {
		t.Fatal(err)
	}

	extra := filepath.Join(backupDir, "shared", "extra.txt")
	if err := os.WriteFile(extra, []byte("extra"), 0o644); err != nil {
		t.Fatal(err)
	}
	err = assertStageRejected(t, m, f.dataDir, created.Name)
	if !apperr.Is(err, apperr.CodeValidation) || !strings.Contains(err.Error(), "unexpected") {
		t.Fatalf("extra file error = %v", err)
	}
	_ = os.Remove(extra)

	if err := os.WriteFile(filepath.Join(backupDir, manifestName), []byte("{broken"), 0o644); err != nil {
		t.Fatal(err)
	}
	err = assertStageRejected(t, m, f.dataDir, created.Name)
	if !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("corrupt manifest error = %v", err)
	}
}

func TestStageRestorePendingSidecarsAndApplyHappy(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	m := newTestManager(f.dataDir, f.systemDB, nil, Options{})
	created, err := m.Create(ctx)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	pending, err := m.StageRestore(ctx, created.Name)
	if err != nil {
		t.Fatalf("StageRestore: %v", err)
	}
	wantPending := PendingRestore{Source: created.Name, Staged: stagingName, CreatedAt: testClock().UnixMilli()}
	if pending != wantPending {
		t.Fatalf("pending = %+v, want %+v", pending, wantPending)
	}
	got, ok, err := m.Pending()
	if err != nil || !ok || got != wantPending {
		t.Fatalf("Pending = %+v %v %v", got, ok, err)
	}
	stageDir := filepath.Join(f.dataDir, stagingName)
	if _, err := os.Stat(filepath.Join(stageDir, "users", "acct1", "profile.db-wal")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("staged sidecar survived: %v", err)
	}
	if _, err := os.Stat(filepath.Join(stageDir, "users", "acct1", "profile.db-shm")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("staged shm survived: %v", err)
	}

	// Live data changes and extra files are replaced by the staged snapshot.
	if err := os.WriteFile(filepath.Join(f.dataDir, "shared", "note.txt"), []byte("changed"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.dataDir, "extra.txt"), []byte("extra"), 0o644); err != nil {
		t.Fatal(err)
	}
	// Operator files in backups/ and stale skipped entries remain in place.
	if err := os.WriteFile(filepath.Join(m.Root(), "operator.txt"), []byte("keep"), 0o644); err != nil {
		t.Fatal(err)
	}
	staleOld := filepath.Join(f.dataDir, ".restore-old-keep")
	if err := os.MkdirAll(staleOld, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(staleOld, "keep.txt"), []byte("keep"), 0o644); err != nil {
		t.Fatal(err)
	}

	if err := f.systemDB.Close(); err != nil {
		t.Fatalf("close system db: %v", err)
	}
	if err := ApplyPending(ctx, f.dataDir); err != nil {
		t.Fatalf("ApplyPending: %v", err)
	}
	if got := readFileString(t, filepath.Join(f.dataDir, "shared", "note.txt")); got != "original" {
		t.Fatalf("restored note = %q, want original", got)
	}
	if _, err := os.Stat(filepath.Join(f.dataDir, "extra.txt")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("extra live file survived swap: %v", err)
	}
	if _, ok, err := m.Pending(); err != nil || ok {
		t.Fatalf("Pending after apply = %v, %v", ok, err)
	}
	for _, gone := range []string{
		filepath.Join(f.dataDir, stagingName),
		filepath.Join(f.dataDir, stagingTempName),
		filepath.Join(f.dataDir, restoreStateName),
		filepath.Join(f.dataDir, restoreFailedName),
		filepath.Join(f.dataDir, "users", "acct1", "profile.db-wal"),
		filepath.Join(f.dataDir, "users", "acct1", "profile.db-shm"),
	} {
		if _, err := os.Stat(gone); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("%s survived apply: %v", gone, err)
		}
	}
	if got := readFileString(t, filepath.Join(m.Root(), "operator.txt")); got != "keep" {
		t.Fatalf("backups operator file = %q", got)
	}
	if _, _, err := m.Get(created.Name); err != nil {
		t.Fatalf("backup archive lost after restore: %v", err)
	}
	if got := readFileString(t, filepath.Join(staleOld, "keep.txt")); got != "keep" {
		t.Fatalf("stale old dir = %q", got)
	}
	if value, ok := readSystemConfigValue(t, filepath.Join(f.dataDir, systemFile), "backup_test"); !ok || value != `"live"` {
		t.Fatalf("restored system config = %q ok=%v", value, ok)
	}
	if !profileHasSeedMarker(t, filepath.Join(f.dataDir, "users", "acct1", "profile.db"), "fixture") {
		t.Fatal("restored profile missing fixture marker")
	}
	cdb, err := storage.Open(ctx, filepath.Join(f.dataDir, "users", "acct1", "chats", "Chat_1.db"), storage.Chat)
	if err != nil {
		t.Fatalf("open restored chat db: %v", err)
	}
	_ = cdb.Close()
}

func TestStageRestoreLatestWinsAndKeepsPreviousOnFailure(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	now := testClock()
	m := newTestManager(f.dataDir, f.systemDB, nil, Options{Clock: func() time.Time { return now }})
	first, err := m.Create(ctx)
	if err != nil {
		t.Fatalf("Create first: %v", err)
	}
	if err := os.WriteFile(filepath.Join(f.dataDir, "shared", "note.txt"), []byte("second"), 0o644); err != nil {
		t.Fatal(err)
	}
	now = now.Add(time.Second)
	second, err := m.Create(ctx)
	if err != nil {
		t.Fatalf("Create second: %v", err)
	}

	if _, err := m.StageRestore(ctx, first.Name); err != nil {
		t.Fatalf("Stage first: %v", err)
	}
	// Block the final marker write after the replacement passes validation.
	blocker := filepath.Join(f.dataDir, pendingName+".tmp")
	if err := os.Mkdir(blocker, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := m.StageRestore(ctx, second.Name); err == nil {
		t.Fatal("replacement succeeded without publishing its marker")
	}
	if old, ok, err := m.Pending(); err != nil || !ok || old.Source != first.Name ||
		readFileString(t, filepath.Join(f.dataDir, old.Staged, "shared", "note.txt")) != "original" {
		t.Fatalf("first stage lost: %+v %v", old, err)
	}
	if err := os.Remove(blocker); err != nil {
		t.Fatal(err)
	}
	if _, err := m.StageRestore(ctx, second.Name); err != nil {
		t.Fatalf("Stage second: %v", err)
	}
	got, ok, err := m.Pending()
	if err != nil || !ok || got.Source != second.Name {
		t.Fatalf("Pending after replace = %+v %v %v", got, ok, err)
	}
	stagedNote := readFileString(t, filepath.Join(f.dataDir, got.Staged, "shared", "note.txt"))
	if stagedNote != "second" {
		t.Fatalf("staged note = %q, want second", stagedNote)
	}

	// A failed replacement leaves the existing pending restore intact.
	if err := os.WriteFile(filepath.Join(m.Root(), second.Name, "shared", "note.txt"), []byte("corrupt"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := m.StageRestore(ctx, second.Name); err == nil {
		t.Fatal("StageRestore corrupt succeeded")
	}
	got, ok, err = m.Pending()
	if err != nil || !ok || got.Source != second.Name {
		t.Fatalf("Pending after failed replace = %+v %v %v", got, ok, err)
	}
	if _, err := os.Stat(filepath.Join(f.dataDir, got.Staged, "shared", "note.txt")); err != nil {
		t.Fatalf("previous staging lost: %v", err)
	}
	if err := f.systemDB.Close(); err != nil {
		t.Fatal(err)
	}
	if err := ApplyPending(ctx, f.dataDir); err != nil {
		t.Fatal(err)
	}
	if readFileString(t, filepath.Join(f.dataDir, "shared", "note.txt")) != "second" {
		t.Fatal("startup selected the wrong stage")
	}
}

func TestStageRestoreRejectsActiveSwapOrFailureMarkers(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	m := newTestManager(f.dataDir, f.systemDB, nil, Options{})
	created, err := m.Create(ctx)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	statePath := filepath.Join(f.dataDir, restoreStateName)
	if err := os.WriteFile(statePath, []byte(`{"stage":".restore-staging","old":".restore-old-1","phase":"moving_old"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := m.StageRestore(ctx, created.Name); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("Stage with state = %v, want conflict", err)
	}
	if got := readFileString(t, statePath); !strings.Contains(got, "moving_old") {
		t.Fatalf("state marker overwritten: %q", got)
	}
	if err := os.Remove(statePath); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.dataDir, restoreFailedName), []byte(`{"error":"boom","at":1}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := m.StageRestore(ctx, created.Name); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("Stage with failed marker = %v, want conflict", err)
	}
}

func TestPendingRejectsInvalidMarkers(t *testing.T) {
	f := newFixture(t)
	m := newTestManager(f.dataDir, f.systemDB, nil, Options{})
	marker := filepath.Join(f.dataDir, pendingName)
	if err := os.WriteFile(marker, []byte("{broken"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := m.Pending(); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Pending corrupt = %v, want validation", err)
	}
	bad := `{"source":"../evil","staged":".restore-staging","created_at":1}`
	if err := os.WriteFile(marker, []byte(bad), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := m.Pending(); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Pending bad source = %v, want validation", err)
	}
	badStaged := `{"source":"20260102-030405","staged":"users","created_at":1}`
	if err := os.WriteFile(marker, []byte(badStaged), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := m.Pending(); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Pending bad staged = %v, want validation", err)
	}
}

func TestApplyPendingMissingMarkerNoop(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	if err := ApplyPending(ctx, dataDir); err != nil {
		t.Fatalf("ApplyPending empty = %v, want nil", err)
	}
	if err := os.MkdirAll(filepath.Join(dataDir, backupsDir, "keep"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := ApplyPending(ctx, dataDir); err != nil {
		t.Fatalf("ApplyPending with backups = %v, want nil", err)
	}
}

func TestApplyPendingDonePhaseCleanup(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dataDir, "shared"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dataDir, "shared", "note.txt"), []byte("keep"), 0o644); err != nil {
		t.Fatal(err)
	}
	stageDir := filepath.Join(dataDir, stagingName)
	oldDir := filepath.Join(dataDir, ".restore-old-1")
	if err := os.MkdirAll(stageDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(oldDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(stageDir, "staged.txt"), []byte("staged"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(oldDir, "old.txt"), []byte("old"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := writePendingMarker(dataDir, PendingRestore{Source: "20260102-030405", Staged: stagingName, CreatedAt: 1}); err != nil {
		t.Fatal(err)
	}
	if err := writeRestoreState(dataDir, RestoreState{Stage: stagingName, Old: ".restore-old-1", Phase: restorePhaseDone}); err != nil {
		t.Fatal(err)
	}
	if err := ApplyPending(ctx, dataDir); err != nil {
		t.Fatalf("ApplyPending done cleanup = %v", err)
	}
	if got := readFileString(t, filepath.Join(dataDir, "shared", "note.txt")); got != "keep" {
		t.Fatalf("live note = %q", got)
	}
	for _, gone := range []string{stageDir, oldDir, filepath.Join(dataDir, pendingName), filepath.Join(dataDir, restoreStateName), filepath.Join(dataDir, restoreFailedName)} {
		if _, err := os.Stat(gone); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("%s survived done cleanup: %v", gone, err)
		}
	}
}

func TestApplyPendingInterruptedSwapRollback(t *testing.T) {
	ctx := context.Background()

	t.Run("moving_old", func(t *testing.T) {
		dataDir := t.TempDir()
		oldDir := filepath.Join(dataDir, ".restore-old-1")
		stageDir := filepath.Join(dataDir, stagingName)
		if err := os.MkdirAll(filepath.Join(oldDir, "shared"), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(stageDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(oldDir, "shared", "note.txt"), []byte("live"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := writeRestoreState(dataDir, RestoreState{
			Stage: stagingName, Old: ".restore-old-1", Phase: restorePhaseMovingOld, MovedOld: []string{"shared"},
		}); err != nil {
			t.Fatal(err)
		}
		// Simulate a failed journal replacement after shared has moved.
		if err := replaceMarker(restoreStatePath(dataDir), []byte("{}"), func(string, string) error {
			return os.ErrPermission
		}); !errors.Is(err, os.ErrPermission) {
			t.Fatalf("journal replacement = %v", err)
		}
		err := ApplyPending(ctx, dataDir)
		if err == nil || !strings.Contains(err.Error(), "rolled back") || !strings.Contains(err.Error(), "restart") {
			t.Fatalf("ApplyPending = %v, want rolled-back restart error", err)
		}
		if got := readFileString(t, filepath.Join(dataDir, "shared", "note.txt")); got != "live" {
			t.Fatalf("live note after rollback = %q", got)
		}
		for _, gone := range []string{filepath.Join(dataDir, restoreStateName), oldDir, filepath.Join(dataDir, restoreFailedName)} {
			if _, err := os.Stat(gone); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("%s survived rollback: %v", gone, err)
			}
		}
	})

	t.Run("moving_new", func(t *testing.T) {
		dataDir := t.TempDir()
		oldDir := filepath.Join(dataDir, ".restore-old-1")
		stageDir := filepath.Join(dataDir, stagingName)
		if err := os.MkdirAll(filepath.Join(dataDir, "users"), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dataDir, "users", "new.txt"), []byte("new"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(filepath.Join(oldDir, "shared"), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(oldDir, "shared", "old.txt"), []byte("old"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(stageDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := writeRestoreState(dataDir, RestoreState{
			Stage: stagingName, Old: ".restore-old-1", Phase: restorePhaseMovingNew,
			MovedOld: []string{"shared"}, MovedNew: []string{"users"},
		}); err != nil {
			t.Fatal(err)
		}
		err := ApplyPending(ctx, dataDir)
		if err == nil || !strings.Contains(err.Error(), "rolled back") {
			t.Fatalf("ApplyPending = %v, want rolled-back error", err)
		}
		if got := readFileString(t, filepath.Join(dataDir, "shared", "old.txt")); got != "old" {
			t.Fatalf("live old entry after rollback = %q", got)
		}
		if _, err := os.Stat(filepath.Join(dataDir, "users")); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("new entry survived rollback: %v", err)
		}
		if got := readFileString(t, filepath.Join(stageDir, "users", "new.txt")); got != "new" {
			t.Fatalf("staged new entry after rollback = %q", got)
		}
		for _, gone := range []string{filepath.Join(dataDir, restoreStateName), oldDir, filepath.Join(dataDir, restoreFailedName)} {
			if _, err := os.Stat(gone); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("%s survived rollback: %v", gone, err)
			}
		}
	})
}

func TestApplyPendingRollbackFailureWritesFailedMarker(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	oldDir := filepath.Join(dataDir, ".restore-old-1")
	stageDir := filepath.Join(dataDir, stagingName)
	if err := os.MkdirAll(filepath.Join(dataDir, "users"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dataDir, "users", "new.txt"), []byte("new"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(stageDir, "users"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(stageDir, "users", "stage.txt"), []byte("stage"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(oldDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := writeRestoreState(dataDir, RestoreState{
		Stage: stagingName, Old: ".restore-old-1", Phase: restorePhaseMovingNew, MovedNew: []string{"users"},
	}); err != nil {
		t.Fatal(err)
	}
	err := ApplyPending(ctx, dataDir)
	if err == nil || !strings.Contains(err.Error(), "could not be rolled back") {
		t.Fatalf("ApplyPending = %v, want rollback failure", err)
	}
	failedPath := filepath.Join(dataDir, restoreFailedName)
	raw, readErr := os.ReadFile(failedPath)
	if readErr != nil {
		t.Fatalf("failure marker missing: %v", readErr)
	}
	var failure RestoreFailure
	if err := json.Unmarshal(raw, &failure); err != nil {
		t.Fatalf("decode failure marker: %v", err)
	}
	if failure.State.Phase != restorePhaseMovingNew || failure.Error == "" || failure.At <= 0 {
		t.Fatalf("failure marker = %+v", failure)
	}
	// Next start refuses and preserves the marker.
	err = ApplyPending(ctx, dataDir)
	if err == nil || !strings.Contains(err.Error(), "previous restore failed") || !strings.Contains(err.Error(), restoreFailedName) {
		t.Fatalf("second ApplyPending = %v, want refusal naming marker", err)
	}
	if _, statErr := os.Stat(failedPath); statErr != nil {
		t.Fatalf("failure marker removed: %v", statErr)
	}
}

func TestApplyPendingFailureMarkerStringTimestampAndCorrupt(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	marker := filepath.Join(dataDir, restoreFailedName)
	legacy := `{"state":{"stage":".restore-staging","old":".restore-old-1","phase":"moving_new"},"error":"boom","at":"2026-11-22T00:00:00Z"}`
	if err := os.WriteFile(marker, []byte(legacy), 0o600); err != nil {
		t.Fatal(err)
	}
	err := ApplyPending(ctx, dataDir)
	if err == nil || !strings.Contains(err.Error(), "previous restore failed") || !strings.Contains(err.Error(), "boom") {
		t.Fatalf("ApplyPending = %v, want refused failure marker", err)
	}
	if _, statErr := os.Stat(marker); statErr != nil {
		t.Fatalf("failure marker removed: %v", statErr)
	}
	if err := os.WriteFile(marker, []byte("{broken"), 0o600); err != nil {
		t.Fatal(err)
	}
	err = ApplyPending(ctx, dataDir)
	if err == nil || !strings.Contains(err.Error(), "previous restore failed") || !strings.Contains(err.Error(), restoreFailedName) {
		t.Fatalf("ApplyPending corrupt marker = %v, want refusal naming marker", err)
	}
}

func TestApplyPendingRejectsInvalidStage(t *testing.T) {
	ctx := context.Background()

	t.Run("checksum mismatch", func(t *testing.T) {
		f := newFixture(t)
		m := newTestManager(f.dataDir, f.systemDB, nil, Options{})
		created, err := m.Create(ctx)
		if err != nil {
			t.Fatalf("Create: %v", err)
		}
		if err := os.WriteFile(filepath.Join(f.dataDir, "shared", "note.txt"), []byte("live-changed"), 0o644); err != nil {
			t.Fatal(err)
		}
		if _, err := m.StageRestore(ctx, created.Name); err != nil {
			t.Fatalf("StageRestore: %v", err)
		}
		stageNote := filepath.Join(f.dataDir, stagingName, "shared", "note.txt")
		if err := os.WriteFile(stageNote, []byte("tampered"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := f.systemDB.Close(); err != nil {
			t.Fatal(err)
		}
		err = ApplyPending(ctx, f.dataDir)
		if err == nil || !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("ApplyPending = %v, want validation error", err)
		}
		if got := readFileString(t, filepath.Join(f.dataDir, "shared", "note.txt")); got != "live-changed" {
			t.Fatalf("live note = %q, want untouched", got)
		}
		if _, ok, perr := m.Pending(); perr != nil || ok {
			t.Fatalf("pending after rejection = %v, %v", ok, perr)
		}
		if _, statErr := os.Stat(filepath.Join(f.dataDir, stagingName)); !errors.Is(statErr, os.ErrNotExist) {
			t.Fatalf("staging survived rejection: %v", statErr)
		}
	})

	t.Run("newer schema", func(t *testing.T) {
		f := newFixture(t)
		m := newTestManager(f.dataDir, f.systemDB, nil, Options{})
		created, err := m.Create(ctx)
		if err != nil {
			t.Fatalf("Create: %v", err)
		}
		if err := os.WriteFile(filepath.Join(f.dataDir, "shared", "note.txt"), []byte("live-changed"), 0o644); err != nil {
			t.Fatal(err)
		}
		if _, err := m.StageRestore(ctx, created.Name); err != nil {
			t.Fatalf("StageRestore: %v", err)
		}
		upgradeBackupSystemSchema(t, filepath.Join(f.dataDir, stagingName), 999)
		if err := f.systemDB.Close(); err != nil {
			t.Fatal(err)
		}
		err = ApplyPending(ctx, f.dataDir)
		if err == nil || !errors.Is(err, storage.ErrSchemaTooNew) {
			t.Fatalf("ApplyPending = %v, want ErrSchemaTooNew cause", err)
		}
		if got := readFileString(t, filepath.Join(f.dataDir, "shared", "note.txt")); got != "live-changed" {
			t.Fatalf("live note = %q, want untouched", got)
		}
		if _, ok, perr := m.Pending(); perr != nil || ok {
			t.Fatalf("pending after rejection = %v, %v", ok, perr)
		}
		if _, statErr := os.Stat(filepath.Join(f.dataDir, stagingName)); !errors.Is(statErr, os.ErrNotExist) {
			t.Fatalf("staging survived rejection: %v", statErr)
		}
	})

	t.Run("unexpected stage file", func(t *testing.T) {
		f := newFixture(t)
		m := newTestManager(f.dataDir, f.systemDB, nil, Options{})
		created, err := m.Create(ctx)
		if err != nil {
			t.Fatalf("Create: %v", err)
		}
		if err := os.WriteFile(filepath.Join(f.dataDir, "shared", "note.txt"), []byte("live-changed"), 0o644); err != nil {
			t.Fatal(err)
		}
		if _, err := m.StageRestore(ctx, created.Name); err != nil {
			t.Fatalf("StageRestore: %v", err)
		}
		if err := os.WriteFile(filepath.Join(f.dataDir, stagingName, "extra.txt"), []byte("extra"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := f.systemDB.Close(); err != nil {
			t.Fatal(err)
		}
		err = ApplyPending(ctx, f.dataDir)
		if err == nil || !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("ApplyPending = %v, want validation error", err)
		}
		if got := readFileString(t, filepath.Join(f.dataDir, "shared", "note.txt")); got != "live-changed" {
			t.Fatalf("live note = %q, want untouched", got)
		}
		if _, ok, perr := m.Pending(); perr != nil || ok {
			t.Fatalf("pending after rejection = %v, %v", ok, perr)
		}
	})
}

func TestStageRestoreRejectsSidecarFilesInBackup(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	m := newTestManager(f.dataDir, f.systemDB, nil, Options{})
	created, err := m.Create(ctx)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	backupDir := filepath.Join(m.Root(), created.Name)
	userBackup := filepath.Join(backupDir, "users", "acct1")
	if err := os.WriteFile(filepath.Join(userBackup, "profile.db-wal"), []byte("wal"), 0o644); err != nil {
		t.Fatal(err)
	}
	err = assertStageRejected(t, m, f.dataDir, created.Name)
	if !apperr.Is(err, apperr.CodeValidation) || !strings.Contains(err.Error(), "unexpected") {
		t.Fatalf("sidecar backup error = %v, want unexpected file validation", err)
	}
}

func TestApplyPendingRecoversUnjournaledOldEntryWithoutDeleting(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	oldDir := filepath.Join(dataDir, ".restore-old-1")
	stageDir := filepath.Join(dataDir, stagingName)
	if err := os.MkdirAll(filepath.Join(oldDir, "shared"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(oldDir, "shared", "note.txt"), []byte("live"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(stageDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := writeRestoreState(dataDir, RestoreState{
		Stage: stagingName, Old: ".restore-old-1", Phase: restorePhaseMovingOld,
	}); err != nil {
		t.Fatal(err)
	}
	err := ApplyPending(ctx, dataDir)
	if err == nil || !strings.Contains(err.Error(), "rolled back") {
		t.Fatalf("ApplyPending = %v, want rolled-back error", err)
	}
	if got := readFileString(t, filepath.Join(dataDir, "shared", "note.txt")); got != "live" {
		t.Fatalf("unjournaled old entry not recovered: %q", got)
	}
	if _, statErr := os.Stat(oldDir); !errors.Is(statErr, os.ErrNotExist) {
		t.Fatalf("empty old dir survived rollback: %v", statErr)
	}
	if _, statErr := os.Stat(restoreFailedPath(dataDir)); !errors.Is(statErr, os.ErrNotExist) {
		t.Fatalf("failure marker written after clean rollback: %v", statErr)
	}
}

func TestApplyPendingJournalIntentBeforeRenameCrashWindows(t *testing.T) {
	ctx := context.Background()

	t.Run("moving_old intent journaled after rename", func(t *testing.T) {
		dataDir := t.TempDir()
		oldDir := filepath.Join(dataDir, ".restore-old-1")
		stageDir := filepath.Join(dataDir, stagingName)
		if err := os.MkdirAll(filepath.Join(oldDir, "shared"), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(oldDir, "shared", "note.txt"), []byte("live"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(stageDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := writeRestoreState(dataDir, RestoreState{
			Stage: stagingName, Old: ".restore-old-1", Phase: restorePhaseMovingOld,
			MovedOld: []string{"shared"},
		}); err != nil {
			t.Fatal(err)
		}
		if err := ApplyPending(ctx, dataDir); err == nil || !strings.Contains(err.Error(), "rolled back") {
			t.Fatalf("ApplyPending = %v, want rolled-back error", err)
		}
		if got := readFileString(t, filepath.Join(dataDir, "shared", "note.txt")); got != "live" {
			t.Fatalf("live note after rollback = %q", got)
		}
	})

	t.Run("moving_old intent journaled before rename", func(t *testing.T) {
		dataDir := t.TempDir()
		oldDir := filepath.Join(dataDir, ".restore-old-1")
		stageDir := filepath.Join(dataDir, stagingName)
		if err := os.MkdirAll(filepath.Join(dataDir, "shared"), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dataDir, "shared", "note.txt"), []byte("live"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(oldDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(stageDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := writeRestoreState(dataDir, RestoreState{
			Stage: stagingName, Old: ".restore-old-1", Phase: restorePhaseMovingOld,
			MovedOld: []string{"shared"},
		}); err != nil {
			t.Fatal(err)
		}
		if err := ApplyPending(ctx, dataDir); err == nil || !strings.Contains(err.Error(), "rolled back") {
			t.Fatalf("ApplyPending = %v, want rolled-back error", err)
		}
		if got := readFileString(t, filepath.Join(dataDir, "shared", "note.txt")); got != "live" {
			t.Fatalf("live note after pre-rename crash rollback = %q", got)
		}
	})

	t.Run("moving_new intent journaled after rename", func(t *testing.T) {
		dataDir := t.TempDir()
		oldDir := filepath.Join(dataDir, ".restore-old-1")
		stageDir := filepath.Join(dataDir, stagingName)
		if err := os.MkdirAll(filepath.Join(dataDir, "users"), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dataDir, "users", "new.txt"), []byte("new"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(oldDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(stageDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := writeRestoreState(dataDir, RestoreState{
			Stage: stagingName, Old: ".restore-old-1", Phase: restorePhaseMovingNew,
			MovedNew: []string{"users"},
		}); err != nil {
			t.Fatal(err)
		}
		if err := ApplyPending(ctx, dataDir); err == nil || !strings.Contains(err.Error(), "rolled back") {
			t.Fatalf("ApplyPending = %v, want rolled-back error", err)
		}
		if _, err := os.Stat(filepath.Join(dataDir, "users")); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("new entry survived rollback: %v", err)
		}
		if got := readFileString(t, filepath.Join(stageDir, "users", "new.txt")); got != "new" {
			t.Fatalf("staged new entry after rollback = %q", got)
		}
	})
}

func TestApplyPendingRollbackFailurePreservesUnjournaledOldEntry(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	oldDir := filepath.Join(dataDir, ".restore-old-1")
	stageDir := filepath.Join(dataDir, stagingName)
	if err := os.MkdirAll(filepath.Join(oldDir, "shared"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(oldDir, "shared", "old.txt"), []byte("old"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dataDir, "shared"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dataDir, "shared", "new.txt"), []byte("new"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(stageDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := writeRestoreState(dataDir, RestoreState{
		Stage: stagingName, Old: ".restore-old-1", Phase: restorePhaseMovingOld,
	}); err != nil {
		t.Fatal(err)
	}
	err := ApplyPending(ctx, dataDir)
	if err == nil || !strings.Contains(err.Error(), "could not be rolled back") {
		t.Fatalf("ApplyPending = %v, want rollback failure", err)
	}
	if got := readFileString(t, filepath.Join(oldDir, "shared", "old.txt")); got != "old" {
		t.Fatalf("unjournaled old entry deleted on failed rollback: %q", got)
	}
	if _, statErr := os.Stat(restoreFailedPath(dataDir)); statErr != nil {
		t.Fatalf("failure marker missing: %v", statErr)
	}
}

func copyFileForTest(t *testing.T, src, dst string) {
	t.Helper()
	data, err := os.ReadFile(src)
	if err != nil {
		t.Fatalf("read %s: %v", src, err)
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dst, data, 0o644); err != nil {
		t.Fatalf("write %s: %v", dst, err)
	}
}

func TestBackupRestoreRoundtripPreservesWALCommittedData(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	sys, err := storage.Open(ctx, filepath.Join(dataDir, systemFile), storage.System)
	if err != nil {
		t.Fatalf("open system: %v", err)
	}
	if err := sys.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx,
			`INSERT INTO system_config (key, value_json, created_at, updated_at, revision) VALUES ('wal_test','"live"',1,1,1)`)
		return err
	}); err != nil {
		t.Fatalf("write system: %v", err)
	}

	// Create a real WAL-mode profile database and copy its main + WAL/SHM
	// files while the committed row is still only in the WAL, producing a
	// closed-profile database with WAL-only committed data.
	srcDir := t.TempDir()
	openPath := filepath.Join(srcDir, "profile.db")
	pdb, err := storage.Open(ctx, openPath, storage.Profile)
	if err != nil {
		t.Fatalf("open source profile: %v", err)
	}
	if err := pdb.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO seed_marker (catalog_hash, skipped_at) VALUES ('wal-committed', 1)`)
		return err
	}); err != nil {
		_ = pdb.Close()
		t.Fatalf("write source profile: %v", err)
	}
	walInfo, err := os.Stat(openPath + "-wal")
	if err != nil || walInfo.Size() == 0 {
		_ = pdb.Close()
		t.Fatalf("source WAL missing/empty: info=%v err=%v", walInfo, err)
	}
	liveDir := filepath.Join(dataDir, "users", "acct1")
	if err := os.MkdirAll(liveDir, 0o755); err != nil {
		_ = pdb.Close()
		t.Fatal(err)
	}
	copyFileForTest(t, openPath, filepath.Join(liveDir, "profile.db"))
	for _, suffix := range []string{"-wal", "-shm"} {
		if _, err := os.Stat(openPath + suffix); err == nil {
			copyFileForTest(t, openPath+suffix, filepath.Join(liveDir, "profile.db"+suffix))
		}
	}
	if err := pdb.Close(); err != nil {
		t.Fatalf("close source profile: %v", err)
	}

	m := newTestManager(dataDir, sys, nil, Options{})
	created, err := m.Create(ctx)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	backupProfile := filepath.Join(m.Root(), created.Name, "users", "acct1", "profile.db")
	for _, suffix := range []string{"-wal", "-shm"} {
		if _, err := os.Stat(backupProfile + suffix); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("backup contains sidecar %s: %v", suffix, err)
		}
	}
	if !profileHasSeedMarker(t, backupProfile, "wal-committed") {
		t.Fatal("backup profile lost WAL-committed marker")
	}
	if _, err := m.StageRestore(ctx, created.Name); err != nil {
		t.Fatalf("StageRestore: %v", err)
	}
	if err := sys.Close(); err != nil {
		t.Fatalf("close system: %v", err)
	}
	if err := ApplyPending(ctx, dataDir); err != nil {
		t.Fatalf("ApplyPending: %v", err)
	}
	for _, suffix := range []string{"-wal", "-shm"} {
		if _, err := os.Stat(filepath.Join(liveDir, "profile.db"+suffix)); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("restored profile sidecar %s present: %v", suffix, err)
		}
	}
	if !profileHasSeedMarker(t, filepath.Join(liveDir, "profile.db"), "wal-committed") {
		t.Fatal("restored profile lost WAL-committed marker")
	}
}

func TestCheckCompatibleBehavior(t *testing.T) {
	ctx := context.Background()

	t.Run("valid system", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "system.db")
		db, err := storage.Open(ctx, path, storage.System)
		if err != nil {
			t.Fatal(err)
		}
		if err := db.Close(); err != nil {
			t.Fatal(err)
		}
		version, err := storage.SchemaVersion(ctx, path)
		if err != nil || version != 10 {
			t.Fatalf("SchemaVersion = %d, %v; want 10", version, err)
		}
		if err := storage.CheckCompatible(ctx, path, storage.System); err != nil {
			t.Fatalf("CheckCompatible valid = %v", err)
		}
	})

	t.Run("newer schema system and chat", func(t *testing.T) {
		for _, tc := range []struct {
			tier    storage.Tier
			version int64
		}{{storage.System, 999}, {storage.Chat, 999}} {
			path := filepath.Join(t.TempDir(), string(tc.tier)+".db")
			db, err := storage.Open(ctx, path, tc.tier)
			if err != nil {
				t.Fatal(err)
			}
			if err := db.Write(ctx, func(tx storage.Tx) error {
				_, err := tx.Exec(ctx, `INSERT INTO schema_migration (version, applied_at) VALUES (?, ?)`, tc.version, 1)
				return err
			}); err != nil {
				_ = db.Close()
				t.Fatal(err)
			}
			if err := db.Close(); err != nil {
				t.Fatal(err)
			}
			version, err := storage.SchemaVersion(ctx, path)
			if err != nil || version != tc.version {
				t.Fatalf("SchemaVersion(%s) = %d, %v; want %d", tc.tier, version, err, tc.version)
			}
			err = storage.CheckCompatible(ctx, path, tc.tier)
			if !errors.Is(err, storage.ErrSchemaTooNew) {
				t.Fatalf("CheckCompatible(%s) = %v, want ErrSchemaTooNew", tc.tier, err)
			}
		}
	})

	t.Run("missing schema table reads version zero without migrating", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "noschema.db")
		db, err := storage.Open(ctx, path, storage.System)
		if err != nil {
			t.Fatal(err)
		}
		if err := db.Write(ctx, func(tx storage.Tx) error {
			_, err := tx.Exec(ctx, `DROP TABLE schema_migration`)
			return err
		}); err != nil {
			_ = db.Close()
			t.Fatal(err)
		}
		if err := db.Close(); err != nil {
			t.Fatal(err)
		}
		version, err := storage.SchemaVersion(ctx, path)
		if err != nil || version != 0 {
			t.Fatalf("SchemaVersion = %d, %v; want 0", version, err)
		}
		if err := storage.CheckCompatible(ctx, path, storage.System); err != nil {
			t.Fatalf("CheckCompatible missing schema = %v", err)
		}
		// Read-only inspection must not migrate the database back.
		version, err = storage.SchemaVersion(ctx, path)
		if err != nil || version != 0 {
			t.Fatalf("SchemaVersion after check = %d, %v; want 0", version, err)
		}
	})

	t.Run("corrupt and missing files", func(t *testing.T) {
		dir := t.TempDir()
		corrupt := filepath.Join(dir, "corrupt.db")
		if err := os.WriteFile(corrupt, []byte("this is not a sqlite database"), 0o644); err != nil {
			t.Fatal(err)
		}
		err := storage.CheckCompatible(ctx, corrupt, storage.System)
		if err == nil || errors.Is(err, storage.ErrSchemaTooNew) {
			t.Fatalf("CheckCompatible corrupt = %v, want non-schema error", err)
		}
		if _, err := storage.SchemaVersion(ctx, corrupt); err == nil {
			t.Fatal("SchemaVersion corrupt = nil, want error")
		}
		missing := filepath.Join(dir, "missing.db")
		if err := storage.CheckCompatible(ctx, missing, storage.System); err == nil {
			t.Fatal("CheckCompatible missing = nil, want error")
		}
		if _, err := storage.SchemaVersion(ctx, missing); err == nil {
			t.Fatal("SchemaVersion missing = nil, want error")
		}
	})

	t.Run("unknown tier", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "x.db")
		db, err := storage.Open(ctx, path, storage.System)
		if err != nil {
			t.Fatal(err)
		}
		_ = db.Close()
		if err := storage.CheckCompatible(ctx, path, storage.Tier("bogus")); err == nil {
			t.Fatal("CheckCompatible bogus tier = nil, want error")
		}
	})
}

// A backup made after an update can hold chats the app no longer reads; they
// come back as they are, and everything else with them.
func TestStageRestoreTakesAChatItCannotRead(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	m := newTestManager(f.dataDir, f.systemDB, nil, Options{})
	created, err := m.Create(ctx)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	dir, chat := filepath.Join(m.Root(), created.Name), "users/acct1/chats/Chat_1.db"
	if err := os.WriteFile(filepath.Join(dir, filepath.FromSlash(chat)), []byte("not a database"), 0o600); err != nil {
		t.Fatal(err)
	}
	refreshManifestEntry(t, dir, chat)
	if _, err := m.StageRestore(ctx, created.Name); err != nil {
		t.Fatalf("StageRestore = %v", err)
	}
	if got := readFileString(t, filepath.Join(f.dataDir, stagingName, filepath.FromSlash(chat))); got != "not a database" {
		t.Fatalf("the chat in the restore = %q", got)
	}
}
