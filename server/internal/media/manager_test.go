package media_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/storage"
)

var galleryNow = time.Date(2026, 12, 16, 10, 0, 0, 0, time.UTC)

type galleryFixture struct {
	db       *storage.DB
	store    *media.Store
	root     string
	mgr      *media.Manager
	entities map[string]bool
}

func newGalleryFixture(t *testing.T) *galleryFixture {
	t.Helper()
	ctx := context.Background()
	root := filepath.Join(t.TempDir(), "media")
	db, err := storage.Open(ctx, filepath.Join(t.TempDir(), "profile.db"), storage.Profile)
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	f := &galleryFixture{
		db:       db,
		store:    media.NewStore(root),
		root:     root,
		entities: map[string]bool{},
	}
	f.mgr = media.NewManager(db, f.store, func() time.Time { return galleryNow }, media.Hooks{
		EntityExists: func(ctx context.Context, kind, id string) error {
			if !f.entities[kind+":"+id] {
				return apperr.NotFound(kind + " not found")
			}
			return nil
		},
	})
	return f
}

func (f *galleryFixture) allow(kind, id string) {
	f.entities[kind+":"+id] = true
}

func TestGalleryManagerCRUDAndNormalization(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newGalleryFixture(t)
	f.allow("character", "char1")
	f.allow("universe", "uni1")

	list, err := f.mgr.List(ctx, "character", "char1")
	if err != nil || list == nil || len(list) != 0 {
		t.Fatalf("initial List = %#v, %v", list, err)
	}
	asset, err := f.mgr.Add(ctx, "character", "char1", testPNG, []string{"  cover  ", "", "cover", "art"}, "  Hero  ")
	if err != nil {
		t.Fatalf("Add: %v", err)
	}
	wantRel := "gallery/character/char1/" + asset.ID + ".png"
	if asset.ID == "" || asset.EntityKind != "character" || asset.EntityID != "char1" ||
		asset.StoragePath != wantRel || asset.MIME != "image/png" || asset.SizeBytes != int64(len(testPNG)) ||
		asset.Revision != 1 || asset.CreatedAt != galleryNow.UnixMilli() || asset.UpdatedAt != galleryNow.UnixMilli() ||
		len(asset.Tags) != 2 || asset.Tags[0] != "cover" || asset.Tags[1] != "art" || asset.Note != "Hero" {
		t.Fatalf("asset = %+v", asset)
	}
	data, err := f.store.Read(ctx, asset.StoragePath)
	if err != nil || !bytes.Equal(data, testPNG) {
		t.Fatalf("stored bytes = %d, %v", len(data), err)
	}
	got, err := f.mgr.Get(ctx, "character", "char1", asset.ID)
	if err != nil || got.ID != asset.ID || got.Note != "Hero" || len(got.Tags) != 2 {
		t.Fatalf("Get = %+v, %v", got, err)
	}
	list, err = f.mgr.List(ctx, "character", "char1")
	if err != nil || len(list) != 1 || list[0].ID != asset.ID {
		t.Fatalf("List = %+v, %v", list, err)
	}
	file, opened, err := f.mgr.OpenAsset(ctx, "character", "char1", asset.ID)
	if err != nil {
		t.Fatalf("OpenAsset: %v", err)
	}
	content := make([]byte, len(testPNG))
	if _, err := file.Read(content); err != nil {
		_ = file.Close()
		t.Fatalf("OpenAsset read: %v", err)
	}
	_ = file.Close()
	if opened.ID != asset.ID || !bytes.Equal(content, testPNG) {
		t.Fatalf("OpenAsset asset = %+v", opened)
	}

	// Tags are rune-capped, trimmed, deduped; note is trimmed and rune-capped.
	updated, err := f.mgr.Update(ctx, "character", "char1", asset.ID, 1, "",
		[]string{strings.Repeat("y", 100), "dup", " dup ", "   "},
		"  "+strings.Repeat("é", 600)+"  ")
	if err != nil {
		t.Fatalf("Update: %v", err)
	}
	if updated.Revision != 2 || updated.UpdatedAt != galleryNow.UnixMilli() || len(updated.Tags) != 2 ||
		len([]rune(updated.Tags[0])) != media.MaxGalleryTagRunes || updated.Tags[1] != "dup" ||
		len([]rune(updated.Note)) != media.MaxGalleryNoteRunes {
		t.Fatalf("updated = %+v noteRunes=%d", updated, len([]rune(updated.Note)))
	}

	// Tag count is capped.
	manyTags := make([]string, 0, 40)
	for i := 0; i < 40; i++ {
		manyTags = append(manyTags, fmt.Sprintf("t%02d", i))
	}
	capped, err := f.mgr.Update(ctx, "character", "char1", asset.ID, 2, "", manyTags, "")
	if err != nil {
		t.Fatalf("Update capped: %v", err)
	}
	if capped.Revision != 3 || len(capped.Tags) != media.MaxGalleryTags || capped.Tags[0] != "t00" || capped.Tags[31] != "t31" {
		t.Fatalf("capped = %+v", capped)
	}

	// Stale update conflict returns current asset details.
	_, err = f.mgr.Update(ctx, "character", "char1", asset.ID, 2, "", []string{"stale"}, "")
	if !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("stale update = %v", err)
	}
	ae, ok := apperr.From(err)
	if !ok {
		t.Fatalf("conflict error type = %T", err)
	}
	current, ok := ae.Details["current"].(media.Asset)
	if !ok || current.Revision != 3 || len(current.Tags) != media.MaxGalleryTags || current.Tags[0] != "t00" {
		t.Fatalf("conflict current = %#v", ae.Details["current"])
	}

	// Stale delete conflicts and keeps the row and bytes.
	if err := f.mgr.Delete(ctx, "character", "char1", asset.ID, 2); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("stale delete = %v", err)
	}
	if _, err := f.mgr.Get(ctx, "character", "char1", asset.ID); err != nil {
		t.Fatalf("row removed on stale delete: %v", err)
	}
	if _, err := f.store.Read(ctx, asset.StoragePath); err != nil {
		t.Fatalf("bytes removed on stale delete: %v", err)
	}

	// Another entity's asset stays intact when one is deleted.
	other, err := f.mgr.Add(ctx, "universe", "uni1", testJPEG, nil, "")
	if err != nil {
		t.Fatalf("Add other: %v", err)
	}
	if other.Tags == nil || len(other.Tags) != 0 || other.StoragePath != "gallery/universe/uni1/"+other.ID+".jpg" {
		t.Fatalf("other = %+v", other)
	}
	if err := f.mgr.Delete(ctx, "character", "char1", asset.ID, 3); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if _, err := f.mgr.Get(ctx, "character", "char1", asset.ID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Get deleted = %v", err)
	}
	if _, err := f.store.Read(ctx, asset.StoragePath); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("bytes after delete = %v", err)
	}
	if err := f.mgr.Delete(ctx, "character", "char1", asset.ID, 3); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("second delete = %v", err)
	}
	if kept, err := f.mgr.Get(ctx, "universe", "uni1", other.ID); err != nil || kept.ID != other.ID {
		t.Fatalf("other asset affected = %+v, %v", kept, err)
	}
	if data, err := f.store.Read(ctx, other.StoragePath); err != nil || !bytes.Equal(data, testJPEG) {
		t.Fatalf("other bytes affected: %v", err)
	}
}

