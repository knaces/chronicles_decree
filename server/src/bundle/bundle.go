// Package bundle owns the optional tar.zst sharing archives: a small
// JSON manifest plus a folder tree of JSON and binary files.
//
// Layout (paths inside the archive, slash-separated):
//
//	bundle.json
//	universe_CYOA/CYOA.json   (or the legacy universe.json)
//	universe_CYOA/characters/*.json
//	universe_CYOA/assets/*
//	character_Mira/character.json
//	character_Mira/images/*
//
// JSON import/export stays the primary path; bundles are an opt-in layer
// for external sharing where assets matter.
package bundle

import (
	"archive/tar"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"sort"
	"strings"
	"time"

	"github.com/klauspost/compress/zstd"
)

// Format identifies a bundle manifest.
const Format = "chronicles-decree"

// Version is the archive container version (JSON bundles are version 1).
// v3 adds the per-file integrity list; v2 archives stay readable.
const Version = 3

// ManifestFile is one integrity record for an archive entry.
type ManifestFile struct {
	Path   string `json:"path"`
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256"`
}

// Manifest is the archive's self-description (entry "bundle.json").
type Manifest struct {
	Format     string `json:"format"`
	Version    int    `json:"version"`
	Kind       string `json:"kind"` // universe | character (chat reserved)
	Name       string `json:"name,omitempty"`
	ExportedAt string `json:"exported_at"`
	AppVersion string `json:"app_version,omitempty"`
	// Files is the v3 integrity list. v2 archives omit it; readers of v2
	// ignore it if present.
	Files []ManifestFile `json:"files,omitempty"`
}

// File is one archive entry.
type File struct {
	Path string // slash-separated, relative to the archive root
	Data []byte
	Mode os.FileMode
}

// Limits bounds archive reads (zip-bomb and traversal defense).
type Limits struct {
	MaxEntries    int
	MaxTotalBytes int64
	MaxFileBytes  int64
	MaxPathLen    int
}

// DefaultLimits is generous for cards with a few images but bounded.
func DefaultLimits() Limits {
	return Limits{
		MaxEntries:    4096,
		MaxTotalBytes: 256 << 20, // 256 MB uncompressed
		MaxFileBytes:  64 << 20,  // 64 MB per file
		MaxPathLen:    300,
	}
}

// ErrInvalidArchive wraps malformed or unsafe archive contents.
var ErrInvalidArchive = errors.New("bundle: invalid archive")

// Write archives the manifest and files as zstd-compressed tar. Files are
// sorted by path for deterministic output; duplicate paths are rejected.
func Write(w io.Writer, manifest Manifest, files []File) error {
	manifest.Format = Format
	manifest.Version = Version
	seen := map[string]bool{manifestPath: true}
	sorted := append([]File(nil), files...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].Path < sorted[j].Path })
	for _, file := range sorted {
		if err := ValidatePath(file.Path); err != nil {
			return err
		}
		if seen[file.Path] {
			return fmt.Errorf("%w: duplicate entry %q", ErrInvalidArchive, file.Path)
		}
		seen[file.Path] = true
	}
	manifest.Files = make([]ManifestFile, 0, len(sorted))
	for _, file := range sorted {
		sum := sha256.Sum256(file.Data)
		manifest.Files = append(manifest.Files, ManifestFile{
			Path: file.Path, Size: int64(len(file.Data)), SHA256: hex.EncodeToString(sum[:]),
		})
	}
	header, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return fmt.Errorf("bundle: encode manifest: %w", err)
	}

	zw, err := zstd.NewWriter(w, zstd.WithEncoderLevel(zstd.SpeedDefault))
	if err != nil {
		return fmt.Errorf("bundle: zstd writer: %w", err)
	}
	tw := tar.NewWriter(zw)
	if err := writeEntry(tw, manifestPath, header, 0o644); err != nil {
		return err
	}
	for _, file := range sorted {
		mode := file.Mode
		if mode == 0 {
			mode = 0o644
		}
		if err := writeEntry(tw, file.Path, file.Data, mode); err != nil {
			return err
		}
	}
	if err := tw.Close(); err != nil {
		return fmt.Errorf("bundle: close tar: %w", err)
	}
	if err := zw.Close(); err != nil {
		return fmt.Errorf("bundle: close zstd: %w", err)
	}
	return nil
}

const manifestPath = "bundle.json"

// timeZero keeps archive output deterministic.
var timeZero = time.Unix(0, 0).UTC()

