// Package sharing owns read-only shared drop folders: the public root
// <data>/shared and the per-account root <data>/users/<id>/shared. It lists
// and reads only regular files with allowed extensions under a size cap; no
// watcher, traversal, symlink following, auto-import, or export.
package sharing

import (
	"context"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"chronicles-decree/server/internal/apperr"
)

// Root names select a shared drop folder.
const (
	RootPublic  = "public"
	RootProfile = "profile"
)

// DefaultMaxBytes is the default per-file read cap (64 MiB).
const DefaultMaxBytes int64 = 64 << 20

var allowedExtensions = map[string]bool{
	".json": true,
	".md":   true,
	".txt":  true,
	".zst":  true,
}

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

// ValidateName rejects names that are not a single safe path segment.
func ValidateName(name string) error {
	if name == "" || name == "." || name == ".." {
		return apperr.Validation("invalid shared file name", "")
	}
	if strings.ContainsAny(name, "/\\") || strings.ContainsRune(name, 0) {
		return apperr.Validation("invalid shared file name", name)
	}
	if filepath.Base(name) != name {
		return apperr.Validation("invalid shared file name", name)
	}
	if strings.TrimSpace(name) != name {
		return apperr.Validation("invalid shared file name", name)
	}
	return nil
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
// following symlinks.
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
	full := filepath.Join(dir, name)
	info, err := os.Lstat(full)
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
	data, err := os.ReadFile(full)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, apperr.NotFound("shared file not found")
		}
		return nil, err
	}
	if int64(len(data)) > m.maxBytes {
		return nil, apperr.Validation("shared file exceeds the size limit", name)
	}
	return data, nil
}

func allowedName(name string) bool {
	if ValidateName(name) != nil {
		return false
	}
	return allowedExtensions[strings.ToLower(filepath.Ext(name))]
}
