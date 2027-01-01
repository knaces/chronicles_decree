package backup

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// snapshotInto writes the system DB snapshot, profile/chat databases, and all
// remaining regular data files into outDir. Files are copied before the
// databases, so one deleted meanwhile is still there for the rows that name it,
// and once more after them for files that came or changed meanwhile. A media
// file still missing is looked into once more, with new copies of the databases.
func (m *Manager) snapshotInto(ctx context.Context, outDir string) error {
	started := time.Now().Add(-2 * time.Second) // file times can be this coarse
	if err := m.copyDataTree(ctx, outDir, time.Time{}); err != nil {
		return err
	}
	if err := m.systemDB.SnapshotTo(ctx, filepath.Join(outDir, systemFile)); err != nil {
		return fmt.Errorf("snapshot %s: %w", systemFile, err)
	}
	missing, err := m.snapshotAccounts(ctx, outDir, started)
	if err != nil || len(missing) == 0 {
		return err
	}
	// A file that came after the first pass and was deleted once its row was
	// copied is in neither pass. A new copy of the databases no longer names it.
	if err := removeAccountDatabases(outDir); err != nil {
		return err
	}
	before := missing
	if missing, err = m.snapshotAccounts(ctx, outDir, started); err != nil {
		return err
	}
	for file := range missing {
		if !before[file] {
			return apperr.Busy("pictures or sounds were deleted while the backup was made; try again")
		}
		// Named twice and not there: the app itself has lost it, and no later
		// backup could have it either.
		slog.Default().Warn("backup: a file that the data names does not exist", "path", file)
	}
	return nil
}

// snapshotAccounts copies the account databases and the files that came or
// changed since, and returns the media files that the copied rows name but the
// snapshot does not have.
func (m *Manager) snapshotAccounts(ctx context.Context, outDir string, since time.Time) (map[string]bool, error) {
	if err := m.snapshotSpaces(ctx, outDir); err != nil {
		return nil, err
	}
	if err := m.copyDataTree(ctx, outDir, since); err != nil {
		return nil, err
	}
	missing := map[string]bool{}
	err := eachAccountDatabase(outDir, func(p, accountID string, tier storage.Tier) error {
		paths, err := storage.MediaPaths(ctx, p, tier)
		if tier == storage.Chat && storage.IsDamaged(err) {
			return nil // copied as it is, above
		}
		if err != nil {
			return err
		}
		for _, rel := range paths {
			file := path.Join("users", accountID, "media", rel)
			if _, err := os.Lstat(filepath.Join(outDir, filepath.FromSlash(file))); errors.Is(err, os.ErrNotExist) {
				missing[file] = true
			} else if err != nil {
				return err
			}
		}
		return nil
	})
	removeSQLiteSidecars(outDir) // reading a database can leave some
	return missing, err
}

func removeAccountDatabases(outDir string) error {
	return eachAccountDatabase(outDir, func(p, _ string, _ storage.Tier) error { return os.Remove(p) })
}

// eachAccountDatabase calls fn for the profile and chat databases of a snapshot.
func eachAccountDatabase(outDir string, fn func(p, accountID string, tier storage.Tier) error) error {
	return filepath.WalkDir(outDir, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		rel, err := filepath.Rel(outDir, p)
		if err != nil {
			return err
		}
		relSlash := filepath.ToSlash(rel)
		tier, ok := classifyDBTier(relSlash)
		if !ok || tier == storage.System {
			return nil
		}
		return fn(p, strings.Split(relSlash, "/")[1], tier)
	})
}

func (m *Manager) snapshotSpaces(ctx context.Context, outDir string) error {
	usersDir := filepath.Join(m.dataDir, "users")
	entries, err := os.ReadDir(usersDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return err
		}
		accountID := entry.Name()
		liveDir := filepath.Join(usersDir, accountID)
		info, err := os.Lstat(liveDir)
		if err != nil {
			return err
		}
		if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
			continue
		}
		liveProfile := filepath.Join(liveDir, "profile.db")
		pinfo, err := os.Lstat(liveProfile)
		switch {
		case err == nil && pinfo.Mode().IsRegular():
			dst := filepath.Join(outDir, "users", accountID, "profile.db")
			if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
				return err
			}
			if m.profiles != nil {
				if err := m.profiles.SnapshotProfile(ctx, accountID, dst); err != nil {
					return fmt.Errorf("snapshot profile %q: %w", accountID, err)
				}
			} else {
				if err := storage.CopyClosedDB(ctx, liveProfile, dst); err != nil {
					return fmt.Errorf("snapshot profile %q: %w", accountID, err)
				}
			}
		case err != nil && !errors.Is(err, os.ErrNotExist):
			return err
		}
		if err := m.snapshotChats(ctx, accountID, liveDir, outDir); err != nil {
			return err
		}
	}
	return nil
}