func TestGalleryAcceptsClosedImageMIMEs(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newGalleryFixture(t)
	f.allow("universe", "uni1")
	cases := []struct {
		data []byte
		mime string
		ext  string
	}{
		{testPNG, "image/png", "png"},
		{testJPEG, "image/jpeg", "jpg"},
		{testWEBP, "image/webp", "webp"},
		{testGIF, "image/gif", "gif"},
	}
	for _, tc := range cases {
		asset, err := f.mgr.Add(ctx, "universe", "uni1", tc.data, nil, "")
		if err != nil {
			t.Fatalf("Add %s: %v", tc.mime, err)
		}
		if asset.MIME != tc.mime || asset.StoragePath != "gallery/universe/uni1/"+asset.ID+"."+tc.ext {
			t.Fatalf("asset %s = %+v", tc.mime, asset)
		}
		if data, err := f.store.Read(ctx, asset.StoragePath); err != nil || !bytes.Equal(data, tc.data) {
			t.Fatalf("bytes %s: %v", tc.mime, err)
		}
	}
	list, err := f.mgr.List(ctx, "universe", "uni1")
	if err != nil || len(list) != len(cases) {
		t.Fatalf("List = %d, %v", len(list), err)
	}
}

func TestGalleryManagerEntityHookAndValidation(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newGalleryFixture(t)

	if _, err := f.mgr.List(ctx, "character", "missing"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("List missing entity = %v", err)
	}
	if _, err := f.mgr.Add(ctx, "character", "missing", testPNG, nil, ""); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Add missing entity = %v", err)
	}
	if _, err := f.mgr.Get(ctx, "character", "missing", "a"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Get missing entity = %v", err)
	}
	if _, err := f.mgr.Update(ctx, "character", "missing", "a", 1, "", nil, ""); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Update missing entity = %v", err)
	}
	if err := f.mgr.Delete(ctx, "character", "missing", "a", 1); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Delete missing entity = %v", err)
	}
	if _, _, err := f.mgr.OpenAsset(ctx, "character", "missing", "a"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("OpenAsset missing entity = %v", err)
	}
	if _, err := f.mgr.List(ctx, "lorebook", "book1"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("List invalid kind = %v", err)
	}
	if _, err := f.mgr.Add(ctx, "lorebook", "book1", testPNG, nil, ""); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Add invalid kind = %v", err)
	}

	f.allow("character", "char1")
	for _, badID := range []string{"", "../x", "a/b", ".hidden"} {
		if _, err := f.mgr.Get(ctx, "character", "char1", badID); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("Get bad asset id %q = %v", badID, err)
		}
		if _, err := f.mgr.Update(ctx, "character", "char1", badID, 1, "", nil, ""); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("Update bad asset id %q = %v", badID, err)
		}
		if err := f.mgr.Delete(ctx, "character", "char1", badID, 1); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("Delete bad asset id %q = %v", badID, err)
		}
		if _, _, err := f.mgr.OpenAsset(ctx, "character", "char1", badID); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("OpenAsset bad asset id %q = %v", badID, err)
		}
	}
	if _, err := f.mgr.Add(ctx, "character", "char1", []byte("hello"), nil, ""); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Add text = %v", err)
	}
	if _, err := f.mgr.Add(ctx, "character", "char1", nil, nil, ""); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Add empty = %v", err)
	}
	tooBig := make([]byte, media.MaxGalleryFileBytes+1)
	copy(tooBig, testPNG)
	if _, err := f.mgr.Add(ctx, "character", "char1", tooBig, nil, ""); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Add oversized = %v", err)
	}
	if _, err := f.mgr.Get(ctx, "character", "char1", "missingasset"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Get missing asset = %v", err)
	}
	if _, err := f.mgr.Update(ctx, "character", "char1", "missingasset", 1, "", nil, ""); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Update missing asset = %v", err)
	}
	canceled, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := f.mgr.Add(canceled, "character", "char1", testPNG, nil, ""); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled Add = %v", err)
	}
	list, err := f.mgr.List(ctx, "character", "char1")
	if err != nil || len(list) != 0 {
		t.Fatalf("rejected adds wrote rows: %+v, %v", list, err)
	}
}

