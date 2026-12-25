package backup

import (
	"context"
	"os"
	"path/filepath"
	"testing"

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

func TestBackupKeepsFilesItsRowsName(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	rel := "users/acct1/media/gallery/universe/u1/a1.png"
	victim := filepath.Join(f.dataDir, filepath.FromSlash(rel))
	writeFiles(t, victim)
	pdb, err := storage.Open(ctx, filepath.Join(f.dataDir, "users", "acct1", "profile.db"), storage.Profile)
	if err != nil {
		t.Fatal(err)
	}
	if err := pdb.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO entity_media (id, entity_kind, entity_id, storage_path, mime, size_bytes, tags_json, note, position, created_at, updated_at, revision)
			VALUES ('a1','universe','u1','gallery/universe/u1/a1.png','image/png',1,'[]','',1,1,1,1)`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	pdb.Close()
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