func (m *Manager) snapshotChats(ctx context.Context, accountID, liveDir, outDir string) error {
	chatsDir := filepath.Join(liveDir, "chats")
	entries, err := os.ReadDir(chatsDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	for _, entry := range entries {
		name := entry.Name()
		// Only chat databases; restore rejects anything else named *.db.
		if !strings.HasPrefix(name, "Chat_") || !isDBFilename(name) {
			continue
		}
		live := filepath.Join(chatsDir, name)
		info, err := os.Lstat(live)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			continue
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		dst := filepath.Join(outDir, "users", accountID, "chats", name)
		if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
			return err
		}
		if m.opts.ChatSnapshot != nil {
			err = m.opts.ChatSnapshot(ctx, accountID, live, dst)
		} else {
			err = storage.CopyClosedDB(ctx, live, dst)
		}
		if storage.IsDamaged(err) {
			// Kept as it is: one damaged chat must not cost the rest its backup.
			slog.Warn("backup: a damaged chat is copied as it is", "file", name, "error", err)
			err = copyRegularFile(live, dst)
		}
		if err != nil {
			return fmt.Errorf("snapshot chat %q for %q: %w", name, accountID, err)
		}
	}
	return nil
}

// copyDataTree copies remaining regular files (secret keys, shared folders,
// etc.) while skipping backups, cache, restore artifacts, temp files, known
// databases (handled above), stray *.db files (restore rejects them),
// sidecars, non-regular/symlink entries, and files removed during the walk. A
// file already copied is copied again only when it changed after since.
func (m *Manager) copyDataTree(ctx context.Context, outDir string, since time.Time) error {
	return filepath.WalkDir(m.dataDir, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			if p != m.dataDir && errors.Is(walkErr, os.ErrNotExist) {
				return nil
			}
			return walkErr
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if p == m.dataDir {
			return nil
		}
		rel, err := filepath.Rel(m.dataDir, p)
		if err != nil {
			return err
		}
		relSlash := filepath.ToSlash(rel)
		top := firstPathSegment(relSlash)
		if top == relSlash && skipSnapshotTopLevel(top) {
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if isTempName(d.Name()) {
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		info, err := d.Info()
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return nil
		}
		if info.IsDir() {
			return nil
		}
		if !info.Mode().IsRegular() {
			return nil
		}
		if _, ok := classifyDBTier(relSlash); ok || isDBFilename(relSlash) {
			return nil
		}
		if isSidecarPath(relSlash) {
			return nil
		}
		target, err := joinUnder(outDir, relSlash)
		if err != nil {
			return err
		}
		if _, serr := os.Lstat(target); serr == nil && info.ModTime().Before(since) {
			return nil
		}
		err = copyRegularFile(p, target)
		if errors.Is(err, os.ErrNotExist) {
			if _, serr := os.Lstat(p); errors.Is(serr, os.ErrNotExist) {
				return nil
			}
		}
		return err
	})
}

func copyRegularFile(src, dst string) error {
	info, err := os.Lstat(src)
	if err != nil {
		return err
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
		return fmt.Errorf("%q is not a regular file", src)
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	perm := info.Mode().Perm()
	if perm == 0 {
		perm = 0o644
	}
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, perm)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(out, in)
	closeErr := out.Close()
	if copyErr != nil {
		return copyErr
	}
	return closeErr
}

// copyTreeSafe copies a directory tree of regular files, rejecting symlinks
// and special entries and enforcing destination containment.
func copyTreeSafe(ctx context.Context, src, dst string) error {
	info, err := os.Lstat(src)
	if err != nil {
		return err
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return fmt.Errorf("%q is not a directory", src)
	}
	return filepath.WalkDir(src, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		rel, err := filepath.Rel(src, p)
		if err != nil {
			return err
		}
		if rel == "." {
			return os.MkdirAll(dst, 0o755)
		}
		relSlash := filepath.ToSlash(rel)
		entryInfo, err := d.Info()
		if err != nil {
			return err
		}
		if entryInfo.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("%s is a symbolic link", relSlash)
		}
		target, err := joinUnder(dst, relSlash)
		if err != nil {
			return err
		}
		if entryInfo.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		if !entryInfo.Mode().IsRegular() {
			return fmt.Errorf("%s is not a regular file", relSlash)
		}
		return copyRegularFile(p, target)
	})
}

