package character_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/library"
	"chronicles-decree/server/src/storage"
)

// TestImageGallery pins upload, tag edit, primary reorder, delete, and the
// per-image serving path.
func TestImageGallery(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	mira, err := m.Create(ctx, character.Character{Name: "Mira"})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}

	withFirst, err := m.AddImage(ctx, mira.ID, []byte("png-one"), ".png", "cover", []string{"default"})
	if err != nil {
		t.Fatalf("AddImage: %v", err)
	}
	if len(withFirst.Images) != 1 || withFirst.Images[0].Tags[0] != "default" {
		t.Fatalf("images = %+v", withFirst.Images)
	}
	first := withFirst.Images[0].File
	path, err := m.ImageFile(ctx, mira.ID, first)
	if err != nil {
		t.Fatalf("ImageFile: %v", err)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("stored file: %v", err)
	}

	withSecond, err := m.AddImage(ctx, mira.ID, []byte("png-two"), ".png", "", []string{"expression:happy"})
	if err != nil {
		t.Fatalf("AddImage second: %v", err)
	}
	second := withSecond.Images[1].File

	reordered, err := m.SetPrimaryImage(ctx, mira.ID, second)
	if err != nil {
		t.Fatalf("SetPrimaryImage: %v", err)
	}
	if reordered.Images[0].File != second || reordered.Images[1].File != first {
		t.Fatalf("primary reorder = %+v", reordered.Images)
	}

	edited, err := m.UpdateImage(ctx, mira.ID, second, "angry", []string{"expression:angry"})
	if err != nil {
		t.Fatalf("UpdateImage: %v", err)
	}
	if edited.Images[0].Note != "angry" || edited.Images[0].Tags[0] != "expression:angry" {
		t.Fatalf("edited asset = %+v", edited.Images[0])
	}

	if _, err := m.UpdateImage(ctx, mira.ID, "missing.png", "", nil); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("missing image edit = %v, want ErrNotFound", err)
	}

	deleted, err := m.DeleteImage(ctx, mira.ID, first)
	if err != nil {
		t.Fatalf("DeleteImage: %v", err)
	}
	if len(deleted.Images) != 1 || deleted.Images[0].File != second {
		t.Fatalf("after delete = %+v", deleted.Images)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("deleted file still on disk: %v", err)
	}
}

// TestImageGalleryConcurrentAdds is the FH-03 guardrail: two uploads racing
// on one sheet must both survive. It is skipped until the gallery mutation is
// one serialized read-modify-write; enable it with the FH-03 fix.
func TestImageGalleryConcurrentAdds(t *testing.T) {
	m := newManager(t)
	ctx := context.Background()
	mira, err := m.Create(ctx, character.Character{Name: "Mira"})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	var wg sync.WaitGroup
	errs := make(chan error, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := m.AddImage(ctx, mira.ID, []byte("png"), ".png", "", nil)
			errs <- err
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatalf("concurrent AddImage: %v", err)
		}
	}
	got, err := m.Get(ctx, mira.ID)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if len(got.Images) != 2 {
		t.Fatalf("concurrent adds lost an asset: %+v", got.Images)
	}
}

// TestImageGalleryRename pins that a sheet rename keeps the gallery attached:
// media paths are owner-id based, so the file stays at the same path.
func TestImageGalleryRename(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	mira, err := m.Create(ctx, character.Character{Name: "Mira"})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	withImage, err := m.AddImage(ctx, mira.ID, []byte("png"), ".png", "", nil)
	if err != nil {
		t.Fatalf("AddImage: %v", err)
	}
	file := withImage.Images[0].File
	oldPath, err := m.ImageFile(ctx, mira.ID, file)
	if err != nil {
		t.Fatalf("ImageFile: %v", err)
	}
	renamed, err := m.Update(ctx, character.Character{ID: mira.ID, Name: "Mira Renamed"})
	if err != nil {
		t.Fatalf("rename: %v", err)
	}
	newPath, err := m.ImageFile(ctx, renamed.ID, file)
	if err != nil {
		t.Fatalf("ImageFile after rename: %v", err)
	}
	if newPath != oldPath {
		t.Fatalf("owner-id media path changed on rename: %s -> %s", oldPath, newPath)
	}
	if _, err := os.Stat(newPath); err != nil {
		t.Fatalf("renamed file missing: %v", err)
	}
}

// TestMigrateImagesMovesLegacyGallery pins the one-time character gallery
// migration into the media index.
func TestMigrateImagesMovesLegacyGallery(t *testing.T) {
	t.Parallel()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	m := character.New(store)
	ctx := context.Background()
	rec, err := store.InsertCharacter(ctx, storage.CharacterRecord{
		Name: "7LE_Mira", Images: `[{"file":"cover.png","note":"old"}]`,
	})
	if err != nil {
		t.Fatalf("insert: %v", err)
	}
	dir := filepath.Join(store.DataDir(), "characters", library.Slug("7LE_Mira", "character"))
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "cover.png"), []byte("\x89PNG\r\n\x1a\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	moved, err := m.MigrateImages(ctx)
	if err != nil || moved != 1 {
		t.Fatalf("migrate = %d %v", moved, err)
	}
	sheet, err := m.Get(ctx, rec.ID)
	if err != nil || len(sheet.Images) != 1 || sheet.Images[0].Note != "old" {
		t.Fatalf("sheet images = %+v %v", sheet.Images, err)
	}
	if _, err := m.ImageFile(ctx, rec.ID, "cover.png"); err != nil {
		t.Fatalf("image: %v", err)
	}
	updated, err := store.GetCharacter(ctx, rec.ID)
	if err != nil || updated.Images != "" {
		t.Fatalf("legacy json remains: %q %v", updated.Images, err)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatalf("legacy dir remains: %v", err)
	}
}

// TestDeleteRemovesImages clears the gallery directory with the sheet.
func TestDeleteRemovesImages(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	mira, err := m.Create(ctx, character.Character{Name: "Mira"})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	saved, err := m.AddImage(ctx, mira.ID, []byte("png"), ".png", "", nil)
	if err != nil {
		t.Fatalf("AddImage: %v", err)
	}
	path, err := m.ImageFile(ctx, mira.ID, saved.Images[0].File)
	if err != nil {
		t.Fatalf("ImageFile: %v", err)
	}
	if err := m.Delete(ctx, mira.ID); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("image survived delete: %v", err)
	}
}