func TestGalleryManagerAddCleansUpOnRowFailure(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newGalleryFixture(t)
	f.allow("character", "char1")
	if err := f.db.Close(); err != nil {
		t.Fatalf("db.Close: %v", err)
	}
	if _, err := f.mgr.Add(ctx, "character", "char1", testPNG, nil, ""); err == nil {
		t.Fatal("expected row insert failure")
	}
	dir := filepath.Join(f.root, "gallery", "character", "char1")
	entries, err := os.ReadDir(dir)
	if err == nil && len(entries) != 0 {
		t.Fatalf("leftover files after row failure: %v", entries)
	}
	if err != nil && !os.IsNotExist(err) {
		t.Fatalf("read gallery dir: %v", err)
	}
}

type testManifest struct {
	Version int `json:"version"`
	Assets  []struct {
		ID   string   `json:"id"`
		File string   `json:"file"`
		MIME string   `json:"mime"`
		Tags []string `json:"tags"`
		Note string   `json:"note"`
	} `json:"assets"`
}

func TestGalleryTxCompensationRollbackCommitFailureAndDelete(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newGalleryFixture(t)
	f.allow("character", "char1")

	// Seed one existing asset.
	seed, err := f.mgr.Add(ctx, "character", "char1", testPNG, []string{"old"}, "old")
	if err != nil {
		t.Fatal(err)
	}
	altPNG := append([]byte(nil), testPNG...)
	altPNG = append(altPNG, 0x01, 0x02)
	importFiles := func() []bundle.File {
		// Reuse the existing id and extension with different bytes (overwrite
		// backup path) plus one new bare file.
		manifest := []byte(fmt.Sprintf(
			`{"version":1,"assets":[{"id":%q,"file":"media/%s.png","tags":["new"],"note":"n"}]}`,
			seed.ID, seed.ID))
		return []bundle.File{
			{Path: "media/" + seed.ID + ".png", Data: altPNG},
			{Path: "media/bare.png", Data: testGIF},
			{Path: "media/manifest.json", Data: manifest},
		}
	}
	assertOriginal := func(t *testing.T, label string) {
		t.Helper()
		list, lerr := f.mgr.List(ctx, "character", "char1")
		if lerr != nil || len(list) != 1 || list[0].ID != seed.ID || list[0].Note != "old" {
			t.Fatalf("%s rows = %+v, %v", label, list, lerr)
		}
		data, rerr := f.store.Read(ctx, seed.StoragePath)
		if rerr != nil || !bytes.Equal(data, testPNG) {
			t.Fatalf("%s restored bytes = %d, %v", label, len(data), rerr)
		}
		// The newly imported bare GIF path is cleaned after rollback.
		entries, derr := os.ReadDir(filepath.Join(f.root, "gallery", "character", "char1"))
		if derr != nil {
			t.Fatalf("%s read dir: %v", label, derr)
		}
		if len(entries) != 1 || entries[0].Name() != seed.ID+".png" {
			names := make([]string, len(entries))
			for i, entry := range entries {
				names[i] = entry.Name()
			}
			t.Fatalf("%s dir entries = %v, want only %s.png", label, names, seed.ID)
		}
	}

	// Rollback (callback error): overwritten bytes are restored and new files
	// are removed; rows stay intact.
	sentinel := errors.New("outer rollback")
	err = f.db.Write(ctx, func(tx storage.Tx) error {
		if ierr := f.mgr.ImportAssetsTx(ctx, tx, "character", "char1", importFiles()); ierr != nil {
			return ierr
		}
		return sentinel
	})
	if !errors.Is(err, sentinel) {
		t.Fatalf("rollback import err = %v, want sentinel", err)
	}
	assertOriginal(t, "rollback")

	// Commit failure (the transaction is gone at COMMIT): rollback hooks restore
	// the same state.
	err = f.db.Write(ctx, func(tx storage.Tx) error {
		if ierr := f.mgr.ImportAssetsTx(ctx, tx, "character", "char1", importFiles()); ierr != nil {
			return ierr
		}
		_, rerr := tx.Exec(ctx, "ROLLBACK")
		return rerr
	})
	if err == nil {
		t.Fatal("commit without a transaction succeeded")
	}
	assertOriginal(t, "commit failure")

	// Commit success: old path was overwritten in place (reused id/ext), so it
	// stays; a replacement with a new id deletes the old file.
	newManifest := []byte(`{"version":1,"assets":[{"id":"replacement","file":"media/new.jpg","tags":[],"note":"r"}]}`)
	newFiles := []bundle.File{
		{Path: "media/new.jpg", Data: testJPEG},
		{Path: "media/manifest.json", Data: newManifest},
	}
	if err := f.db.Write(ctx, func(tx storage.Tx) error {
		return f.mgr.ImportAssetsTx(ctx, tx, "character", "char1", newFiles)
	}); err != nil {
		t.Fatalf("replacement import: %v", err)
	}
	if _, err := f.store.Read(ctx, seed.StoragePath); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("replaced old file still present: %v", err)
	}
	replaced, err := f.mgr.List(ctx, "character", "char1")
	if err != nil || len(replaced) != 1 || replaced[0].ID != "replacement" {
		t.Fatalf("replacement rows = %+v, %v", replaced, err)
	}
	if data, err := f.store.Read(ctx, replaced[0].StoragePath); err != nil || !bytes.Equal(data, testJPEG) {
		t.Fatalf("replacement bytes = %d, %v", len(data), err)
	}

	// Cleaner rollback keeps rows and files; commit removes rows and owner dir.
	err = f.db.Write(ctx, func(tx storage.Tx) error {
		if cerr := f.mgr.AssetCleanerTx(ctx, tx, "character", "char1"); cerr != nil {
			return cerr
		}
		return sentinel
	})
	if !errors.Is(err, sentinel) {
		t.Fatalf("cleaner rollback err = %v, want sentinel", err)
	}
	kept, err := f.mgr.List(ctx, "character", "char1")
	if err != nil || len(kept) != 1 || kept[0].ID != "replacement" {
		t.Fatalf("cleaner rollback rows = %+v, %v", kept, err)
	}
	if data, err := f.store.Read(ctx, kept[0].StoragePath); err != nil || !bytes.Equal(data, testJPEG) {
		t.Fatalf("cleaner rollback bytes = %d, %v", len(data), err)
	}
	if err := f.db.Write(ctx, func(tx storage.Tx) error {
		return f.mgr.AssetCleanerTx(ctx, tx, "character", "char1")
	}); err != nil {
		t.Fatalf("AssetCleanerTx commit: %v", err)
	}
	if list, err := f.mgr.List(ctx, "character", "char1"); err != nil || len(list) != 0 {
		t.Fatalf("cleaner commit rows = %+v, %v", list, err)
	}
	if _, err := os.Stat(filepath.Join(f.root, "gallery", "character", "char1")); !os.IsNotExist(err) {
		t.Fatalf("cleaner commit dir = %v", err)
	}

	// Delete keeps row and bytes untouched when byte deletion cannot proceed.
	deletable, err := f.mgr.Add(ctx, "character", "char1", testPNG, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	full := filepath.Join(f.root, filepath.FromSlash(deletable.StoragePath))
	if err := os.Remove(full); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(full, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := f.mgr.Delete(ctx, "character", "char1", deletable.ID, deletable.Revision); err == nil {
		t.Fatal("Delete with unremovable bytes succeeded")
	}
	if kept, err := f.mgr.Get(ctx, "character", "char1", deletable.ID); err != nil || kept.ID != deletable.ID {
		t.Fatalf("Delete failure lost row: %+v, %v", kept, err)
	}
	if err := os.Remove(full); err != nil {
		t.Fatal(err)
	}
	if err := f.store.Write(ctx, deletable.StoragePath, testPNG); err != nil {
		t.Fatal(err)
	}
	if err := f.mgr.Delete(ctx, "character", "char1", deletable.ID, deletable.Revision); err != nil {
		t.Fatalf("Delete retry: %v", err)
	}
	if _, err := f.mgr.Get(ctx, "character", "char1", deletable.ID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("deleted row still present: %v", err)
	}
	if _, err := f.store.Read(ctx, deletable.StoragePath); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("deleted bytes still present: %v", err)
	}
}

