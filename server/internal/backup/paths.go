package backup

import (
	"errors"
	"fmt"
	"path"
	"path/filepath"
	"strings"

	"chronicles-decree/server/internal/storage"
)

const systemFile = "App_Core.db"

// validName reports whether name is a safe backup directory basename: one
// path segment, no separators, no leading dot, no whitespace padding.
func validName(name string) bool {
	if name == "" || name == "." || name == ".." {
		return false
	}
	if strings.HasPrefix(name, ".") {
		return false
	}
	if strings.TrimSpace(name) != name {
		return false
	}
	if strings.ContainsAny(name, "/\\:\x00") {
		return false
	}
	if filepath.IsAbs(name) || filepath.VolumeName(name) != "" {
		return false
	}
	return filepath.Base(name) == name
}

// safeDirName accepts one safe directory basename (used for restore staging
// and old directories, which use a leading dot).
func safeDirName(name string) bool {
	if name == "" || name == "." || name == ".." {
		return false
	}
	if strings.ContainsAny(name, "/\\:\x00") {
		return false
	}
	if filepath.IsAbs(name) || filepath.VolumeName(name) != "" {
		return false
	}
	return filepath.Base(name) == name
}

// safeOldName accepts a generated restore rollback directory name.
func safeOldName(name string) bool {
	return safeDirName(name) && strings.HasPrefix(name, oldPrefix) && len(name) > len(oldPrefix)
}

// safeRelPath validates a manifest-relative slash path. It rejects absolute
// paths, traversal, backslashes, NUL, drive/ADS colons, and unclean paths.
func safeRelPath(p string) error {
	if p == "" || p == "." {
		return errors.New("path is empty")
	}
	if strings.ContainsRune(p, 0) {
		return errors.New("path contains NUL")
	}
	if strings.ContainsRune(p, '\\') {
		return errors.New("path contains a backslash")
	}
	if strings.HasPrefix(p, "/") {
		return errors.New("path is absolute")
	}
	if strings.ContainsRune(p, ':') {
		return errors.New("path contains a colon")
	}
	if path.Clean(p) != p {
		return errors.New("path is not clean")
	}
	for _, seg := range strings.Split(p, "/") {
		if seg == "" || seg == "." || seg == ".." {
			return errors.New("path contains an unsafe segment")
		}
	}
	return nil
}

func firstPathSegment(rel string) string {
	if i := strings.IndexByte(rel, '/'); i >= 0 {
		return rel[:i]
	}
	return rel
}

// isReservedTopLevel rejects names owned by the backup/restore machinery that
// a backup tree must never contain or overwrite.
func isReservedTopLevel(name string) bool {
	if name == "" {
		return true
	}
	switch name {
	case backupsDir, "cache", manifestName, pendingName, restoreStateName, restoreFailedName:
		return true
	}
	if name == stagingName || name == stagingTempName {
		return true
	}
	return strings.HasPrefix(name, oldPrefix) || strings.HasPrefix(name, ".restore-")
}

func isTempName(name string) bool {
	return strings.HasSuffix(name, ".tmp")
}

func skipSnapshotTopLevel(name string) bool {
	if isReservedTopLevel(name) {
		return true
	}
	return isTempName(name)
}

// skipLiveEntry reports whether a live data-directory entry stays in place
// during a restore swap.
func skipLiveEntry(name, stageName, oldName string) bool {
	switch name {
	case backupsDir, pendingName, restoreStateName, restoreFailedName, manifestName, stagingName, stageName, oldName:
		return true
	}
	if strings.HasPrefix(name, oldPrefix) || strings.HasPrefix(name, ".restore-") {
		return true
	}
	if isTempName(name) && strings.HasPrefix(name, "restore.") {
		return true
	}
	return false
}

// isSidecarPath reports whether rel names a SQLite WAL/SHM sidecar file.
func isSidecarPath(rel string) bool {
	base := path.Base(rel)
	return strings.HasSuffix(base, "-wal") || strings.HasSuffix(base, "-shm")
}

// sidecarBase returns the database path a SQLite sidecar belongs to.
func sidecarBase(rel string) (string, bool) {
	switch {
	case strings.HasSuffix(rel, "-wal"):
		return strings.TrimSuffix(rel, "-wal"), true
	case strings.HasSuffix(rel, "-shm"):
		return strings.TrimSuffix(rel, "-shm"), true
	default:
		return "", false
	}
}

func isDBFilename(rel string) bool {
	return strings.HasSuffix(strings.ToLower(path.Base(rel)), ".db")
}

// classifyDBTier maps a manifest path to its storage tier when it matches a
// known database location.
func classifyDBTier(rel string) (storage.Tier, bool) {
	if rel == systemFile {
		return storage.System, true
	}
	parts := strings.Split(rel, "/")
	if len(parts) == 3 && parts[0] == "users" && parts[2] == "profile.db" {
		return storage.Profile, true
	}
	if len(parts) == 4 && parts[0] == "users" && parts[2] == "chats" &&
		len(parts[3]) > len(".db") && strings.HasSuffix(strings.ToLower(parts[3]), ".db") {
		return storage.Chat, true
	}
	return "", false
}

// within rejects target paths that escape root.
func within(root, target string) error {
	rootAbs, err := filepath.Abs(root)
	if err != nil {
		return fmt.Errorf("resolve %q: %w", root, err)
	}
	abs, err := filepath.Abs(target)
	if err != nil {
		return fmt.Errorf("resolve %q: %w", target, err)
	}
	rel, err := filepath.Rel(rootAbs, abs)
	if err != nil {
		return fmt.Errorf("containment for %q: %w", target, err)
	}
	if rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return fmt.Errorf("%q escapes %q", target, root)
	}
	return nil
}

// joinUnder resolves a validated slash-relative path under root and enforces
// containment.
func joinUnder(root, relSlash string) (string, error) {
	if err := safeRelPath(relSlash); err != nil {
		return "", err
	}
	target := filepath.Join(root, filepath.FromSlash(relSlash))
	if err := within(root, target); err != nil {
		return "", err
	}
	return target, nil
}
