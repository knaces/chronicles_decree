package entitymedia_test

import (
	"context"
	"os"
	"path/filepath"
	"sort"
	"testing"

	"chronicles-decree/server/src/entitymedia"
	"chronicles-decree/server/src/imageasset"
	"chronicles-decree/server/src/storage"
)

func newMedia(t *testing.T) (*entitymedia.Manager, *storage.Manager) {
	t.Helper()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	return entitymedia.New(store), store
}

// TestGalleryLifecycle pins add/list/update/promote/delete through the media
// table and batched folder layout.
func TestGalleryLifecycle(t *testing.T) {
	t.Parallel()
	m, store := newMedia(t)
	ctx := context.Background()

	first, err := m.Add(ctx, entitymedia.KindUniverse, 3, []byte("png-one"), ".png", "cover", []string{"scene"})
	if err != nil {
		t.Fatalf("Add: %v", err)
	}
	if len(first) != 1 || first[0].Note != "cover" || first[0].Tags[0] != "scene" {
		t.Fatalf("first = %+v", first)
	}
	path, err := m.Resolve(ctx, entitymedia.KindUniverse, 3, first[0].File)
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("stored file: %v", err)
	}
	wantRoot := filepath.Join(store.DataDir(), "media", "universe", "3", "0")
	if filepath.Dir(path) != wantRoot {
		t.Fatalf("path = %q, want under %q", path, wantRoot)
	}

	second, err := m.Add(ctx, entitymedia.KindUniverse, 3, []byte("png-two"), ".png", "", nil)
	if err != nil {
		t.Fatalf("Add 2: %v", err)
	}
	file2 := second[1].File
	promoted, err := m.Promote(ctx, entitymedia.KindUniverse, 3, file2)
	if err != nil || promoted[0].File != file2 {
		t.Fatalf("promote = %+v %v", promoted, err)
	}
	updated, err := m.Update(ctx, entitymedia.KindUniverse, 3, file2, "night", []string{"state:night"})
	if err != nil || updated[0].Note != "night" || updated[0].Tags[0] != "state:night" {
		t.Fatalf("update = %+v %v", updated, err)
	}

	deleted, err := m.Delete(ctx, entitymedia.KindUniverse, 3, first[0].File)
	if err != nil || len(deleted) != 1 {
		t.Fatalf("delete = %+v %v", deleted, err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("deleted file remains: %v", err)
	}
}

// TestCopyAndImportExport pins owner copy and bundle projections.
func TestCopyAndImportExport(t *testing.T) {
	t.Parallel()
	m, _ := newMedia(t)
	ctx := context.Background()

	added, err := m.Add(ctx, entitymedia.KindCharacter, 1, []byte("png-one"), ".png", "cover", []string{"default"})
	if err != nil || len(added) != 1 {
		t.Fatalf("add = %+v %v", added, err)
	}
	if err := m.Copy(ctx, entitymedia.KindCharacter, 1, 2); err != nil {
		t.Fatalf("copy: %v", err)
	}
	copied, err := m.List(ctx, entitymedia.KindCharacter, 2)
	if err != nil || len(copied) != 1 || copied[0].Note != "cover" || copied[0].Tags[0] != "default" {
		t.Fatalf("copied = %+v %v", copied, err)
	}
	if _, err := m.Resolve(ctx, entitymedia.KindCharacter, 2, copied[0].File); err != nil {
		t.Fatalf("copied file: %v", err)
	}

	dir := t.TempDir()
	for _, name := range []string{"one.png", "two.png"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("\x89PNG\r\n\x1a\n"+name), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := m.ImportFiles(ctx, entitymedia.KindUniverse, 9, dir, nil); err != nil {
		t.Fatalf("import: %v", err)
	}
	imported, err := m.List(ctx, entitymedia.KindUniverse, 9)
	if err != nil || len(imported) != 2 || imported[0].File != "one.png" || imported[1].File != "two.png" {
		t.Fatalf("imported = %+v %v", imported, err)
	}
	files, err := m.ExportFiles(ctx, entitymedia.KindUniverse, 9)
	if err != nil || len(files) != 2 {
		t.Fatalf("export = %+v %v", files, err)
	}
	paths := []string{files[0].Path, files[1].Path}
	sort.Strings(paths)
	if paths[0] != "images/one.png" || paths[1] != "images/two.png" {
		t.Fatalf("export paths = %v", paths)
	}
	want := "\x89PNG\r\n\x1a\none.png"
	if string(files[0].Data) != want && string(files[1].Data) != want {
		t.Fatalf("export data = %q / %q", files[0].Data, files[1].Data)
	}
}

// TestReplaceMetadata pins tag/order reconciliation and removals.
func TestReplaceMetadata(t *testing.T) {
	t.Parallel()
	m, _ := newMedia(t)
	ctx := context.Background()
	added, err := m.Add(ctx, entitymedia.KindUniverse, 5, []byte("png"), ".png", "one", nil)
	if err != nil || len(added) != 1 {
		t.Fatalf("add = %+v %v", added, err)
	}
	second, err := m.Add(ctx, entitymedia.KindUniverse, 5, []byte("png2"), ".png", "two", nil)
	if err != nil || len(second) != 2 {
		t.Fatalf("add2 = %+v %v", second, err)
	}
	first := added[0].File
	other := second[1].File
	removedPath, err := m.Resolve(ctx, entitymedia.KindUniverse, 5, other)
	if err != nil {
		t.Fatalf("resolve: %v", err)
	}
	// Keep only the first asset, retitled and promoted.
	if err := m.ReplaceMetadata(ctx, entitymedia.KindUniverse, 5, []imageasset.Asset{
		{File: first, Note: "kept", Tags: []string{"scene"}},
	}); err != nil {
		t.Fatalf("replace: %v", err)
	}
	got, err := m.List(ctx, entitymedia.KindUniverse, 5)
	if err != nil || len(got) != 1 || got[0].File != first || got[0].Note != "kept" {
		t.Fatalf("after replace = %+v %v", got, err)
	}
	if _, err := os.Stat(removedPath); !os.IsNotExist(err) {
		t.Fatalf("removed asset file remains: %v", err)
	}
}

// TestImportFilesSkipsNonImages pins B-41: a bundle entry named .png whose
// bytes are not an image is not indexed or served back.
func TestImportFilesSkipsNonImages(t *testing.T) {
	t.Parallel()
	m, _ := newMedia(t)
	ctx := context.Background()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "good.png"), []byte("\x89PNG\r\n\x1a\n"), 0o644); err != nil {
		t.Fatalf("write good: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "evil.png"), []byte("<html>no</html>"), 0o644); err != nil {
		t.Fatalf("write evil: %v", err)
	}
	if err := m.ImportFiles(ctx, entitymedia.KindUniverse, 7, dir, nil); err != nil {
		t.Fatalf("ImportFiles: %v", err)
	}
	assets, err := m.List(ctx, entitymedia.KindUniverse, 7)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(assets) != 1 || assets[0].File != "good.png" {
		t.Fatalf("assets = %+v", assets)
	}
}
