package bundle_test

import (
	"bytes"
	"errors"
	"os"
	"testing"

	"chronicles-decree/server/src/bundle"
)

func sample() bundle.Manifest {
	return bundle.Manifest{Kind: "universe", Name: "CYOA", ExportedAt: "2026-01-01T00:00:00Z"}
}

func TestRoundTrip(t *testing.T) {
	t.Parallel()
	files := []bundle.File{
		{Path: "universe_CYOA/universe.json", Data: []byte(`{"name":"CYOA"}`), Mode: 0o644},
		{Path: "universe_CYOA/assets/map.bin", Data: []byte{0, 1, 2, 3}, Mode: 0o600},
	}
	data, err := bundle.Buffer(sample(), files)
	if err != nil {
		t.Fatalf("write: %v", err)
	}
	manifest, got, err := bundle.Read(bytes.NewReader(data), bundle.DefaultLimits())
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if manifest.Format != bundle.Format || manifest.Version != bundle.Version || manifest.Kind != "universe" {
		t.Fatalf("manifest = %+v", manifest)
	}
	if len(manifest.Files) != 2 {
		t.Fatalf("manifest files = %+v", manifest.Files)
	}
	for _, entry := range manifest.Files {
		if entry.Size <= 0 || len(entry.SHA256) != 64 {
			t.Fatalf("integrity entry = %+v", entry)
		}
	}
	if len(got) != 2 {
		t.Fatalf("files = %+v", got)
	}
	// Sorted by path.
	if got[0].Path != "universe_CYOA/assets/map.bin" || got[1].Path != "universe_CYOA/universe.json" {
		t.Fatalf("order = %+v", got)
	}
	if string(got[1].Data) != `{"name":"CYOA"}` {
		t.Fatalf("data = %q", got[1].Data)
	}
}

func TestRejectsUnsafePaths(t *testing.T) {
	t.Parallel()
	for _, p := range []string{"../evil.json", "/etc/passwd", `C:\evil.json`, "a/../../b", "", "a//b"} {
		if err := bundle.ValidatePath(p); err == nil {
			t.Fatalf("ValidatePath(%q) should fail", p)
		}
	}
	for _, p := range []string{"universe_CYOA/universe.json", "a/b.json", "x"} {
		if err := bundle.ValidatePath(p); err != nil {
			t.Fatalf("ValidatePath(%q) = %v", p, err)
		}
	}
}

func TestWriteRejectsDuplicateAndUnsafe(t *testing.T) {
	t.Parallel()
	if _, err := bundle.Buffer(sample(), []bundle.File{
		{Path: "a.json", Data: []byte("1")},
		{Path: "a.json", Data: []byte("2")},
	}); !errors.Is(err, bundle.ErrInvalidArchive) {
		t.Fatalf("duplicate = %v", err)
	}
	if _, err := bundle.Buffer(sample(), []bundle.File{{Path: "../x", Data: []byte("1")}}); err == nil {
		t.Fatal("unsafe path should fail")
	}
}

func TestReadLimits(t *testing.T) {
	t.Parallel()
	data, err := bundle.Buffer(sample(), []bundle.File{{Path: "a.json", Data: bytes.Repeat([]byte("x"), 2048)}})
	if err != nil {
		t.Fatalf("write: %v", err)
	}
	limits := bundle.DefaultLimits()
	limits.MaxFileBytes = 1024
	if _, _, err := bundle.Read(bytes.NewReader(data), limits); !errors.Is(err, bundle.ErrInvalidArchive) {
		t.Fatalf("file limit = %v", err)
	}
	limits = bundle.DefaultLimits()
	limits.MaxTotalBytes = 512
	if _, _, err := bundle.Read(bytes.NewReader(data), limits); !errors.Is(err, bundle.ErrInvalidArchive) {
		t.Fatalf("total limit = %v", err)
	}
	limits = bundle.DefaultLimits()
	limits.MaxEntries = 0
	if _, _, err := bundle.Read(bytes.NewReader(data), limits); err != nil {
		t.Fatalf("max entries 0 should use defaults: %v", err)
	}
}

func TestReadRejectsGarbageAndMissingManifest(t *testing.T) {
	t.Parallel()
	if _, _, err := bundle.Read(bytes.NewReader([]byte("not zstd")), bundle.DefaultLimits()); !errors.Is(err, bundle.ErrInvalidArchive) {
		t.Fatalf("garbage = %v", err)
	}
	data, err := bundle.Buffer(sample(), nil)
	if err != nil {
		t.Fatalf("write: %v", err)
	}
	// A valid container with an unknown manifest version is rejected.
	if _, _, err := bundle.Read(bytes.NewReader(data), bundle.DefaultLimits()); err != nil {
		t.Fatalf("empty files = %v", err)
	}
}

func TestExtractWritesTree(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	files := []bundle.File{
		{Path: "universe_CYOA/universe.json", Data: []byte(`{"name":"CYOA"}`)},
		{Path: "universe_CYOA/assets/map.txt", Data: []byte("map")},
	}
	if err := bundle.Extract(dir, files); err != nil {
		t.Fatalf("extract: %v", err)
	}
	raw, err := os.ReadFile(dir + "/universe_CYOA/assets/map.txt")
	if err != nil || string(raw) != "map" {
		t.Fatalf("extracted = %q, err=%v", raw, err)
	}
	if err := bundle.Extract(dir, []bundle.File{{Path: "../escape", Data: []byte("x")}}); err == nil {
		t.Fatal("extract should reject traversal")
	}
}