func TestGalleryExportImportRoundTripAndValidation(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	src := newGalleryFixture(t)
	src.allow("character", "char1")
	a1, err := src.mgr.Add(ctx, "character", "char1", testPNG, []string{" cover ", "art"}, "  first  ")
	if err != nil {
		t.Fatal(err)
	}
	a2, err := src.mgr.Add(ctx, "character", "char1", testJPEG, nil, "")
	if err != nil {
		t.Fatal(err)
	}

	files, err := src.mgr.ExportAssets(ctx, "character", "char1", false)
	if err != nil {
		t.Fatalf("ExportAssets: %v", err)
	}
	if len(files) != 3 {
		t.Fatalf("export files = %d", len(files))
	}
	again, err := src.mgr.ExportAssets(ctx, "character", "char1", false)
	if err != nil {
		t.Fatal(err)
	}
	if len(again) != len(files) {
		t.Fatalf("second export len = %d", len(again))
	}
	for i := range files {
		if files[i].Path != again[i].Path || !bytes.Equal(files[i].Data, again[i].Data) {
			t.Fatalf("export not deterministic at %d", i)
		}
	}
	expected := []media.Asset{a1, a2}
	extFor := map[string]string{"image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp"}
	var manifestData []byte
	fileByPath := map[string][]byte{}
	for _, file := range files {
		fileByPath[file.Path] = file.Data
		if file.Path == "media/manifest.json" {
			manifestData = file.Data
		}
	}
	if manifestData == nil || string(fileByPath["media/cover-1.png"]) != string(testPNG) ||
		string(fileByPath["media/picture-1.jpg"]) != string(testJPEG) {
		t.Fatalf("export files = %+v", files)
	}
	var manifest testManifest
	if err := json.Unmarshal(manifestData, &manifest); err != nil {
		t.Fatalf("manifest decode: %v", err)
	}
	if manifest.Version != 1 || len(manifest.Assets) != 2 {
		t.Fatalf("manifest = %+v", manifest)
	}
	for i, entry := range manifest.Assets {
		want := expected[i]
		wantFile := want.ShortID + "." + extFor[want.MIME]
		if entry.ID != want.ID || entry.File != wantFile || entry.Note != want.Note {
			t.Fatalf("manifest[%d] = %+v want %+v", i, entry, want)
		}
		if len(entry.Tags) != len(want.Tags) {
			t.Fatalf("manifest[%d] tags = %v want %v", i, entry.Tags, want.Tags)
		}
		for j := range want.Tags {
			if entry.Tags[j] != want.Tags[j] {
				t.Fatalf("manifest[%d] tags = %v want %v", i, entry.Tags, want.Tags)
			}
		}
	}

	dst := newGalleryFixture(t)
	dst.allow("character", "dstchar")
	if err := dst.db.Write(ctx, func(tx storage.Tx) error {
		return dst.mgr.ImportAssetsTx(ctx, tx, "character", "dstchar", files)
	}); err != nil {
		t.Fatalf("ImportAssetsTx: %v", err)
	}
	imported, err := dst.mgr.List(ctx, "character", "dstchar")
	if err != nil || len(imported) != 2 {
		t.Fatalf("imported List = %+v, %v", imported, err)
	}
	byID := map[string]media.Asset{}
	for _, asset := range imported {
		byID[asset.ID] = asset
	}
	for _, want := range []media.Asset{a1, a2} {
		got, ok := byID[want.ID]
		if !ok {
			t.Fatalf("imported missing asset %s", want.ID)
		}
		if got.MIME != want.MIME || got.Note != want.Note || len(got.Tags) != len(want.Tags) {
			t.Fatalf("imported asset = %+v want %+v", got, want)
		}
		for i := range want.Tags {
			if got.Tags[i] != want.Tags[i] {
				t.Fatalf("imported tags = %v want %v", got.Tags, want.Tags)
			}
		}
		wantBytes := testPNG
		if want.ID == a2.ID {
			wantBytes = testJPEG
		}
		data, err := dst.store.Read(ctx, got.StoragePath)
		if err != nil || !bytes.Equal(data, wantBytes) {
			t.Fatalf("imported bytes for %s = %v", want.ID, err)
		}
	}

	// Bare image files (no manifest) become assets with generated ids and
	// replace existing rows.
	bare := []bundle.File{{Path: "media/bare.png", Data: testGIF}}
	if err := dst.db.Write(ctx, func(tx storage.Tx) error {
		return dst.mgr.ImportAssetsTx(ctx, tx, "character", "dstchar", bare)
	}); err != nil {
		t.Fatalf("bare import: %v", err)
	}
	replaced, err := dst.mgr.List(ctx, "character", "dstchar")
	if err != nil || len(replaced) != 1 {
		t.Fatalf("bare import list = %+v, %v", replaced, err)
	}
	if replaced[0].ID == "" || replaced[0].ID == a1.ID || replaced[0].ID == a2.ID ||
		replaced[0].MIME != "image/gif" || replaced[0].Tags == nil || strings.Join(replaced[0].Tags, "") != "bare" ||
		replaced[0].Note != "" || !strings.HasSuffix(replaced[0].StoragePath, ".gif") {
		t.Fatalf("bare imported asset = %+v", replaced[0])
	}
	if data, err := dst.store.Read(ctx, replaced[0].StoragePath); err != nil || !bytes.Equal(data, testGIF) {
		t.Fatalf("bare imported bytes: %v", err)
	}
	// Replaced asset files are removed after the import transaction commits.
	for _, old := range imported {
		if _, err := dst.store.Read(ctx, old.StoragePath); !apperr.Is(err, apperr.CodeNotFound) {
			t.Fatalf("replaced asset file %s still readable: %v", old.StoragePath, err)
		}
	}

	// A large gallery comes back whole; only the archive's own limits apply.
	many := make([]bundle.File, 300)
	for i := range many {
		many[i] = bundle.File{Path: fmt.Sprintf("media/f%03d.png", i), Data: testPNG}
	}
	if err := dst.db.Write(ctx, func(tx storage.Tx) error {
		return dst.mgr.ImportAssetsTx(ctx, tx, "character", "dstchar", many)
	}); err != nil {
		t.Fatalf("large import: %v", err)
	}
	if list, err := dst.mgr.List(ctx, "character", "dstchar"); err != nil || len(list) != len(many) {
		t.Fatalf("large import list = %d, %v", len(list), err)
	}

	// Manifest basename file reference is resolved under media/.
	basenameID := "assetbasename"
	basenameManifest := []byte(`{"version":1,"assets":[{"id":"` + basenameID + `","file":"bare.png","tags":["x"],"note":"y"}]}`)
	basenameFiles := []bundle.File{
		{Path: "media/bare.png", Data: testGIF},
		{Path: "media/manifest.json", Data: basenameManifest},
	}
	if err := dst.db.Write(ctx, func(tx storage.Tx) error {
		return dst.mgr.ImportAssetsTx(ctx, tx, "character", "dstchar", basenameFiles)
	}); err != nil {
		t.Fatalf("basename manifest import: %v", err)
	}
	list, err := dst.mgr.List(ctx, "character", "dstchar")
	if err != nil || len(list) != 1 || list[0].ID != basenameID || list[0].Note != "y" || len(list[0].Tags) != 1 {
		t.Fatalf("basename manifest list = %+v, %v", list, err)
	}
	// Restore the bare import as the baseline for rejection checks.
	if err := dst.db.Write(ctx, func(tx storage.Tx) error {
		return dst.mgr.ImportAssetsTx(ctx, tx, "character", "dstchar", bare)
	}); err != nil {
		t.Fatal(err)
	}

	oversized := make([]byte, media.MaxGalleryFileBytes+1)
	copy(oversized, testPNG)
	badImports := []struct {
		name  string
		files []bundle.File
	}{
		{"outside media", []bundle.File{{Path: "assets/x.png", Data: testPNG}}},
		{"traversal", []bundle.File{{Path: "media/../x.png", Data: testPNG}}},
		{"non-image", []bundle.File{{Path: "media/notes.txt", Data: []byte("hello")}}},
		{"invalid manifest", []bundle.File{{Path: "media/manifest.json", Data: []byte(`{"version":2,"assets":[]}`)}}},
		{"missing manifest file", []bundle.File{
			{Path: "media/other.png", Data: testPNG},
			{Path: "media/manifest.json", Data: []byte(`{"version":1,"assets":[{"id":"abc123","file":"media/missing.png","tags":[],"note":""}]}`)},
		}},
		{"duplicate manifest id", []bundle.File{
			{Path: "media/a.png", Data: testPNG},
			{Path: "media/b.png", Data: testPNG},
			{Path: "media/manifest.json", Data: []byte(`{"version":1,"assets":[{"id":"a1","file":"media/a.png","tags":[],"note":""},{"id":"a1","file":"media/b.png","tags":[],"note":""}]}`)},
		}},
		{"duplicate manifest file", []bundle.File{
			{Path: "media/a.png", Data: testPNG},
			{Path: "media/manifest.json", Data: []byte(`{"version":1,"assets":[{"id":"a1","file":"media/a.png","tags":[],"note":""},{"id":"a2","file":"media/a.png","tags":[],"note":""}]}`)},
		}},
		{"oversized", []bundle.File{{Path: "media/big.png", Data: oversized}}},
	}
	for _, tc := range badImports {
		err := dst.db.Write(ctx, func(tx storage.Tx) error {
			return dst.mgr.ImportAssetsTx(ctx, tx, "character", "dstchar", tc.files)
		})
		if !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("%s import = %v", tc.name, err)
		}
		kept, lerr := dst.mgr.List(ctx, "character", "dstchar")
		if lerr != nil || len(kept) != 1 || kept[0].MIME != "image/gif" {
			t.Fatalf("%s changed rows: %+v, %v", tc.name, kept, lerr)
		}
	}
	if _, err := dst.mgr.ExportAssets(ctx, "bad", "x", false); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("ExportAssets bad kind = %v", err)
	}
	if err := dst.db.Write(ctx, func(tx storage.Tx) error {
		return dst.mgr.ImportAssetsTx(ctx, tx, "lorebook", "book1", bare)
	}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("ImportAssetsTx bad kind = %v", err)
	}
}