func writeEntry(tw *tar.Writer, name string, data []byte, mode os.FileMode) error {
	hdr := &tar.Header{
		Name:     name,
		Mode:     int64(mode.Perm()),
		Size:     int64(len(data)),
		Typeflag: tar.TypeReg,
		ModTime:  timeZero,
	}
	if err := tw.WriteHeader(hdr); err != nil {
		return fmt.Errorf("bundle: write header %s: %w", name, err)
	}
	if _, err := tw.Write(data); err != nil {
		return fmt.Errorf("bundle: write %s: %w", name, err)
	}
	return nil
}

// Read decodes and validates an archive. Directory entries are skipped;
// symlinks and other special entries are rejected.
func Read(r io.Reader, limits Limits) (Manifest, []File, error) {
	if limits.MaxEntries <= 0 {
		limits = DefaultLimits()
	}
	zr, err := zstd.NewReader(r)
	if err != nil {
		return Manifest{}, nil, fmt.Errorf("%w: zstd reader: %v", ErrInvalidArchive, err)
	}
	defer zr.Close()
	tr := tar.NewReader(zr)

	var manifest Manifest
	manifestFound := false
	var files []File
	var total int64
	for {
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return Manifest{}, nil, fmt.Errorf("%w: read tar: %v", ErrInvalidArchive, err)
		}
		if hdr.Typeflag == tar.TypeDir {
			continue
		}
		if hdr.Typeflag != tar.TypeReg {
			return Manifest{}, nil, fmt.Errorf("%w: unsupported entry %q", ErrInvalidArchive, hdr.Name)
		}
		name := path.Clean(strings.ReplaceAll(hdr.Name, "\\", "/"))
		if err := ValidatePath(name); err != nil {
			return Manifest{}, nil, err
		}
		if limits.MaxPathLen > 0 && len(name) > limits.MaxPathLen {
			return Manifest{}, nil, fmt.Errorf("%w: entry path is too long", ErrInvalidArchive)
		}
		if len(files)+1 > limits.MaxEntries {
			return Manifest{}, nil, fmt.Errorf("%w: too many entries", ErrInvalidArchive)
		}
		if hdr.Size < 0 || hdr.Size > limits.MaxFileBytes {
			return Manifest{}, nil, fmt.Errorf("%w: entry %q is too large", ErrInvalidArchive, name)
		}
		total += hdr.Size
		if total > limits.MaxTotalBytes {
			return Manifest{}, nil, fmt.Errorf("%w: archive exceeds the size limit", ErrInvalidArchive)
		}
		data, err := io.ReadAll(io.LimitReader(tr, limits.MaxFileBytes+1))
		if err != nil {
			return Manifest{}, nil, fmt.Errorf("%w: read %q: %v", ErrInvalidArchive, name, err)
		}
		if int64(len(data)) > limits.MaxFileBytes {
			return Manifest{}, nil, fmt.Errorf("%w: entry %q is too large", ErrInvalidArchive, name)
		}
		if name == manifestPath {
			if err := json.Unmarshal(data, &manifest); err != nil {
				return Manifest{}, nil, fmt.Errorf("%w: decode manifest: %v", ErrInvalidArchive, err)
			}
			manifestFound = true
			continue
		}
		files = append(files, File{Path: name, Data: data, Mode: os.FileMode(hdr.Mode)})
	}
	if !manifestFound {
		return Manifest{}, nil, fmt.Errorf("%w: missing %s", ErrInvalidArchive, manifestPath)
	}
	if manifest.Format != Format {
		return Manifest{}, nil, fmt.Errorf("%w: unsupported format %q", ErrInvalidArchive, manifest.Format)
	}
	switch manifest.Version {
	case 2:
		// v2 has no integrity list; any present Files field is ignored.
	case 3:
		if err := validateManifestFiles(manifest, files, limits); err != nil {
			return Manifest{}, nil, err
		}
	default:
		return Manifest{}, nil, fmt.Errorf("%w: unsupported version %d", ErrInvalidArchive, manifest.Version)
	}
	return manifest, files, nil
}

