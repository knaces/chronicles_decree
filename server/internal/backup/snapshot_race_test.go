package backup

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

type plainProfiles struct{ dir string }

func (r plainProfiles) SnapshotProfile(ctx context.Context, account, dest string) error {
	return storage.CopyClosedDB(ctx, filepath.Join(r.dir, "users", account, "profile.db"), dest)
}

// Any image replaced or deleted after its DB snapshot and before the file copy.
type deletingProfiles struct {
	plainProfiles
	victim string
}

func (r deletingProfiles) SnapshotProfile(ctx context.Context, account, dest string) error {
	if err := r.plainProfiles.SnapshotProfile(ctx, account, dest); err != nil {
		return err
	}
	return os.Remove(r.victim) // gallery delete / in-place replace commits here
}

const pictureDir = "users/acct1/media/gallery/universe/u1/"

func editProfile(t *testing.T, dataDir, query string, args ...any) {
	t.Helper()
	ctx := context.Background()
	db, err := storage.Open(ctx, filepath.Join(dataDir, "users", "acct1", "profile.db"), storage.Profile)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := db.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, query, args...)
		return err
	}); err != nil {
		t.Fatal(err)
	}
}

func writePictureRow(t *testing.T, dataDir, id string) {
	t.Helper()
	editProfile(t, dataDir, `INSERT INTO entity_media (id, entity_kind, entity_id, storage_path, mime, size_bytes, tags_json, note, position, created_at, updated_at, revision)
		VALUES (?,'universe','u1','gallery/universe/u1/'||?||'.png','image/png',1,'[]','',1,1,1,1)`, id, id)
}

// passingPictures stores a picture before each of the first copies of the
// profile database and deletes it after.
type passingPictures struct {
	plainProfiles
	t      *testing.T
	copies int
	made   int
}

func (r *passingPictures) SnapshotProfile(ctx context.Context, account, dest string) error {
	if r.copies == 0 {
		return r.plainProfiles.SnapshotProfile(ctx, account, dest)
	}
	r.copies--
	r.made++
	id := fmt.Sprintf("p%d", r.made)
	file := filepath.Join(r.dir, filepath.FromSlash(pictureDir), id+".png")
	writeFiles(r.t, file)
	writePictureRow(r.t, r.dir, id)
	if err := r.plainProfiles.SnapshotProfile(ctx, account, dest); err != nil {
		return err
	}
	editProfile(r.t, r.dir, `DELETE FROM entity_media WHERE id = ?`, id)
	return os.Remove(file)
}

// A picture made and deleted while the backup runs is in neither copy of the
// files. The backup then takes the databases again; when that happens twice it
// fails, and says why. A picture the app had lost before stops no backup.
func TestBackupNamesNoPictureItLacks(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	writePictureRow(t, f.dataDir, "lost")
	kept := pictureDir + "kept.png"
	writeFiles(t, filepath.Join(f.dataDir, filepath.FromSlash(kept)))
	writePictureRow(t, f.dataDir, "kept")

	m := newTestManager(f.dataDir, f.systemDB, &passingPictures{plainProfiles: plainProfiles{f.dataDir}, t: t, copies: 1}, Options{})
	created, err := m.Create(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.StageRestore(ctx, created.Name); err != nil {
		t.Fatalf("the backup cannot be restored: %v", err)
	}
	dir := filepath.Join(m.Root(), created.Name)
	paths, err := storage.MediaPaths(ctx, filepath.Join(dir, "users", "acct1", "profile.db"), storage.Profile)
	if err != nil || len(paths) != 2 {
		t.Fatalf("pictures of the backup = %v, %v, want lost and kept", paths, err)
	}
	if man, err := readManifest(dir); err != nil || !containsPath(man, kept) {
		t.Fatalf("manifest without %s: %v", kept, err)
	}

	m = newTestManager(f.dataDir, f.systemDB, &passingPictures{plainProfiles: plainProfiles{f.dataDir}, t: t, copies: 2}, Options{})
	if _, err := m.Create(ctx); !apperr.Is(err, apperr.CodeBusy) {
		t.Fatalf("backup during steady deletes = %v, want busy", err)
	}
	if list, err := m.List(); err != nil || len(list) != 1 {
		t.Fatalf("backups = %+v, %v, want only the first", list, err)
	}
}

func TestBackupKeepsFilesItsRowsName(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	rel := "users/acct1/media/gallery/universe/u1/a1.png"
	victim := filepath.Join(f.dataDir, filepath.FromSlash(rel))
	writeFiles(t, victim)
	writePictureRow(t, f.dataDir, "a1")
	m := newTestManager(f.dataDir, f.systemDB, deletingProfiles{plainProfiles{f.dataDir}, victim}, Options{})
	created, err := m.Create(ctx)
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(m.Root(), created.Name)
	man, _ := readManifest(dir)
	db, err := storage.Open(ctx, filepath.Join(dir, "users", "acct1", "profile.db"), storage.Profile)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var n int
	_ = db.Read(ctx, func(tx storage.Tx) error {
		return tx.QueryRow(ctx, `SELECT COUNT(*) FROM entity_media WHERE id='a1'`).Scan(&n)
	})
	if n == 1 && !containsPath(man, rel) {
		t.Fatal("backup reported success with a row whose file is absent")
	}
}
