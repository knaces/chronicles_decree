package bundle

import (
	"archive/tar"
	"bytes"
	"encoding/json"
	"errors"
	"testing"

	"github.com/klauspost/compress/zstd"
)

// writeArchive builds a raw archive so a test can vary the manifest
// independently of Write (which always emits the current version).
func writeArchive(t *testing.T, manifest Manifest, files []File) []byte {
	t.Helper()
	manifest.Format = Format
	raw, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		t.Fatalf("manifest: %v", err)
	}
	var buf bytes.Buffer
	zw, err := zstd.NewWriter(&buf)
	if err != nil {
		t.Fatalf("zstd: %v", err)
	}
	tw := tar.NewWriter(zw)
	if err := writeEntry(tw, manifestPath, raw, 0o644); err != nil {
		t.Fatalf("manifest entry: %v", err)
	}
	for _, file := range files {
		if err := writeEntry(tw, file.Path, file.Data, 0o644); err != nil {
			t.Fatalf("file entry: %v", err)
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatalf("tar close: %v", err)
	}
	if err := zw.Close(); err != nil {
		t.Fatalf("zstd close: %v", err)
	}
	return buf.Bytes()
}

func TestReadAcceptsV2(t *testing.T) {
	t.Parallel()
	data := writeArchive(t, Manifest{
		Version: 2, Kind: "universe", Name: "CYOA", ExportedAt: "2026-01-01T00:00:00Z",
	}, []File{{Path: "universe_CYOA/universe.json", Data: []byte(`{"name":"CYOA"}`)}})
	manifest, files, err := Read(bytes.NewReader(data), DefaultLimits())
	if err != nil {
		t.Fatalf("v2 read: %v", err)
	}
	if manifest.Version != 2 || len(files) != 1 || len(manifest.Files) != 0 {
		t.Fatalf("v2 = %+v, %+v", manifest, files)
	}
}

func TestReadRejectsInvalidV3Integrity(t *testing.T) {
	t.Parallel()
	file := File{Path: "universe_CYOA/universe.json", Data: []byte(`{"name":"CYOA"}`)}
	base := Manifest{
		Version: 3, Kind: "universe", Name: "CYOA", ExportedAt: "2026-01-01T00:00:00Z",
		Files: []ManifestFile{{
			Path: file.Path, Size: int64(len(file.Data)), SHA256: "0000000000000000000000000000000000000000000000000000000000000000",
		}},
	}
	if _, _, err := Read(bytes.NewReader(writeArchive(t, base, []File{file})), DefaultLimits()); !errors.Is(err, ErrInvalidArchive) {
		t.Fatalf("hash mismatch = %v", err)
	}

	base.Files[0].SHA256 = "bad"
	if _, _, err := Read(bytes.NewReader(writeArchive(t, base, []File{file})), DefaultLimits()); !errors.Is(err, ErrInvalidArchive) {
		t.Fatalf("invalid hash = %v", err)
	}

	base.Files = nil
	if _, _, err := Read(bytes.NewReader(writeArchive(t, base, []File{file})), DefaultLimits()); !errors.Is(err, ErrInvalidArchive) {
		t.Fatalf("missing manifest entry = %v", err)
	}

	base.Files = []ManifestFile{
		{Path: file.Path, Size: int64(len(file.Data)) + 1, SHA256: "0000000000000000000000000000000000000000000000000000000000000000"},
		{Path: "universe_CYOA/extra.json", Size: 0, SHA256: "0000000000000000000000000000000000000000000000000000000000000000"},
	}
	if _, _, err := Read(bytes.NewReader(writeArchive(t, base, []File{file})), DefaultLimits()); !errors.Is(err, ErrInvalidArchive) {
		t.Fatalf("extra manifest entry = %v", err)
	}
}
