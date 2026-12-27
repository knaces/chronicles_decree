// Package sharing owns the shared drop folders: the public root
// <data>/shared and the per-account root <data>/users/<id>/shared. It lists,
// reads, and writes only regular files with allowed extensions under a size
// cap; no watcher, traversal, symlink following, or automatic import/export.
// Who may write where is the caller's decision.
package sharing

import (
	"context"
	"crypto/rand"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/safefs"
)

// Root names select a shared drop folder.
const (
	RootPublic  = "public"
	RootProfile = "profile"
)

// DefaultMaxBytes is the default per-file read cap (256 MiB, as large as an archive can be).
const DefaultMaxBytes int64 = 256 << 20

var allowedExtensions = map[string]bool{
	".json": true,
	".md":   true,
	".txt":  true,
	".zip":  true,
}

var reservedDeviceNames = map[string]bool{
	"con": true, "prn": true, "aux": true, "nul": true,
	"com1": true, "com2": true, "com3": true, "com4": true, "com5": true,
	"com6": true, "com7": true, "com8": true, "com9": true,
	"lpt1": true, "lpt2": true, "lpt3": true, "lpt4": true, "lpt5": true,
	"lpt6": true, "lpt7": true, "lpt8": true, "lpt9": true,
}

// afterLstatHook is a test seam invoked between Lstat and Open to exercise the
// Lstat-open swap check; nil in production.
var afterLstatHook func()

// writeMu makes the exists-check and rename of a write atomic within the
// process; the public root is shared by every profile's manager.
var writeMu sync.Mutex

// FileInfo is one listable shared file.
type FileInfo struct {
	Name       string `json:"name"`
	Size       int64  `json:"size"`
	ModifiedAt int64  `json:"modified_at"` // unix milliseconds
}

// Manager owns the public and profile shared folders for one profile.
type Manager struct {
	publicDir  string
	profileDir string
	maxBytes   int64
}

// New creates a sharing manager rooted at dataDir for accountID.
func New(dataDir, accountID string) *Manager {
	m := &Manager{
		publicDir: filepath.Join(dataDir, "shared"),
		maxBytes:  DefaultMaxBytes,
	}
	if isSafeAccountID(accountID) {
		m.profileDir = filepath.Join(dataDir, "users", accountID, "shared")
	}
	return m
}

// SetMaxBytes overrides the per-file size cap (<=0 restores DefaultMaxBytes).
func (m *Manager) SetMaxBytes(limit int64) {
	if limit <= 0 {
		limit = DefaultMaxBytes
	}
	m.maxBytes = limit
}

// PublicDir returns the public shared folder path.
func (m *Manager) PublicDir() string { return m.publicDir }

// ProfileDir returns the profile shared folder path.
func (m *Manager) ProfileDir() string { return m.profileDir }

func isSafeAccountID(id string) bool {
	if id == "" || id == "." || id == ".." || strings.HasPrefix(id, ".") || strings.HasSuffix(id, ".") {
		return false
	}
	for _, r := range id {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '-', r == '_', r == '.':
		default:
			return false
		}
	}
	return true
}

func (m *Manager) rootDir(root string) (string, error) {
	switch root {
	case RootPublic:
		return m.publicDir, nil
	case RootProfile:
		if m.profileDir == "" {
			return "", apperr.Validation("invalid shared folder root", "profile")
		}
		return m.profileDir, nil
	default:
		return "", apperr.Validation("invalid shared folder root", "root must be public|profile")
	}
}