func TestGalleryImportCompensationCleanerAndReset(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newGalleryFixture(t)
	f.allow("character", "c1")
	f.allow("character", "c2")
	f.allow("universe", "u1")

	other, err := f.mgr.Add(ctx, "character", "c1", testPNG, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	existing, err := f.mgr.Add(ctx, "character", "c2", testGIF, []string{"keep"}, "keep")
	if err != nil {
		t.Fatal(err)
	}

	// Import into c2 references c1's asset id (remapped to a fresh one) plus a
	// bare file, then fails: written files are compensated and the c2 row
	// rollback preserves the existing asset.
	manifestJSON := []byte(fmt.Sprintf(
		`{"version":1,"assets":[{"id":%q,"file":"media/%s.jpg","tags":["new"],"note":"n"}]}`,
		other.ID, other.ID))
	files := []bundle.File{
		{Path: "media/" + other.ID + ".jpg", Data: testJPEG},
		{Path: "media/bare.gif", Data: testGIF},
		{Path: "media/manifest.json", Data: manifestJSON},
	}
	err = f.db.Write(ctx, func(tx storage.Tx) error {
		if err := f.mgr.ImportAssetsTx(ctx, tx, "character", "c2", files); err != nil {
			return err
		}
		return apperr.Conflict("late failure", nil)
	})
	if !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("colliding import = %v", err)
	}
	list, err := f.mgr.List(ctx, "character", "c2")
	if err != nil || len(list) != 1 || list[0].ID != existing.ID || list[0].Note != "keep" || list[0].Revision != existing.Revision {
		t.Fatalf("c2 rows after rollback = %+v, %v", list, err)
	}
	collidingRel, err := media.GalleryAssetRelPath("character", "c2", other.ID, "jpg")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.Read(ctx, collidingRel); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("colliding import left file: %v", err)
	}
	dir := filepath.Join(f.root, "gallery", "character", "c2")
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("read c2 dir: %v", err)
	}
	expectedName := existing.ID + ".gif"
	if len(entries) != 1 || entries[0].Name() != expectedName {
		names := make([]string, len(entries))
		for i, entry := range entries {
			names[i] = entry.Name()
		}
		t.Fatalf("c2 dir entries = %v want [%s]", names, expectedName)
	}

	// Cleaner removes rows and owner dir for one entity only.
	if err := f.db.Write(ctx, func(tx storage.Tx) error {
		return f.mgr.AssetCleanerTx(ctx, tx, "character", "c1")
	}); err != nil {
		t.Fatalf("AssetCleanerTx: %v", err)
	}
	if c1, err := f.mgr.List(ctx, "character", "c1"); err != nil || len(c1) != 0 {
		t.Fatalf("c1 rows after cleaner = %+v, %v", c1, err)
	}
	if _, err := f.store.Read(ctx, other.StoragePath); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("c1 bytes after cleaner = %v", err)
	}
	if _, err := os.Stat(filepath.Join(f.root, "gallery", "character", "c1")); !os.IsNotExist(err) {
		t.Fatalf("c1 dir after cleaner = %v", err)
	}
	if kept, err := f.mgr.Get(ctx, "character", "c2", existing.ID); err != nil || kept.ID != existing.ID {
		t.Fatalf("c2 affected by c1 cleaner = %+v, %v", kept, err)
	}
	if data, err := f.store.Read(ctx, existing.StoragePath); err != nil || !bytes.Equal(data, testGIF) {
		t.Fatalf("c2 bytes affected by c1 cleaner: %v", err)
	}
	if err := f.db.Write(ctx, func(tx storage.Tx) error {
		return f.mgr.AssetCleanerTx(ctx, tx, "character", "c1")
	}); err != nil {
		t.Fatalf("AssetCleanerTx idempotent = %v", err)
	}
	if err := f.db.Write(ctx, func(tx storage.Tx) error {
		return f.mgr.AssetCleanerTx(ctx, tx, "lorebook", "book1")
	}); err != nil {
		t.Fatalf("AssetCleanerTx arbitrary kind = %v", err)
	}
	if err := f.db.Write(ctx, func(tx storage.Tx) error {
		return f.mgr.AssetCleanerTx(ctx, tx, "../bad", "c1")
	}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("AssetCleanerTx bad kind = %v", err)
	}

	// ResetTx deletes the galleries of the libraries; a chat stays with its tracks.
	f.allow(media.KindChat, "chat1")
	if _, err := f.mgr.AddMadeTrack(ctx, media.KindChat, "chat1", []byte("ID3aaaa"), "calm", nil, media.Made{}); err != nil {
		t.Fatal(err)
	}
	uniAsset, err := f.mgr.Add(ctx, "universe", "u1", testPNG, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := f.db.Write(ctx, func(tx storage.Tx) error {
		return f.mgr.ResetTx(ctx, tx)
	}); err != nil {
		t.Fatalf("ResetTx: %v", err)
	}
	if list, err := f.mgr.List(ctx, "character", "c2"); err != nil || len(list) != 0 {
		t.Fatalf("c2 rows after reset = %+v, %v", list, err)
	}
	if list, err := f.mgr.List(ctx, "universe", "u1"); err != nil || len(list) != 0 {
		t.Fatalf("u1 rows after reset = %+v, %v", list, err)
	}
	if list, err := f.mgr.Tracks(ctx, media.KindChat, "chat1"); err != nil || len(list) != 1 {
		t.Fatalf("tracks of a chat after reset = %+v, %v", list, err)
	}
	if _, err := f.mgr.Get(ctx, "universe", "u1", uniAsset.ID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("reset kept asset row: %v", err)
	}
}

