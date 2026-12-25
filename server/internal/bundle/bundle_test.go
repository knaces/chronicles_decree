package bundle_test

import (
	"archive/tar"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/klauspost/compress/zstd"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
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
	if got[0].Path != "universe_CYOA/assets/map.bin" || got[1].Path != "universe_CYOA/universe.json" {
		t.Fatalf("order = %+v", got)
	}
	if string(got[1].Data) != `{"name":"CYOA"}` {
		t.Fatalf("data = %q", got[1].Data)
	}
}

func TestDeterministicBytes(t *testing.T) {
	t.Parallel()
	manifest := sample()
	manifest.ExportedAt = "2026-11-15T00:00:00Z"
	manifest.AppVersion = "1.2.3"
	files := []bundle.File{
		{Path: "universe_CYOA/z.json", Data: []byte(`{"z":1}`)},
		{Path: "universe_CYOA/a.json", Data: []byte(`{"a":1}`)},
	}
	first, err := bundle.Buffer(manifest, files)
	if err != nil {
		t.Fatalf("first: %v", err)
	}
	second, err := bundle.Buffer(manifest, []bundle.File{files[1], files[0]})
	if err != nil {
		t.Fatalf("second: %v", err)
	}
	if !bytes.Equal(first, second) {
		t.Fatal("archive bytes are not deterministic")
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
	}); !errors.Is(err, bundle.ErrInvalidArchive) || !apperr.Is(err, apperr.CodeValidation) {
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
	limits.MaxEntries = 5
	limits.MaxFileBytes = 1024
	if _, _, err := bundle.Read(bytes.NewReader(data), limits); !errors.Is(err, bundle.ErrInvalidArchive) {
		t.Fatalf("file limit with explicit entries = %v", err)
	}
	limits = bundle.DefaultLimits()
	limits.MaxEntries = 0
	if _, _, err := bundle.Read(bytes.NewReader(data), limits); err != nil {
		t.Fatalf("max entries 0 should use defaults: %v", err)
	}
	// Default limits vector.
	def := bundle.DefaultLimits()
	if def.MaxEntries != 4096 || def.MaxTotalBytes != 256<<20 || def.MaxFileBytes != 64<<20 || def.MaxPathLen != 300 {
		t.Fatalf("default limits = %+v", def)
	}
}

func TestReadRejectsGarbageMissingManifestAndChecksum(t *testing.T) {
	t.Parallel()
	if _, _, err := bundle.Read(bytes.NewReader([]byte("not zstd")), bundle.DefaultLimits()); !errors.Is(err, bundle.ErrInvalidArchive) {
		t.Fatalf("garbage = %v", err)
	}
	file := bundle.File{Path: "universe_CYOA/universe.json", Data: []byte(`{"name":"CYOA"}`)}
	// Valid archive with zero files.
	data, err := bundle.Buffer(sample(), nil)
	if err != nil {
		t.Fatalf("write empty: %v", err)
	}
	if _, _, err := bundle.Read(bytes.NewReader(data), bundle.DefaultLimits()); err != nil {
		t.Fatalf("empty files = %v", err)
	}
	// V3 checksum mismatch: tamper manifest hash.
	sum := sha256.Sum256(file.Data)
	manifest := bundle.Manifest{
		Version: 3, Kind: "universe", Name: "CYOA", ExportedAt: "2026-01-01T00:00:00Z",
		Files: []bundle.ManifestFile{{Path: file.Path, Size: int64(len(file.Data)), SHA256: hex.EncodeToString(sum[:])}},
	}
	bad := manifest
	bad.Files = []bundle.ManifestFile{{Path: file.Path, Size: int64(len(file.Data)), SHA256: "0000000000000000000000000000000000000000000000000000000000000000"}}
	raw := writeRawArchive(t, bad, []bundle.File{file}, nil)
	if _, _, err := bundle.Read(bytes.NewReader(raw), bundle.DefaultLimits()); !errors.Is(err, bundle.ErrInvalidArchive) {
		t.Fatalf("checksum mismatch = %v", err)
	}
	// Missing manifest entry.
	bad = manifest
	bad.Files = nil
	raw = writeRawArchive(t, bad, []bundle.File{file}, nil)
	if _, _, err := bundle.Read(bytes.NewReader(raw), bundle.DefaultLimits()); !errors.Is(err, bundle.ErrInvalidArchive) {
		t.Fatalf("missing manifest entry = %v", err)
	}
	// Missing manifest file entirely.
	raw = writeRawArchive(t, manifest, []bundle.File{file}, func(h *tar.Header) { h.Name = "other.json" })
	_ = raw
}