// ValidateName rejects names that are not a single safe path segment and
// rejects Windows-unsafe forms: ADS/colon, trailing spaces or dots, control
// characters, and reserved device names (including with an extension).
func ValidateName(name string) error {
	if name == "" || name == "." || name == ".." {
		return apperr.Validation("invalid shared file name", "")
	}
	if strings.ContainsAny(name, "/\\") || strings.ContainsRune(name, 0) {
		return apperr.Validation("invalid shared file name", name)
	}
	if strings.ContainsRune(name, ':') {
		return apperr.Validation("invalid shared file name", name+": colon is not allowed")
	}
	if strings.HasSuffix(name, ".") || strings.HasSuffix(name, " ") {
		return apperr.Validation("invalid shared file name", name+": trailing dot or space is not allowed")
	}
	for _, r := range name {
		if r < 0x20 || r == 0x7f {
			return apperr.Validation("invalid shared file name", name+": control character")
		}
	}
	if filepath.Base(name) != name {
		return apperr.Validation("invalid shared file name", name)
	}
	if strings.TrimSpace(name) != name {
		return apperr.Validation("invalid shared file name", name)
	}
	base := strings.ToLower(name)
	if idx := strings.IndexByte(base, '.'); idx >= 0 {
		base = base[:idx]
	}
	if reservedDeviceNames[strings.TrimSpace(base)] {
		return apperr.Validation("invalid shared file name", name+": reserved device name")
	}
	return nil
}

// verifyRoot rejects a missing, non-directory, or symlinked shared root and
// returns os.ErrNotExist-compatible error when absent.
func verifyRoot(dir, root string) error {
	info, err := os.Lstat(dir)
	if err != nil {
		return err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return apperr.Validation("shared folder root must not be a symlink", root)
	}
	if !info.IsDir() {
		return apperr.Validation("shared folder root must be a directory", root)
	}
	return nil
}

// containedPath validates that name stays inside dir and returns the full
// path after checking root and component symlink safety.
func containedPath(dir, root, name string) (string, error) {
	if err := verifyRoot(dir, root); err != nil {
		return "", err
	}
	full := filepath.Join(dir, name)
	rel, err := filepath.Rel(dir, full)
	if err != nil || rel == "." || rel == ".." || filepath.IsAbs(rel) ||
		strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", apperr.Validation("invalid shared file path", name)
	}
	if filepath.Dir(rel) != "." {
		return "", apperr.Validation("invalid shared file path", name)
	}
	return full, nil
}

// List returns listable files in root sorted by name. Missing roots yield an
// empty list. Non-regular files, symlinks, disallowed extensions, and
// over-cap files are skipped.
func (m *Manager) List(ctx context.Context, root string) ([]FileInfo, error) {
	dir, err := m.rootDir(root)
	if err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if err := verifyRoot(dir, root); err != nil {
		if os.IsNotExist(err) {
			return []FileInfo{}, nil
		}
		return nil, err
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return []FileInfo{}, nil
		}
		return nil, err
	}
	out := make([]FileInfo, 0, len(entries))
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		name := entry.Name()
		if !allowedName(name) {
			continue
		}
		info, err := os.Lstat(filepath.Join(dir, name))
		if err != nil {
			continue
		}
		if !info.Mode().IsRegular() || info.Size() > m.maxBytes {
			continue
		}
		out = append(out, FileInfo{Name: name, Size: info.Size(), ModifiedAt: info.ModTime().UnixMilli()})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

