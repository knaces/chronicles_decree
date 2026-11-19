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
