// Package backup owns on-disk data backups under <data>/backups and the
// staged restore handoff applied before the next server start.
package backup

import (
	"archive/zip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"chronicles-decree/server/src/fsutil"
	"chronicles-decree/server/src/storage"
)

const (
	backupsDirName = "backups"
	pendingName    = "restore.pending.json"
	stagingName    = ".restore-staging"
	oldPrefix      = ".restore-old-"
)

var (
	// ErrNotFound reports a missing backup.
	ErrNotFound = errors.New("backup: not found")
	// ErrInvalidName rejects a path-like backup name.
	ErrInvalidName = errors.New("backup: invalid name")
)

// Backup is one backup summary for the UI.
type Backup struct {
	Name      string `json:"name"`
	CreatedAt string `json:"created_at"`
	Files     int    `json:"files"`
}

// PendingRestore is the marker written by StageRestore and consumed by
// ApplyPending on the next start.
type PendingRestore struct {
	Source    string `json:"source"`
	Staged    string `json:"staged"`
	CreatedAt string `json:"created_at"`
}

// Manager owns the backup directory for one data root.
type Manager struct {
	dataDir string
	root    string
	mu      sync.Mutex
}

// New creates a backup manager rooted at <dataDir>/backups.
func New(dataDir string) *Manager {
	return &Manager{dataDir: dataDir, root: filepath.Join(dataDir, backupsDirName)}
}

// Root is the absolute backup directory.
func (m *Manager) Root() string { return m.root }