// removeSQLiteSidecars drops WAL/SHM files from a staging directory so only
// manifest-verified database files are swapped into the live tree.
func removeSQLiteSidecars(root string) {
	_ = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		name := d.Name()
		if strings.HasSuffix(name, "-wal") || strings.HasSuffix(name, "-shm") {
			_ = os.Remove(p)
		}
		return nil
	})
}

// removeManifestSidecars drops sidecars only for manifest-listed databases;
// compatibility inspection of a WAL-mode database file can leave read-only
// sidecar files beside it, which must not enter the live data tree.
func removeManifestSidecars(root string, manifest Manifest) {
	for _, entry := range manifest.Files {
		if _, ok := classifyDBTier(entry.Path); !ok {
			continue
		}
		p := filepath.Join(root, filepath.FromSlash(entry.Path))
		_ = os.Remove(p + "-wal")
		_ = os.Remove(p + "-shm")
	}
}

func hashFile(p string) (int64, string, error) {
	f, err := os.Open(p)
	if err != nil {
		return 0, "", err
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(h, f)
	if err != nil {
		return 0, "", err
	}
	return n, hex.EncodeToString(h.Sum(nil)), nil
}

func validSHA256(s string) bool {
	if len(s) != 64 {
		return false
	}
	_, err := hex.DecodeString(s)
	return err == nil
}

func buildManifest(root string, createdAt int64, appVersion string) (Manifest, error) {
	files := make([]FileEntry, 0)
	err := filepath.WalkDir(root, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
			return nil
		}
		rel, err := filepath.Rel(root, p)
		if err != nil {
			return err
		}
		relSlash := filepath.ToSlash(rel)
		if relSlash == manifestName || isSidecarPath(relSlash) {
			return nil
		}
		if err := safeRelPath(relSlash); err != nil {
			return fmt.Errorf("snapshot path %q: %w", relSlash, err)
		}
		size, sum, err := hashFile(p)
		if err != nil {
			return err
		}
		files = append(files, FileEntry{Path: relSlash, Size: size, SHA256: sum})
		return nil
	})
	if err != nil {
		return Manifest{}, err
	}
	sort.Slice(files, func(i, j int) bool { return files[i].Path < files[j].Path })
	return Manifest{
		Format:     Format,
		Version:    Version,
		CreatedAt:  createdAt,
		AppVersion: appVersion,
		Files:      files,
	}, nil
}

func writeManifest(dir string, manifest Manifest) error {
	raw, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, manifestName), append(raw, '\n'), 0o644)
}

func readManifest(dir string) (Manifest, error) {
	raw, err := os.ReadFile(filepath.Join(dir, manifestName))
	if err != nil {
		return Manifest{}, err
	}
	var manifest Manifest
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return Manifest{}, validationErr("backup manifest is invalid", fmt.Errorf("decode %s: %w", manifestName, err))
	}
	if err := validateManifest(manifest); err != nil {
		return Manifest{}, err
	}
	return manifest, nil
}

func validateManifest(manifest Manifest) error {
	if manifest.Format != Format {
		return validationErr(fmt.Sprintf("unsupported backup format %q", manifest.Format), nil)
	}
	if manifest.Version != Version {
		return validationErr(fmt.Sprintf("unsupported backup version %d", manifest.Version), nil)
	}
	if len(manifest.Files) == 0 {
		return validationErr("backup manifest has no files", nil)
	}
	seen := make(map[string]struct{}, len(manifest.Files))
	hasSystem := false
	for _, entry := range manifest.Files {
		if err := safeRelPath(entry.Path); err != nil {
			return validationErr(fmt.Sprintf("backup manifest path %q is invalid", entry.Path), err)
		}
		if isReservedTopLevel(firstPathSegment(entry.Path)) {
			return validationErr(fmt.Sprintf("backup manifest path %q uses a reserved name", entry.Path), nil)
		}
		if isSidecarPath(entry.Path) {
			return validationErr(fmt.Sprintf("backup manifest lists SQLite sidecar %q", entry.Path), nil)
		}
		if _, dup := seen[entry.Path]; dup {
			return validationErr(fmt.Sprintf("backup manifest lists duplicate path %q", entry.Path), nil)
		}
		seen[entry.Path] = struct{}{}
		if entry.Size < 0 {
			return validationErr(fmt.Sprintf("backup manifest path %q has a negative size", entry.Path), nil)
		}
		if !validSHA256(entry.SHA256) {
			return validationErr(fmt.Sprintf("backup manifest path %q has an invalid sha256", entry.Path), nil)
		}
		if entry.Path == systemFile {
			hasSystem = true
		}
	}
	if !hasSystem {
		return validationErr("backup manifest is missing "+systemFile, nil)
	}
	return nil
}