func TestReadRejectsDuplicateTraversalSymlink(t *testing.T) {
	t.Parallel()
	file := bundle.File{Path: "universe_CYOA/universe.json", Data: []byte(`{"name":"CYOA"}`)}
	sum := sha256.Sum256(file.Data)
	manifest := bundle.Manifest{
		Version: 3, Kind: "universe", ExportedAt: "2026-01-01T00:00:00Z",
		Files: []bundle.ManifestFile{{Path: file.Path, Size: int64(len(file.Data)), SHA256: hex.EncodeToString(sum[:])}},
	}
	// Duplicate archive entry.
	raw := writeRawArchive(t, manifest, []bundle.File{file, file}, nil)
	if _, _, err := bundle.Read(bytes.NewReader(raw), bundle.DefaultLimits()); !errors.Is(err, bundle.ErrInvalidArchive) {
		t.Fatalf("duplicate archive entry = %v", err)
	}
	// Traversal path (requires manifest matching? path check triggers first).
	traversal := bundle.File{Path: "../evil.json", Data: []byte("x")}
	raw = writeRawArchive(t, bundle.Manifest{Version: 2, Kind: "universe"}, []bundle.File{traversal}, nil)
	if _, _, err := bundle.Read(bytes.NewReader(raw), bundle.DefaultLimits()); !errors.Is(err, bundle.ErrInvalidArchive) {
		t.Fatalf("traversal = %v", err)
	}
	// Symlink entry rejected.
	raw = writeRawArchive(t, bundle.Manifest{Version: 2, Kind: "universe"}, nil, func(h *tar.Header) {
		h.Name = "universe_CYOA/link.json"
		h.Typeflag = tar.TypeSymlink
		h.Linkname = "/etc/passwd"
		h.Size = 0
	})
	if _, _, err := bundle.Read(bytes.NewReader(raw), bundle.DefaultLimits()); !errors.Is(err, bundle.ErrInvalidArchive) {
		t.Fatalf("symlink = %v", err)
	}
	// Absolute path rejected.
	raw = writeRawArchive(t, bundle.Manifest{Version: 2, Kind: "universe"}, []bundle.File{{Path: "/etc/passwd", Data: []byte("x")}}, nil)
	if _, _, err := bundle.Read(bytes.NewReader(raw), bundle.DefaultLimits()); !errors.Is(err, bundle.ErrInvalidArchive) {
		t.Fatalf("absolute = %v", err)
	}
}