// A picture has a short id that the user can change, unique in its gallery, and
// an archive brings it along.
func TestShortIDs(t *testing.T) {
	f := newGalleryFixture(t)
	ctx := context.Background()
	f.allow("character", "a")
	f.allow("character", "b")
	names := func(owner string) string {
		t.Helper()
		assets, err := f.mgr.List(ctx, "character", owner)
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, asset := range assets {
			out = append(out, asset.ShortID)
		}
		return strings.Join(out, " ")
	}
	var last media.Asset
	for _, tags := range [][]string{{"generated", "expression:Joy"}, {"joy"}, {"Old Mill"}, nil} {
		var err error
		if last, err = f.mgr.Add(ctx, "character", "a", testPNG, tags, ""); err != nil {
			t.Fatal(err)
		}
	}
	if got := names("a"); got != "joy-1 joy-2 old-mill-1 picture-1" {
		t.Errorf("given ids: %s", got)
	}
	if _, err := f.mgr.Update(ctx, "character", "a", last.ID, 1, "Joy-1", nil, ""); !apperr.Is(err, apperr.CodeValidation) {
		t.Errorf("a taken id: %v", err)
	}
	if _, err := f.mgr.Update(ctx, "character", "a", last.ID, 1, "a, b", nil, ""); !apperr.Is(err, apperr.CodeValidation) {
		t.Errorf("a wrong id: %v", err)
	}
	if got, err := f.mgr.Update(ctx, "character", "a", last.ID, 1, "Best One", nil, ""); err != nil || got.ShortID != "best-one" {
		t.Errorf("a new id: %+v, %v", got, err)
	}
	files, err := f.mgr.ExportAssets(ctx, "character", "a", false)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.db.Write(ctx, func(tx storage.Tx) error { return f.mgr.ImportAssetsTx(ctx, tx, "character", "b", files) }); err != nil {
		t.Fatal(err)
	}
	if got := names("b"); got != "joy-1 joy-2 old-mill-1 best-one" {
		t.Errorf("after the archive: %s", got)
	}
}