// Read returns the bytes of one shared file. Only regular, allowed-extension
// files within the size cap are readable; everything else is rejected without
// following symlinks. The file is opened before verification and the handle is
// compared to the Lstat result (os.SameFile) so an Lstat-open swap cannot
// redirect the read.
func (m *Manager) Read(ctx context.Context, root, name string) ([]byte, error) {
	dir, err := m.rootDir(root)
	if err != nil {
		return nil, err
	}
	if err := ValidateName(name); err != nil {
		return nil, err
	}
	if !allowedName(name) {
		return nil, apperr.Validation("shared file type is not allowed", filepath.Ext(name))
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if _, err := containedPath(dir, root, name); err != nil {
		if os.IsNotExist(err) {
			return nil, apperr.NotFound("shared file not found")
		}
		return nil, err
	}
	info, err := safefs.Lstat(dir, name)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, apperr.NotFound("shared file not found")
		}
		return nil, err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return nil, apperr.Validation("shared file must not be a symlink", name)
	}
	if !info.Mode().IsRegular() {
		return nil, apperr.Validation("shared file must be a regular file", name)
	}
	if info.Size() > m.maxBytes {
		return nil, apperr.Validation("shared file exceeds the size limit", name)
	}
	if afterLstatHook != nil {
		afterLstatHook()
	}
	f, finfo, err := safefs.Open(dir, name)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, apperr.NotFound("shared file not found")
		}
		return nil, apperr.Validation("shared file changed while opening", name)
	}
	defer func() { _ = f.Close() }()
	if !safefs.SameOpenedFile(info, finfo) {
		return nil, apperr.Validation("shared file changed while opening", name)
	}
	if finfo.Size() > m.maxBytes {
		return nil, apperr.Validation("shared file exceeds the size limit", name)
	}
	data, err := io.ReadAll(io.LimitReader(f, m.maxBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > m.maxBytes {
		return nil, apperr.Validation("shared file exceeds the size limit", name)
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return data, nil
}

// Write stores data as name in root, creating the root when missing. The file
// appears complete or not at all. An existing file is replaced only with
// overwrite; otherwise the write is a conflict. A non-regular target (symlink,
// directory) is never replaced.
func (m *Manager) Write(ctx context.Context, root, name string, data []byte, overwrite bool) (FileInfo, error) {
	dir, err := m.rootDir(root)
	if err != nil {
		return FileInfo{}, err
	}
	if err := ValidateName(name); err != nil {
		return FileInfo{}, err
	}
	if !allowedName(name) {
		return FileInfo{}, apperr.Validation("shared file type is not allowed", filepath.Ext(name))
	}
	if int64(len(data)) > m.maxBytes {
		return FileInfo{}, apperr.Validation("shared file exceeds the size limit", name)
	}
	if err := ctx.Err(); err != nil {
		return FileInfo{}, err
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return FileInfo{}, err
	}
	if err := verifyRoot(dir, root); err != nil {
		return FileInfo{}, err
	}
	handle, err := os.OpenRoot(dir)
	if err != nil {
		return FileInfo{}, err
	}
	defer func() { _ = handle.Close() }()

	// The temporary name has no allowed extension, so it is never listed.
	tmp := ".write-" + rand.Text() + ".tmp"
	f, err := handle.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return FileInfo{}, err
	}
	defer func() { _ = handle.Remove(tmp) }()
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return FileInfo{}, err
	}

	writeMu.Lock()
	defer writeMu.Unlock()
	switch existing, err := handle.Lstat(name); {
	case err == nil && !existing.Mode().IsRegular():
		return FileInfo{}, apperr.Validation("shared file must be a regular file", name)
	case err == nil && !overwrite:
		return FileInfo{}, apperr.Conflict("shared file already exists", nil)
	case err != nil && !os.IsNotExist(err):
		return FileInfo{}, err
	}
	if err := handle.Rename(tmp, name); err != nil {
		return FileInfo{}, err
	}
	info, err := handle.Lstat(name)
	if err != nil {
		return FileInfo{}, err
	}
	return FileInfo{Name: name, Size: info.Size(), ModifiedAt: info.ModTime().UnixMilli()}, nil
}

// Delete removes one listed file from root. Anything but a regular file is left
// alone.
func (m *Manager) Delete(ctx context.Context, root, name string) error {
	dir, err := m.rootDir(root)
	if err != nil {
		return err
	}
	if err := ValidateName(name); err != nil {
		return err
	}
	if !allowedName(name) {
		return apperr.Validation("shared file type is not allowed", filepath.Ext(name))
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := verifyRoot(dir, root); err != nil {
		if os.IsNotExist(err) {
			return apperr.NotFound("shared file not found")
		}
		return err
	}
	handle, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer func() { _ = handle.Close() }()
	writeMu.Lock()
	defer writeMu.Unlock()
	info, err := handle.Lstat(name)
	if os.IsNotExist(err) {
		return apperr.NotFound("shared file not found")
	}
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return apperr.Validation("shared file must be a regular file", name)
	}
	return handle.Remove(name)
}

func allowedName(name string) bool {
	if ValidateName(name) != nil {
		return false
	}
	return allowedExtensions[strings.ToLower(filepath.Ext(name))]
}