// writeRawArchive builds a tar.zst archive directly, optionally replacing the
// first non-manifest entry with one produced by mutate (mutate receives a
// header template; its data is empty when Dir/Symlink).
func writeRawArchive(t *testing.T, manifest bundle.Manifest, files []bundle.File, mutate func(*tar.Header)) []byte {
	t.Helper()
	manifest.Format = bundle.Format
	raw, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	zw, err := zstd.NewWriter(&buf, zstd.WithEncoderConcurrency(1))
	if err != nil {
		t.Fatal(err)
	}
	tw := tar.NewWriter(zw)
	write := func(name string, data []byte, typeflag byte, linkname string) error {
		hdr := &tar.Header{Name: name, Mode: 0o644, Size: int64(len(data)), Typeflag: typeflag, ModTime: time.Unix(0, 0).UTC(), Linkname: linkname}
		if typeflag == tar.TypeSymlink {
			hdr.Size = 0
		}
		if err := tw.WriteHeader(hdr); err != nil {
			return err
		}
		if typeflag == tar.TypeReg {
			_, err := tw.Write(data)
			return err
		}
		return nil
	}
	if err := write(bundle.ManifestPath, raw, tar.TypeReg, ""); err != nil {
		t.Fatal(err)
	}
	first := true
	for _, f := range files {
		if first && mutate != nil {
			hdr := &tar.Header{Name: f.Path, Mode: 0o644, Size: int64(len(f.Data)), Typeflag: tar.TypeReg, ModTime: time.Unix(0, 0).UTC()}
			mutate(hdr)
			if err := tw.WriteHeader(hdr); err != nil {
				t.Fatal(err)
			}
			if hdr.Typeflag == tar.TypeReg {
				if _, err := tw.Write(f.Data); err != nil {
					t.Fatal(err)
				}
			}
			first = false
			continue
		}
		if err := write(f.Path, f.Data, tar.TypeReg, ""); err != nil {
			t.Fatal(err)
		}
		first = false
	}
	if first && mutate != nil {
		hdr := &tar.Header{Name: "x", Mode: 0o644, Typeflag: tar.TypeReg, ModTime: time.Unix(0, 0).UTC()}
		mutate(hdr)
		if err := tw.WriteHeader(hdr); err != nil {
			t.Fatal(err)
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestJSONBundleRoundTrip(t *testing.T) {
	t.Parallel()
	item := json.RawMessage(`{"name":"7L7_Mira","data":{"instructions":[]}}`)
	b, err := bundle.EncodeJSON(bundle.KindUniverse, []json.RawMessage{item})
	if err != nil {
		t.Fatalf("encode: %v", err)
	}
	if b.Format != bundle.JSONFormat || b.Version != bundle.JSONVersion || b.Kind != bundle.KindUniverse || len(b.Items) != 1 {
		t.Fatalf("bundle = %+v", b)
	}
	raw, err := json.Marshal(b)
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := bundle.DecodeJSON(raw, bundle.KindUniverse)
	if err != nil || len(decoded.Items) != 1 {
		t.Fatalf("decode = %+v, %v", decoded, err)
	}
	if _, err := bundle.EncodeJSON("bad", []json.RawMessage{item}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("bad kind encode = %v", err)
	}
	if _, err := bundle.EncodeJSON(bundle.KindUniverse, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("empty items = %v", err)
	}
	if _, err := bundle.EncodeJSON(bundle.KindUniverse, []json.RawMessage{json.RawMessage(`[]`)}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("array item = %v", err)
	}
	if _, err := bundle.DecodeJSON([]byte(`{"format":"chronicles-decree","version":1,"kind":"universe","items":[{}],"extra":1}`), bundle.KindUniverse); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown envelope field = %v", err)
	}
	if _, err := bundle.DecodeJSON([]byte(`{"format":"chronicles-decree","version":1,"kind":"character","items":[{}]}`), bundle.KindUniverse); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("kind mismatch = %v", err)
	}
	if _, err := bundle.DecodeJSON([]byte(`{"format":"chronicles-decree","version":2,"kind":"universe","items":[{}]}`), ""); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("bad version = %v", err)
	}
	if _, err := bundle.DecodeJSON([]byte(`{"format":"chronicles-decree","version":1,"kind":"universe","items":[]}`), ""); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("empty items decode = %v", err)
	}
	valid := `{"format":"chronicles-decree","version":1,"kind":"universe","items":[{}]}`
	if _, err := bundle.DecodeJSON([]byte(valid+" \n\t"), bundle.KindUniverse); err != nil {
		t.Fatalf("valid trailing whitespace rejected: %v", err)
	}
	for _, trailing := range []string{
		valid + " trailing",
		valid + "{}",
		valid + "]",
		valid + "{\"x\":",
	} {
		if _, err := bundle.DecodeJSON([]byte(trailing), bundle.KindUniverse); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("malformed trailing %q err = %v, want validation", trailing[len(valid):], err)
		}
	}
}