func validName(name string) bool {
	name = strings.TrimSpace(name)
	if name == "" || name == "." || name == ".." || strings.ContainsAny(name, `/\`) {
		return false
	}
	return filepath.Base(name) == name && !strings.HasPrefix(name, ".")
}

// Create snapshots the live data into a new timestamped backup.
func (m *Manager) Create(ctx context.Context) (Backup, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := os.MkdirAll(m.root, 0o755); err != nil {
		return Backup{}, err
	}
	base := time.Now().UTC().Format("20060102-150405")
	name := base
	for i := 2; ; i++ {
		if _, err := os.Stat(filepath.Join(m.root, name)); errors.Is(err, os.ErrNotExist) {
			break
		}
		name = fmt.Sprintf("%s-%d", base, i)
	}
	dir := filepath.Join(m.root, name)
	manifest, err := storage.BackupData(ctx, m.dataDir, dir)
	if err != nil {
		_ = os.RemoveAll(dir)
		return Backup{}, err
	}
	return summarize(name, manifest), nil
}

// List returns valid backups, newest first.
func (m *Manager) List() ([]Backup, error) {
	entries, err := os.ReadDir(m.root)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return []Backup{}, nil
		}
		return nil, err
	}
	out := make([]Backup, 0, len(entries))
	for _, entry := range entries {
		if !entry.IsDir() || !validName(entry.Name()) {
			continue
		}
		dir := filepath.Join(m.root, entry.Name())
		manifest, err := storage.ReadBackupManifest(dir)
		if err != nil {
			continue // broken/foreign backup folder
		}
		out = append(out, summarize(entry.Name(), manifest))
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].CreatedAt != out[j].CreatedAt {
			return out[i].CreatedAt > out[j].CreatedAt
		}
		return out[i].Name > out[j].Name
	})
	return out, nil
}

// Get returns one backup summary and its manifest.
func (m *Manager) Get(name string) (Backup, storage.BackupManifest, error) {
	if !validName(name) {
		return Backup{}, storage.BackupManifest{}, ErrInvalidName
	}
	dir := filepath.Join(m.root, name)
	manifest, err := storage.ReadBackupManifest(dir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return Backup{}, storage.BackupManifest{}, ErrNotFound
		}
		return Backup{}, storage.BackupManifest{}, err
	}
	return summarize(name, manifest), manifest, nil
}

// Delete removes one backup folder.
func (m *Manager) Delete(name string) error {
	if !validName(name) {
		return ErrInvalidName
	}
	dir := filepath.Join(m.root, name)
	if _, err := os.Stat(dir); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return ErrNotFound
		}
		return err
	}
	return os.RemoveAll(dir)
}

// WriteZip streams one backup folder as a zip archive.
func (m *Manager) WriteZip(w io.Writer, name string) error {
	if !validName(name) {
		return ErrInvalidName
	}
	dir := filepath.Join(m.root, name)
	if _, err := os.Stat(dir); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return ErrNotFound
		}
		return err
	}
	zw := zip.NewWriter(w)
	defer func() { _ = zw.Close() }()
	return filepath.WalkDir(dir, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			return nil
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			return nil
		}
		rel, err := filepath.Rel(dir, path)
		if err != nil {
			return err
		}
		header, err := zip.FileInfoHeader(info)
		if err != nil {
			return err
		}
		header.Name = filepath.ToSlash(rel)
		out, err := zw.CreateHeader(header)
		if err != nil {
			return err
		}
		in, err := os.Open(path)
		if err != nil {
			return err
		}
		_, copyErr := io.Copy(out, in)
		_ = in.Close()
		return copyErr
	})
}

// StageRestore validates one backup, copies it into the staging folder, and
// writes the pending-restore marker. The swap happens before the next start.
func (m *Manager) StageRestore(ctx context.Context, name string) (PendingRestore, error) {
	if !validName(name) {
		return PendingRestore{}, ErrInvalidName
	}
	m.mu.Lock()
	defer m.mu.Unlock()

	src := filepath.Join(m.root, name)
	if _, err := storage.ReadBackupManifest(src); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return PendingRestore{}, ErrNotFound
		}
		return PendingRestore{}, err
	}

	stage := filepath.Join(m.dataDir, stagingName)
	_ = os.RemoveAll(stage)
	if err := os.MkdirAll(stage, 0o755); err != nil {
		return PendingRestore{}, err
	}
	if _, err := fsutil.CopyTree(src, stage, fsutil.DefaultLimits()); err != nil {
		_ = os.RemoveAll(stage)
		return PendingRestore{}, err
	}
	if err := validateData(ctx, stage); err != nil {
		_ = os.RemoveAll(stage)
		return PendingRestore{}, err
	}
	removeSQLiteSidecars(stage)
	pending := PendingRestore{
		Source: name, Staged: stagingName,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	raw, err := json.MarshalIndent(pending, "", "  ")
	if err != nil {
		return PendingRestore{}, err
	}
	marker := filepath.Join(m.dataDir, pendingName)
	tmp := marker + ".tmp"
	if err := os.WriteFile(tmp, append(raw, '\n'), 0o600); err != nil {
		return PendingRestore{}, err
	}
	if err := os.Rename(tmp, marker); err != nil {
		_ = os.Remove(tmp)
		return PendingRestore{}, err
	}
	return pending, nil
}

// Pending reports the staged restore marker, if one exists.
func (m *Manager) Pending() (PendingRestore, bool, error) {
	raw, err := os.ReadFile(filepath.Join(m.dataDir, pendingName))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return PendingRestore{}, false, nil
		}
		return PendingRestore{}, false, err
	}
	var pending PendingRestore
	if err := json.Unmarshal(raw, &pending); err != nil {
		return PendingRestore{}, false, fmt.Errorf("restore marker: %w", err)
	}
	return pending, true, nil
}

// ApplyPending swaps a staged restore into the live data directory. It must
// run before any storage handle is opened (main calls it before bootstrap).
func ApplyPending(dataDir string) error {
	marker := filepath.Join(dataDir, pendingName)
	raw, err := os.ReadFile(marker)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	var pending PendingRestore
	if err := json.Unmarshal(raw, &pending); err != nil {
		return fmt.Errorf("restore marker: %w", err)
	}
	stageName := filepath.Base(strings.TrimSpace(pending.Staged))
	if stageName == "." || stageName == ".." || stageName == "" {
		return fmt.Errorf("restore marker: invalid staged directory")
	}
	stage := filepath.Join(dataDir, stageName)
	if _, err := storage.ReadBackupManifest(stage); err != nil {
		return fmt.Errorf("staged restore: %w", err)
	}
	if err := validateData(context.Background(), stage); err != nil {
		return fmt.Errorf("staged restore: %w", err)
	}
	removeSQLiteSidecars(stage)

	oldName := fmt.Sprintf("%s%d", oldPrefix, time.Now().UnixNano())
	oldDir := filepath.Join(dataDir, oldName)
	if err := os.MkdirAll(oldDir, 0o755); err != nil {
		return err
	}

	var movedOld, movedNew []string
	rollback := func() {
		for _, name := range movedNew {
			_ = os.Rename(filepath.Join(dataDir, name), filepath.Join(stage, name))
		}
		for _, name := range movedOld {
			_ = os.Rename(filepath.Join(oldDir, name), filepath.Join(dataDir, name))
		}
	}
	entries, err := os.ReadDir(dataDir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		name := entry.Name()
		if name == backupsDirName || name == pendingName || name == stageName || name == oldName ||
			strings.HasPrefix(name, oldPrefix) {
			continue
		}
		if err := os.Rename(filepath.Join(dataDir, name), filepath.Join(oldDir, name)); err != nil {
			rollback()
			return fmt.Errorf("stage live %s: %w", name, err)
		}
		movedOld = append(movedOld, name)
	}

	stagedEntries, err := os.ReadDir(stage)
	if err != nil {
		rollback()
		return err
	}
	for _, entry := range stagedEntries {
		name := entry.Name()
		if name == "manifest.json" {
			continue
		}
		if err := os.Rename(filepath.Join(stage, name), filepath.Join(dataDir, name)); err != nil {
			rollback()
			return fmt.Errorf("apply restore %s: %w", name, err)
		}
		movedNew = append(movedNew, name)
	}
	if _, err := os.Stat(filepath.Join(dataDir, storage.SystemFile)); err != nil {
		rollback()
		return fmt.Errorf("restored data has no %s: %w", storage.SystemFile, err)
	}
	_ = os.Remove(marker)
	_ = os.RemoveAll(stage)
	_ = os.RemoveAll(oldDir)
	return nil
}

func summarize(name string, manifest storage.BackupManifest) Backup {
	return Backup{Name: name, CreatedAt: manifest.CreatedAt, Files: len(manifest.Files)}
}

func validateData(ctx context.Context, dir string) error {
	rows, err := storage.CheckData(ctx, dir)
	if err != nil {
		return err
	}
	if len(rows) == 0 {
		return fmt.Errorf("backup has no databases")
	}
	for _, row := range rows {
		if row.Integrity != "ok" {
			return fmt.Errorf("backup %s: integrity %s", row.Path, row.Integrity)
		}
	}
	return nil
}

// removeSQLiteSidecars drops WAL/SHM files created by validation reads; a
// backup snapshot itself never contains them.
func removeSQLiteSidecars(root string) {
	_ = filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return nil
		}
		name := entry.Name()
		if strings.HasSuffix(name, "-wal") || strings.HasSuffix(name, "-shm") {
			_ = os.Remove(path)
		}
		return nil
	})
}
