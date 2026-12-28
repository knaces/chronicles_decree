// Package bundle owns the portable files of the app: JSON bundles, and zip
// archives that hold a JSON bundle with one item next to its files. A person
// can open, change and make both by hand, so reading is lenient about the
// wrapping and strict about paths and sizes.
package bundle

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"slices"
	"strings"
	"time"

	"chronicles-decree/server/internal/apperr"
)

// ArchiveExt and ArchiveContentType are those of an archive.
const (
	ArchiveExt         = ".zip"
	ArchiveContentType = "application/zip"
)

// MaxArchiveBytes bounds an archive, packed and unpacked. Pictures hardly
// shrink, so both are about the same.
const MaxArchiveBytes = 256 << 20

// File is one archive entry.
type File struct {
	Path string // slash-separated, relative to the archive root
	Data []byte
}

// Archive is one entity with its files.
type Archive struct {
	Kind  string
	Item  json.RawMessage
	Files []File
}

// Limits bounds archive reads (zip-bomb and traversal defense).
type Limits struct {
	MaxEntries    int
	MaxTotalBytes int64
	MaxFileBytes  int64
}

// DefaultLimits is generous for cards with many pictures but bounded.
func DefaultLimits() Limits {
	return Limits{MaxEntries: 4096, MaxTotalBytes: MaxArchiveBytes, MaxFileBytes: 64 << 20}
}

// WholeLimits is for the archives in a file of a whole profile, where a chat or
// a gallery holds as many pictures as the user made.
func WholeLimits() Limits {
	return Limits{MaxEntries: 65536, MaxTotalBytes: 1 << 30, MaxFileBytes: 256 << 20}
}

// CheckLimits refuses files that ReadArchive would not take back under limits.
func CheckLimits(files []File, limits Limits) error {
	if len(files) > limits.MaxEntries {
		return apperr.Validation("too many files for one archive", fmt.Sprintf("limit is %d", limits.MaxEntries))
	}
	var total int64
	for _, file := range files {
		if int64(len(file.Data)) > limits.MaxFileBytes {
			return apperr.Validation("a file is too large for an archive", file.Path)
		}
		// Every entry also takes its name twice and two headers.
		total += int64(len(file.Data)) + int64(2*len(file.Path)) + 256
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

// IsArchive reports whether raw starts like a zip file.
func IsArchive(raw []byte) bool { return bytes.HasPrefix(raw, []byte("PK\x03\x04")) }

// CardFile is the archive entry of the entity itself: the same JSON bundle that
// is exported without files, set out for reading.
func CardFile(kind string, item any) (File, error) {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	err := enc.Encode(struct {
		Format  string `json:"format"`
		Version int    `json:"version"`
		Kind    string `json:"kind"`
		Items   []any  `json:"items"`
	}{JSONFormat, JSONVersion, kind, []any{item}})
	if err != nil {
		return File{}, apperr.Internal(err)
	}
	return File{Path: kind + ".json", Data: b.Bytes()}, nil
}

// WriteArchive packs files, sorted by path. at is the time they carry.
func WriteArchive(files []File, at time.Time) ([]byte, error) {
	sorted := slices.Clone(files)
	slices.SortFunc(sorted, func(a, b File) int { return strings.Compare(a.Path, b.Path) })
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for i, file := range sorted {
		if err := ValidatePath(file.Path); err != nil {
			return nil, err
		}
		if i > 0 && sorted[i-1].Path == file.Path {
			return nil, invalidArchive("duplicate entry %q", file.Path)
		}
		header := &zip.FileHeader{Name: file.Path, Method: zip.Store, Modified: at.UTC()}
		if path.Ext(file.Path) == ".json" { // pictures are packed already
			header.Method = zip.Deflate
		}
		w, err := zw.CreateHeader(header)
		if err == nil {
			_, err = w.Write(file.Data)
		}
		if err != nil {
			return nil, fmt.Errorf("bundle: write %s: %w", file.Path, err)
		}
	}
	if err := zw.Close(); err != nil {
		return nil, fmt.Errorf("bundle: close zip: %w", err)
	}
	return buf.Bytes(), nil
}

// ReadFolder reads the files of a folder as those of an archive.
func ReadFolder(dir string) ([]File, error) {
	root := os.DirFS(dir)
	var files []File
	err := fs.WalkDir(root, ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() || leftBehind(name) {
			return err
		}
		data, err := fs.ReadFile(root, name)
		files = append(files, File{Path: name, Data: data})
		return err
	})
	return files, err
}

// ReadArchive decodes and validates an archive. The entity is the only .json or
// .jsonc file at the top; one folder around everything is taken off, as packing
// a folder adds it. Files that systems leave behind and notes at the top are
// skipped. Links, repeated or unsafe paths, and files over the limits are
// refused.
func ReadArchive(raw []byte, limits Limits) (Archive, error) {
	zr, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		return Archive{}, invalidArchive("this is not a zip file: %v", err)
	}
	if len(zr.File) > limits.MaxEntries {
		return Archive{}, invalidArchive("too many entries")
	}
	var files []File
	seen := map[string]bool{}
	var total int64
	for _, entry := range zr.File {
		name := strings.ReplaceAll(entry.Name, "\\", "/")
		folder := strings.HasSuffix(name, "/")
		name = strings.TrimSuffix(name, "/")
		if err := ValidatePath(name); err != nil {
			return Archive{}, err
		}
		if folder || entry.Mode().IsDir() || leftBehind(name) {
			continue
		}
		if entry.Mode()&fs.ModeType != 0 {
			return Archive{}, invalidArchive("unsupported entry %q", name)
		}
		if entry.Flags&1 != 0 {
			return Archive{}, invalidArchive("%q is locked with a password", name)
		}
		if seen[name] {
			return Archive{}, invalidArchive("duplicate entry %q", name)
		}
		seen[name] = true
		data, err := readEntry(entry, min(limits.MaxFileBytes, limits.MaxTotalBytes-total))
		if err != nil {
			return Archive{}, err
		}
		total += int64(len(data))
		files = append(files, File{Path: name, Data: data})
	}
	return openArchive(unwrap(files))
}