// validateManifestFiles checks the v3 integrity list against the archive
// entries: every manifest path must exist once with the recorded size and
// SHA-256, and no archive entry may be missing from the list.
func validateManifestFiles(manifest Manifest, files []File, limits Limits) error {
	if len(manifest.Files) != len(files) {
		return fmt.Errorf("%w: manifest lists %d files, archive contains %d",
			ErrInvalidArchive, len(manifest.Files), len(files))
	}
	byPath := make(map[string]ManifestFile, len(files))
	for _, entry := range manifest.Files {
		if err := ValidatePath(entry.Path); err != nil {
			return err
		}
		if limits.MaxPathLen > 0 && len(entry.Path) > limits.MaxPathLen {
			return fmt.Errorf("%w: manifest path is too long", ErrInvalidArchive)
		}
		if entry.Size < 0 || entry.Size > limits.MaxFileBytes {
			return fmt.Errorf("%w: manifest size for %q is invalid", ErrInvalidArchive, entry.Path)
		}
		if len(entry.SHA256) != sha256.Size*2 {
			return fmt.Errorf("%w: manifest hash for %q is invalid", ErrInvalidArchive, entry.Path)
		}
		if _, err := hex.DecodeString(entry.SHA256); err != nil {
			return fmt.Errorf("%w: manifest hash for %q is invalid", ErrInvalidArchive, entry.Path)
		}
		if _, duplicate := byPath[entry.Path]; duplicate {
			return fmt.Errorf("%w: duplicate manifest entry %q", ErrInvalidArchive, entry.Path)
		}
		byPath[entry.Path] = entry
	}
	for _, file := range files {
		entry, ok := byPath[file.Path]
		if !ok {
			return fmt.Errorf("%w: archive entry %q is missing from the manifest", ErrInvalidArchive, file.Path)
		}
		if int64(len(file.Data)) != entry.Size {
			return fmt.Errorf("%w: size mismatch for %q", ErrInvalidArchive, file.Path)
		}
		sum := sha256.Sum256(file.Data)
		got := hex.EncodeToString(sum[:])
		if !strings.EqualFold(got, entry.SHA256) {
			return fmt.Errorf("%w: hash mismatch for %q", ErrInvalidArchive, file.Path)
		}
	}
	return nil
}

// ValidatePath rejects absolute, escaping, and platform-unsafe paths.
func ValidatePath(p string) error {
	if p == "" {
		return fmt.Errorf("%w: empty entry path", ErrInvalidArchive)
	}
	if len(p) > 300 {
		return fmt.Errorf("%w: entry path is too long", ErrInvalidArchive)
	}
	clean := path.Clean(p)
	if clean != p || clean == "." || clean == ".." {
		return fmt.Errorf("%w: unsafe entry path %q", ErrInvalidArchive, p)
	}
	if strings.HasPrefix(clean, "/") || strings.HasPrefix(clean, "\\") {
		return fmt.Errorf("%w: absolute entry path %q", ErrInvalidArchive, p)
	}
	if strings.Contains(clean, "..") {
		return fmt.Errorf("%w: unsafe entry path %q", ErrInvalidArchive, p)
	}
	// Reject Windows drive/volume syntax even on non-Windows builds.
	if len(clean) >= 2 && clean[1] == ':' {
		return fmt.Errorf("%w: absolute entry path %q", ErrInvalidArchive, p)
	}
	if strings.ContainsRune(clean, 0) {
		return fmt.Errorf("%w: entry path contains NUL", ErrInvalidArchive)
	}
	return nil
}

// Extract writes the archive's files under dir, validating every path.
func Extract(dir string, files []File) error {
	for _, file := range files {
		if err := ValidatePath(file.Path); err != nil {
			return err
		}
		target := path.Join(dir, file.Path)
		if err := os.MkdirAll(path.Dir(target), 0o755); err != nil {
			return fmt.Errorf("bundle: create dir: %w", err)
		}
		mode := file.Mode
		if mode == 0 {
			mode = 0o644
		}
		if err := os.WriteFile(target, file.Data, mode.Perm()); err != nil {
			return fmt.Errorf("bundle: write %s: %w", file.Path, err)
		}
	}
	return nil
}

// ReadFile returns one entry's bytes ("" when absent).
func ReadFile(files []File, name string) ([]byte, bool) {
	for _, file := range files {
		if file.Path == name {
			return file.Data, true
		}
	}
	return nil, false
}

// JSONFile is a small helper for assembling text entries.
func JSONFile(p string, v any) (File, error) {
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return File{}, err
	}
	return File{Path: p, Data: data, Mode: 0o644}, nil
}

// Buffer is a convenience for tests: encode and return the bytes.
func Buffer(manifest Manifest, files []File) ([]byte, error) {
	var buf bytes.Buffer
	if err := Write(&buf, manifest, files); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