// A card packed by hand needs no list: the names of the files say enough.
func TestImportReadsFileNames(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newGalleryFixture(t)
	f.allow("character", "c")
	files := []bundle.File{{Path: "media/manifest.json", Data: []byte(`{ "version": 1, // the avatar comes first
		"assets": [{ "file": "front.png", "tags": ["portrait"], }] }`)}}
	for _, name := range []string{"angry-2.png", "Harbor, night.png", "calm.png", "calm (2).png", "Expression joy.png", "007.png", "\u96e8.png", "front.png"} {
		files = append(files, bundle.File{Path: "media/" + name, Data: testPNG})
	}
	if err := f.db.Write(ctx, func(tx storage.Tx) error { return f.mgr.ImportAssetsTx(ctx, tx, "character", "c", files) }); err != nil {
		t.Fatal(err)
	}
	list, err := f.mgr.List(ctx, "character", "c")
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, asset := range list {
		got = append(got, asset.ShortID+"="+strings.Join(asset.Tags, "+"))
	}
	want := "portrait-1=portrait angry-2=angry harbor-1=Harbor+night calm-1=calm calm-2=calm joy-1=expression:joy 007= \u96e8-1=\u96e8"
	if strings.Join(got, " ") != want {
		t.Errorf("got  %s\nwant %s", strings.Join(got, " "), want)
	}
}