func readEntry(entry *zip.File, limit int64) ([]byte, error) {
	r, err := entry.Open()
	if err != nil {
		return nil, invalidArchive("read %q: %v", entry.Name, err)
	}
	defer r.Close()
	// The size an entry states is not trusted.
	data, err := io.ReadAll(io.LimitReader(r, limit+1))
	if err != nil {
		return nil, invalidArchive("read %q: %v", entry.Name, err)
	}
	if int64(len(data)) > limit {
		return nil, invalidArchive("the archive exceeds the size limit at %q", entry.Name)
	}
	return data, nil
}

func leftBehind(name string) bool {
	return slices.ContainsFunc(strings.Split(name, "/"), func(part string) bool {
		return strings.HasPrefix(part, ".") || part == "__MACOSX" ||
			strings.EqualFold(part, "Thumbs.db") || strings.EqualFold(part, "desktop.ini")
	})
}

// unwrap takes off the one folder that holds everything.
func unwrap(files []File) []File {
	if len(files) == 0 {
		return files
	}
	root, _, _ := strings.Cut(files[0].Path, "/")
	root += "/"
	if slices.ContainsFunc(files, func(f File) bool { return !strings.HasPrefix(f.Path, root) }) {
		return files
	}
	for i := range files {
		files[i].Path = strings.TrimPrefix(files[i].Path, root)
	}
	return files
}

func openArchive(files []File) (Archive, error) {
	var out Archive
	card := ""
	for _, file := range files {
		if !strings.Contains(file.Path, "/") {
			switch strings.ToLower(path.Ext(file.Path)) {
			case ".json", ".jsonc":
				if card != "" {
					return Archive{}, invalidArchive("the archive holds two cards, %q and %q", card, file.Path)
				}
				card = file.Path
				b, err := decodeFile(file.Data, true)
				if err != nil {
					return Archive{}, err
				}
				if len(b.Items) != 1 {
					return Archive{}, invalidArchive("%q must hold one item", file.Path)
				}
				out.Kind, out.Item = b.Kind, b.Items[0]
				continue
			case ".txt", ".md":
				continue
			}
		}
		out.Files = append(out.Files, file)
	}
	if card == "" {
		return Archive{}, invalidArchive("the archive has no card: put its .json file at the top, beside the folder of pictures")
	}
	return out, nil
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
