// Package bundle owns portable JSON bundles and tar.zst sharing archives:
// a JSON manifest plus per-file size + SHA-256 integrity records, path safety,
// and bounded-read limits.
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

	"chronicles-decree/server/internal/apperr"
)

// Format identifies a bundle manifest and JSON bundle envelope.
const Format = "chronicles-decree"

// Version is the archive container version (JSON bundles are version 1).
const Version = 3

// ManifestPath is the archive entry holding the manifest.
const ManifestPath = "bundle.json"

// ManifestFile is one integrity record for an archive entry.
type ManifestFile struct {
	Path   string `json:"path"`
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256"`
}

// Manifest is the archive's self-description.
type Manifest struct {
	Format     string         `json:"format"`
	Version    int            `json:"version"`
	Kind       string         `json:"kind"` // universe | character | chat
	Name       string         `json:"name,omitempty"`
	ExportedAt string         `json:"exported_at"`
	AppVersion string         `json:"app_version,omitempty"`
	Files      []ManifestFile `json:"files,omitempty"`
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

// DefaultLimits is generous for cards with a few assets but bounded.
func DefaultLimits() Limits {
	return Limits{
		MaxEntries:    4096,
		MaxTotalBytes: 256 << 20,
		MaxFileBytes:  64 << 20,
		MaxPathLen:    300,
	}
}

// CheckLimits refuses files that Read would not take back under limits. The
// archive's own manifest counts as one more entry.
func CheckLimits(files []File, limits Limits) error {
	if len(files)+1 > limits.MaxEntries {
		return apperr.Validation("too many files for one archive", fmt.Sprintf("limit is %d", limits.MaxEntries-1))
	}
	// Room for the manifest, which names every file.
	total := int64(len(files)) * 512
	for _, file := range files {
		if int64(len(file.Data)) > limits.MaxFileBytes {
			return apperr.Validation("a file is too large for an archive", file.Path)
		}
		total += int64(len(file.Data))
	}
	if total > limits.MaxTotalBytes {
		return apperr.Validation("the content is too large for one archive", fmt.Sprintf("limit is %d MiB", limits.MaxTotalBytes>>20))
	}
	return nil
}

// ErrInvalidArchive wraps malformed or unsafe archive contents.
var ErrInvalidArchive = errors.New("bundle: invalid archive")

func invalidArchive(format string, args ...any) error {
	msg := fmt.Sprintf(format, args...)
	return &apperr.Error{Code: apperr.CodeValidation, Message: msg, Cause: ErrInvalidArchive}
}

// Write archives the manifest and files as zstd-compressed tar. Files are
// sorted by path for deterministic output; duplicate paths are rejected.
func Write(w io.Writer, manifest Manifest, files []File) error {
	manifest.Format = Format
	manifest.Version = Version
	seen := map[string]bool{ManifestPath: true}
	sorted := append([]File(nil), files...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].Path < sorted[j].Path })
	for _, file := range sorted {
		if err := ValidatePath(file.Path); err != nil {
			return err
		}
		if seen[file.Path] {
			return invalidArchive("duplicate entry %q", file.Path)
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

	zw, err := zstd.NewWriter(w, zstd.WithEncoderLevel(zstd.SpeedDefault), zstd.WithEncoderConcurrency(1))
	if err != nil {
		return fmt.Errorf("bundle: zstd writer: %w", err)
	}
	tw := tar.NewWriter(zw)
	if err := writeEntry(tw, ManifestPath, header, 0o644); err != nil {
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
// symlinks, special entries, duplicate entries, oversized entries, unsafe
// paths, and checksum mismatches are rejected.
func Read(r io.Reader, limits Limits) (Manifest, []File, error) {
	if limits.MaxEntries <= 0 {
		limits = DefaultLimits()
	}
	// The window bounds what a small archive can make the decoder allocate.
	zr, err := zstd.NewReader(r, zstd.WithDecoderMaxWindow(64<<20), zstd.WithDecoderConcurrency(1))
	if err != nil {
		return Manifest{}, nil, invalidArchive("zstd reader: %v", err)
	}
	defer zr.Close()
	tr := tar.NewReader(zr)

	var manifest Manifest
	manifestFound := false
	var files []File
	seen := map[string]bool{}
	var total int64
	entryCount := 0
	for {
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return Manifest{}, nil, invalidArchive("read tar: %v", err)
		}
		entryCount++
		if entryCount > limits.MaxEntries {
			return Manifest{}, nil, invalidArchive("too many entries")
		}
		if hdr.Typeflag == tar.TypeDir {
			if err := ValidatePath(path.Clean(strings.ReplaceAll(hdr.Name, "\\", "/"))); err != nil {
				return Manifest{}, nil, err
			}
			continue
		}
		if hdr.Typeflag != tar.TypeReg {
			return Manifest{}, nil, invalidArchive("unsupported entry %q", hdr.Name)
		}
		name := path.Clean(strings.ReplaceAll(hdr.Name, "\\", "/"))
		if err := ValidatePath(name); err != nil {
			return Manifest{}, nil, err
		}
		if limits.MaxPathLen > 0 && len(name) > limits.MaxPathLen {
			return Manifest{}, nil, invalidArchive("entry path is too long")
		}
		if seen[name] {
			return Manifest{}, nil, invalidArchive("duplicate entry %q", name)
		}
		seen[name] = true
		if hdr.Size < 0 || hdr.Size > limits.MaxFileBytes {
			return Manifest{}, nil, invalidArchive("entry %q is too large", name)
		}
		total += hdr.Size
		if total > limits.MaxTotalBytes {
			return Manifest{}, nil, invalidArchive("archive exceeds the size limit")
		}
		data, err := io.ReadAll(io.LimitReader(tr, limits.MaxFileBytes+1))
		if err != nil {
			return Manifest{}, nil, invalidArchive("read %q: %v", name, err)
		}
		if int64(len(data)) > limits.MaxFileBytes {
			return Manifest{}, nil, invalidArchive("entry %q is too large", name)
		}
		if name == ManifestPath {
			if err := json.Unmarshal(data, &manifest); err != nil {
				return Manifest{}, nil, invalidArchive("decode manifest: %v", err)
			}
			manifestFound = true
			continue
		}
		files = append(files, File{Path: name, Data: data, Mode: os.FileMode(hdr.Mode)})
	}
	if !manifestFound {
		return Manifest{}, nil, invalidArchive("missing %s", ManifestPath)
	}
	if manifest.Format != Format {
		return Manifest{}, nil, invalidArchive("unsupported format %q", manifest.Format)
	}
	switch manifest.Version {
	case 2, 3:
		if err := validateManifestFiles(manifest, files, limits); err != nil {
			return Manifest{}, nil, err
		}
	default:
		return Manifest{}, nil, invalidArchive("unsupported version %d", manifest.Version)
	}
	return manifest, files, nil
}

func validateManifestFiles(manifest Manifest, files []File, limits Limits) error {
	if len(manifest.Files) != len(files) {
		return invalidArchive("manifest lists %d files, archive contains %d", len(manifest.Files), len(files))
	}
	byPath := make(map[string]ManifestFile, len(files))
	for _, entry := range manifest.Files {
		if err := ValidatePath(entry.Path); err != nil {
			return err
		}
		if limits.MaxPathLen > 0 && len(entry.Path) > limits.MaxPathLen {
			return invalidArchive("manifest path is too long")
		}
		if entry.Size < 0 || entry.Size > limits.MaxFileBytes {
			return invalidArchive("manifest size for %q is invalid", entry.Path)
		}
		if len(entry.SHA256) != sha256.Size*2 {
			return invalidArchive("manifest hash for %q is invalid", entry.Path)
		}
		if _, err := hex.DecodeString(entry.SHA256); err != nil {
			return invalidArchive("manifest hash for %q is invalid", entry.Path)
		}
		if _, duplicate := byPath[entry.Path]; duplicate {
			return invalidArchive("duplicate manifest entry %q", entry.Path)
		}
		byPath[entry.Path] = entry
	}
	for _, file := range files {
		entry, ok := byPath[file.Path]
		if !ok {
			return invalidArchive("archive entry %q is missing from the manifest", file.Path)
		}
		if int64(len(file.Data)) != entry.Size {
			return invalidArchive("size mismatch for %q", file.Path)
		}
		sum := sha256.Sum256(file.Data)
		got := hex.EncodeToString(sum[:])
		if !strings.EqualFold(got, entry.SHA256) {
			return invalidArchive("hash mismatch for %q", file.Path)
		}
	}
	return nil
}

// ValidatePath rejects absolute, escaping, and platform-unsafe paths.
func ValidatePath(p string) error {
	if p == "" {
		return invalidArchive("empty entry path")
	}
	if len(p) > 300 {
		return invalidArchive("entry path is too long")
	}
	clean := path.Clean(p)
	if clean != p || clean == "." || clean == ".." {
		return invalidArchive("unsafe entry path %q", p)
	}
	if strings.HasPrefix(clean, "/") || strings.HasPrefix(clean, "\\") {
		return invalidArchive("absolute entry path %q", p)
	}
	if strings.Contains(clean, "..") {
		return invalidArchive("unsafe entry path %q", p)
	}
	if len(clean) >= 2 && clean[1] == ':' {
		return invalidArchive("absolute entry path %q", p)
	}
	if strings.ContainsRune(clean, 0) {
		return invalidArchive("entry path contains NUL")
	}
	return nil
}

// Buffer encodes an archive into memory (convenience for tests and export).
func Buffer(manifest Manifest, files []File) ([]byte, error) {
	var buf bytes.Buffer
	if err := Write(&buf, manifest, files); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
