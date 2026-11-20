package imageasset_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"chronicles-decree/server/src/imageasset"
)

func TestNormalize(t *testing.T) {
	t.Parallel()
	assets, err := imageasset.Normalize([]imageasset.Asset{
		{File: " a.png ", Tags: []string{" default ", "default", ""}, Note: " cover "},
		{File: "a.png", Tags: []string{"dup"}},
		{File: ""},
		{File: "b.png"},
	})
	if err != nil {
		t.Fatalf("Normalize: %v", err)
	}
	if len(assets) != 2 {
		t.Fatalf("assets = %+v", assets)
	}
	if assets[0].File != "a.png" || assets[0].Note != "cover" || len(assets[0].Tags) != 1 {
		t.Fatalf("first = %+v", assets[0])
	}
	if assets[1].File != "b.png" {
		t.Fatalf("second = %+v", assets[1])
	}
}

func TestNormalizeRejectsUnsafeFiles(t *testing.T) {
	t.Parallel()
	for _, file := range []string{"../x.png", `a\b.png`, "a/b.png", "..", "."} {
		if _, err := imageasset.Normalize([]imageasset.Asset{{File: file}}); err == nil {
			t.Fatalf("file %q should be rejected", file)
		}
	}
}

func TestGalleryMutations(t *testing.T) {
	t.Parallel()
	base := []imageasset.Asset{{File: "a.png", Tags: []string{"default"}}}

	added, err := imageasset.Add(base, imageasset.Asset{
		File: " b.png ", Tags: []string{" scene ", "scene"}, Note: " cover ",
	})
	if err != nil {
		t.Fatalf("Add: %v", err)
	}
	if len(added) != 2 || added[1].File != "b.png" || added[1].Note != "cover" || len(added[1].Tags) != 1 {
		t.Fatalf("Add = %+v", added)
	}
	if len(base) != 1 {
		t.Fatalf("Add mutated the input: %+v", base)
	}

	updated, found, err := imageasset.Update(added, "b.png", "night", []string{"state:night"})
	if err != nil || !found {
		t.Fatalf("Update = %v, %v", found, err)
	}
	if updated[1].Note != "night" || updated[1].Tags[0] != "state:night" {
		t.Fatalf("updated = %+v", updated[1])
	}
	if _, found, err := imageasset.Update(updated, "missing.png", "", nil); err != nil || found {
		t.Fatalf("missing Update = %v, %v", found, err)
	}

	promoted, found, err := imageasset.Promote(updated, "b.png")
	if err != nil || !found {
		t.Fatalf("Promote = %v, %v", found, err)
	}
	if promoted[0].File != "b.png" || promoted[1].File != "a.png" {
		t.Fatalf("promoted = %+v", promoted)
	}

	deleted, found, err := imageasset.Delete(promoted, "a.png")
	if err != nil || !found {
		t.Fatalf("Delete = %v, %v", found, err)
	}
	if len(deleted) != 1 || deleted[0].File != "b.png" {
		t.Fatalf("deleted = %+v", deleted)
	}
	if _, found, err := imageasset.Delete(deleted, "missing.png"); err != nil || found {
		t.Fatalf("missing Delete = %v, %v", found, err)
	}
}

func TestGalleryMutationRejectsBadNote(t *testing.T) {
	t.Parallel()
	base := []imageasset.Asset{{File: "a.png"}}
	tooLong := strings.Repeat("x", 501)
	if _, err := imageasset.Add(base, imageasset.Asset{File: "b.png", Note: tooLong}); err == nil {
		t.Fatal("Add should reject an over-long note")
	}
	if _, found, err := imageasset.Update(base, "a.png", tooLong, nil); err == nil || !found {
		t.Fatalf("Update = %v, %v", found, err)
	}
}

func TestSaveResolveRemove(t *testing.T) {
	t.Parallel()
	dir := filepath.Join(t.TempDir(), "gallery")
	file, err := imageasset.Save(dir, []byte("png"), ".png")
	if err != nil {
		t.Fatalf("Save: %v", err)
	}
	if !strings.HasPrefix(file, "img-") || !strings.HasSuffix(file, ".png") {
		t.Fatalf("generated name = %q", file)
	}
	path, err := imageasset.Resolve(dir, file)
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}
	if data, err := os.ReadFile(path); err != nil || string(data) != "png" {
		t.Fatalf("stored = %q, %v", data, err)
	}
	if _, err := imageasset.Resolve(dir, "../escape.png"); err == nil {
		t.Fatal("escape should be rejected")
	}
	if err := imageasset.Remove(dir, file); err != nil {
		t.Fatalf("Remove: %v", err)
	}
	if err := imageasset.Remove(dir, file); err != nil {
		t.Fatalf("Remove missing: %v", err)
	}
	if _, err := imageasset.Save(dir, nil, ".png"); err == nil {
		t.Fatal("empty upload should fail")
	}
}
