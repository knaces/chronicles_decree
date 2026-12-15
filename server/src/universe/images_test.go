package universe_test

import (
	"os"
	"path/filepath"
	"sync"
	"testing"

	"chronicles-decree/server/src/universe"
)

// TestUniverseImageGallery pins upload, tag edit, primary, delete, and the
// serving path.
func TestUniverseImageGallery(t *testing.T) {
	t.Parallel()
	m, _ := newManager(t, "")
	card := mustSave(t, m, universe.Universe{
		Name:         "Gallery",
		Instructions: []universe.InstructionSet{{Name: "rules", Instructions: "Narrate."}},
	})
	withFirst, err := m.AddImage(card.Name, []byte("png-one"), ".png", "cover", []string{"scene"})
	if err != nil {
		t.Fatalf("AddImage: %v", err)
	}
	if len(withFirst.Images) != 1 {
		t.Fatalf("images = %+v", withFirst.Images)
	}
	first := withFirst.Images[0].File
	path, err := m.ImageFile(card.Name, first)
	if err != nil {
		t.Fatalf("ImageFile: %v", err)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("stored file: %v", err)
	}
	withSecond, err := m.AddImage(card.Name, []byte("png-two"), ".png", "", []string{"state:night"})
	if err != nil {
		t.Fatalf("AddImage second: %v", err)
	}
	second := withSecond.Images[1].File
	reordered, err := m.SetPrimaryImage(card.Name, second)
	if err != nil {
		t.Fatalf("SetPrimaryImage: %v", err)
	}
	if reordered.Images[0].File != second {
		t.Fatalf("primary = %+v", reordered.Images)
	}
	edited, err := m.UpdateImage(card.Name, second, "night", []string{"state:night", "scene"})
	if err != nil {
		t.Fatalf("UpdateImage: %v", err)
	}
	if edited.Images[0].Note != "night" || len(edited.Images[0].Tags) != 2 {
		t.Fatalf("edited = %+v", edited.Images[0])
	}

	// The gallery pointer survives a card save that omits images.
	saved, err := m.Save(universe.Universe{
		Name:         card.Name,
		Instructions: []universe.InstructionSet{{Name: "rules", Instructions: "Narrate better."}},
	}, true, "")
	if err != nil {
		t.Fatalf("save card: %v", err)
	}
	if len(saved.Images) != 2 {
		t.Fatalf("images lost on card save: %+v", saved.Images)
	}

	deleted, err := m.DeleteImage(card.Name, first)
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

// TestUniverseImageConcurrentAdds pins that two uploads racing on one card
// both survive (serialized read-modify-write).
func TestUniverseImageConcurrentAdds(t *testing.T) {
	m, _ := newManager(t, "")
	card := mustSave(t, m, universe.Universe{
		Name:         "Concurrent",
		Instructions: []universe.InstructionSet{{Name: "rules", Instructions: "Narrate."}},
	})
	var wg sync.WaitGroup
	errs := make(chan error, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := m.AddImage(card.Name, []byte("png"), ".png", "", nil)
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
	got, ok := m.Get(card.Name)
	if !ok {
		t.Fatal("universe vanished")
	}
	if len(got.Images) != 2 {
		t.Fatalf("concurrent adds lost an asset: %+v", got.Images)
	}
}

// TestUniverseImageInstallAndCopy pins that installing a shipped card copies
// its gallery and a copy carries the images along.
func TestUniverseImageInstallAndCopy(t *testing.T) {
	t.Parallel()
	base := t.TempDir()
	templateRoot := filepath.Join(base, "templates")
	for _, dir := range []string{
		filepath.Join(templateRoot, "Template"),
		filepath.Join(templateRoot, "Template", "images"),
	} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
	}
	if err := os.WriteFile(filepath.Join(templateRoot, "Template", "universe.json"),
		[]byte(`{"name":"Template","instructions":[{"name":"rules","instructions":"Narrate."}],"images":[{"file":"cover.png"}]}`), 0o644); err != nil {
		t.Fatalf("card: %v", err)
	}
	if err := os.WriteFile(filepath.Join(templateRoot, "Template", "images", "cover.png"),
		[]byte("\x89PNG\r\n\x1a\n"), 0o644); err != nil {
		t.Fatalf("cover: %v", err)
	}
	m, _ := newManager(t, templateRoot)
	installed, action, err := m.InstallTemplate("Template", "skip")
	if err != nil || action != "added" {
		t.Fatalf("install = %+v %q %v", installed, action, err)
	}
	if _, err := m.ImageFile(installed.Name, "cover.png"); err != nil {
		t.Fatalf("installed ImageFile: %v", err)
	}
	if _, err := m.AddImage(installed.Name, []byte("png"), ".png", "", nil); err != nil {
		t.Fatalf("imported card should be writable: %v", err)
	}
	copied, err := m.Copy(installed.Name, "Copied")
	if err != nil {
		t.Fatalf("Copy: %v", err)
	}
	if len(copied.Images) != 2 {
		t.Fatalf("copy images = %+v", copied.Images)
	}
	if _, err := m.ImageFile(copied.Name, "cover.png"); err != nil {
		t.Fatalf("copied ImageFile: %v", err)
	}
}