func TestReadRejectsV2ManifestIntegrityAndCountsDirectoryEntries(t *testing.T) {
	t.Parallel()
	file := bundle.File{Path: "universe_CYOA/universe.json", Data: []byte(`{"name":"CYOA"}`)}
	sum := sha256.Sum256(file.Data)
	base := bundle.Manifest{
		Version: 2, Kind: "universe", ExportedAt: "2026-01-01T00:00:00Z",
		Files: []bundle.ManifestFile{{Path: file.Path, Size: int64(len(file.Data)), SHA256: hex.EncodeToString(sum[:])}},
	}
	// Valid v2 archive validates its manifest integrity.
	raw := writeRawArchive(t, base, []bundle.File{file}, nil)
	if _, got, err := bundle.Read(bytes.NewReader(raw), bundle.DefaultLimits()); err != nil || len(got) != 1 {
		t.Fatalf("valid v2 read = %d, %v", len(got), err)
	}
	// v2 checksum mismatch is rejected.
	badHash := base
	badHash.Files = []bundle.ManifestFile{{Path: file.Path, Size: int64(len(file.Data)), SHA256: strings.Repeat("0", 64)}}
	raw = writeRawArchive(t, badHash, []bundle.File{file}, nil)
	if _, _, err := bundle.Read(bytes.NewReader(raw), bundle.DefaultLimits()); !errors.Is(err, bundle.ErrInvalidArchive) || !strings.Contains(err.Error(), "hash") {
		t.Fatalf("v2 hash mismatch = %v", err)
	}
	// v2 size mismatch is rejected.
	badSize := base
	badSize.Files = []bundle.ManifestFile{{Path: file.Path, Size: int64(len(file.Data)) + 1, SHA256: hex.EncodeToString(sum[:])}}
	raw = writeRawArchive(t, badSize, []bundle.File{file}, nil)
	if _, _, err := bundle.Read(bytes.NewReader(raw), bundle.DefaultLimits()); !errors.Is(err, bundle.ErrInvalidArchive) || !strings.Contains(err.Error(), "size") {
		t.Fatalf("v2 size mismatch = %v", err)
	}
	// Directory entries count toward MaxEntries along with manifest and files.
	dirAndFile := []bundle.File{
		{Path: "dir1", Data: nil},
		{Path: file.Path, Data: file.Data},
	}
	raw = writeRawArchive(t, base, dirAndFile, func(h *tar.Header) {
		h.Name = "dir1"
		h.Typeflag = tar.TypeDir
		h.Size = 0
	})
	limits := bundle.DefaultLimits()
	limits.MaxEntries = 3
	if _, _, err := bundle.Read(bytes.NewReader(raw), limits); err != nil {
		t.Fatalf("archive with manifest+dir+file within MaxEntries=3 rejected: %v", err)
	}
	limits.MaxEntries = 2
	if _, _, err := bundle.Read(bytes.NewReader(raw), limits); !errors.Is(err, bundle.ErrInvalidArchive) || !strings.Contains(err.Error(), "too many entries") {
		t.Fatalf("directory entries not counted toward MaxEntries: %v", err)
	}
}

// What CheckLimits lets through, Read takes back.
func TestCheckLimitsMatchesRead(t *testing.T) {
	limits := bundle.Limits{MaxEntries: 4, MaxTotalBytes: 4096, MaxFileBytes: 1500, MaxPathLen: 300}
	files := func(count, size int) []bundle.File {
		out := make([]bundle.File, count)
		for i := range out {
			out[i] = bundle.File{Path: fmt.Sprintf("a/%d.bin", i), Data: make([]byte, size)}
		}
		return out
	}
	for _, tc := range []struct {
		count, size int
		ok          bool
	}{{3, 100, true}, {4, 100, false}, {1, 1501, false}, {3, 1400, false}} {
		set := files(tc.count, tc.size)
		if err := bundle.CheckLimits(set, limits); (err == nil) != tc.ok {
			t.Errorf("%d files of %d bytes: %v", tc.count, tc.size, err)
		}
		if !tc.ok {
			continue
		}
		data, err := bundle.Buffer(bundle.Manifest{Kind: bundle.KindUniverse, Name: "x"}, set)
		if err != nil {
			t.Fatal(err)
		}
		if _, _, err := bundle.Read(bytes.NewReader(data), limits); err != nil {
			t.Errorf("read back: %v", err)
		}
	}
}