// validateStageFiles verifies the staged/backup tree: no symlinks or special
// entries, no reserved top-level names, no unexpected files (SQLite sidecars
// are rejected: snapshots are self-contained single-file databases), and exact
// manifest sizes and checksums.
func validateStageFiles(stageDir string, manifest Manifest) error {
	manifestSet := make(map[string]struct{}, len(manifest.Files))
	for _, entry := range manifest.Files {
		manifestSet[entry.Path] = struct{}{}
	}

	err := filepath.WalkDir(stageDir, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		rel, err := filepath.Rel(stageDir, p)
		if err != nil {
			return err
		}
		if rel == "." {
			return nil
		}
		relSlash := filepath.ToSlash(rel)
		info, err := d.Info()
		if err != nil {
			return err
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return validationErr(fmt.Sprintf("restore contains symbolic link %q", relSlash), nil)
		}
		if info.IsDir() {
			if isReservedTopLevel(firstPathSegment(relSlash)) {
				return validationErr(fmt.Sprintf("restore contains reserved directory %q", relSlash), nil)
			}
			return nil
		}
		if !info.Mode().IsRegular() {
			return validationErr(fmt.Sprintf("restore contains unsupported entry %q", relSlash), nil)
		}
		if relSlash == manifestName {
			return nil
		}
		if isReservedTopLevel(firstPathSegment(relSlash)) {
			return validationErr(fmt.Sprintf("restore contains reserved path %q", relSlash), nil)
		}
		if _, ok := manifestSet[relSlash]; ok {
			return nil
		}
		return validationErr(fmt.Sprintf("restore contains unexpected file %q", relSlash), nil)
	})
	if err != nil {
		return err
	}

	for _, entry := range manifest.Files {
		p, err := joinUnder(stageDir, entry.Path)
		if err != nil {
			return validationErr(fmt.Sprintf("backup manifest path %q is invalid", entry.Path), err)
		}
		info, err := os.Lstat(p)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return validationErr(fmt.Sprintf("backup file %q is missing", entry.Path), nil)
			}
			return err
		}
		if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
			return validationErr(fmt.Sprintf("backup file %q is not a regular file", entry.Path), nil)
		}
		if info.Size() != entry.Size {
			return validationErr(fmt.Sprintf("backup file %q size mismatch", entry.Path), nil)
		}
		_, sum, err := hashFile(p)
		if err != nil {
			return err
		}
		if !strings.EqualFold(sum, entry.SHA256) {
			return validationErr(fmt.Sprintf("backup file %q checksum mismatch", entry.Path), nil)
		}
	}
	return nil
}

// validateStageCompat rejects unknown database paths and databases whose
// schema this binary does not read, except for single chats.
func validateStageCompat(ctx context.Context, stageDir string, manifest Manifest) error {
	for _, entry := range manifest.Files {
		tier, ok := classifyDBTier(entry.Path)
		if !ok {
			if isDBFilename(entry.Path) {
				return validationErr(fmt.Sprintf("backup contains unknown database path %q", entry.Path), nil)
			}
			continue
		}
		p, err := joinUnder(stageDir, entry.Path)
		if err != nil {
			return validationErr(fmt.Sprintf("backup manifest path %q is invalid", entry.Path), err)
		}
		if err := storage.CheckCompatible(ctx, p, tier); err != nil {
			if tier == storage.Chat && ctx.Err() == nil {
				// Restored as it is: the app marks a chat it cannot read, and the
				// rest of the backup is not lost for it.
				slog.Warn("backup: a chat in the backup cannot be read by this version", "file", entry.Path, "error", err)
				continue
			}
			if errors.Is(err, storage.ErrSchemaTooNew) {
				return validationErr(fmt.Sprintf("backup file %q schema is newer than this build supports", entry.Path), err)
			}
			if errors.Is(err, storage.ErrSchemaTooOld) {
				return validationErr(fmt.Sprintf("backup file %q is from an older version that this build does not read", entry.Path), err)
			}
			return validationErr(fmt.Sprintf("backup file %q is not a valid %s database", entry.Path, tier), err)
		}
	}
	return nil
}
