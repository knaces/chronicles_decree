// Package backup owns on-disk data backups under <dataDir>/backups, manifest
// generation and validation, staged restores, and the journaled restore swap
// applied at startup before any database handle opens.
package backup

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

const (
	// Format identifies a Chronicles Decree backup manifest.
	Format = "chronicles-decree-backup"
	// Version is the current backup layout version. Version 2 snapshots are
	// self-contained single-file databases (closed DB snapshots fold WAL content
	// into the main file) and contain no SQLite sidecar files.
	Version = 2
)

const (
	backupsDir        = "backups"
	manifestName      = "manifest.json"
	pendingName       = "restore.pending.json"
	stagingName       = ".restore-staging"
	stagingAlternate  = ".restore-staging-next"
	stagingTempName   = ".restore-staging.tmp"
	oldPrefix         = ".restore-old-"
	restoreStateName  = "restore.state.json"
	restoreFailedName = "restore.failed.json"
)

const nameTimeLayout = "20060102-150405"

// Sentinel errors for backup lookups and names. Method errors also carry the
// matching apperr code; these sentinels remain discoverable with errors.Is.
var (
	ErrNotFound    = errors.New("backup: not found")
	ErrInvalidName = errors.New("backup: invalid name")
)

// FileEntry describes one file in a backup manifest.
type FileEntry struct {
	Path   string `json:"path"`
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256"`
}

// Manifest is the manifest.json written at a backup root.
type Manifest struct {
	Format     string      `json:"format"`
	Version    int         `json:"version"`
	CreatedAt  int64       `json:"created_at"`
	AppVersion string      `json:"app_version,omitempty"`
	Files      []FileEntry `json:"files"`
}

// Backup is one backup summary.
type Backup struct {
	Name      string `json:"name"`
	CreatedAt int64  `json:"created_at"`
	Files     int    `json:"files"`
	Bytes     int64  `json:"bytes"`
}

// PendingRestore is the marker written by StageRestore and consumed by
// ApplyPending on the next start.
type PendingRestore struct {
	Source    string `json:"source"`
	Staged    string `json:"staged"`
	CreatedAt int64  `json:"created_at"`
}

// ProfileSnapshotter snapshots one account's profile database into destPath.
// Integration implements this on space.Manager so backup need not import
// space.
type ProfileSnapshotter interface {
	SnapshotProfile(ctx context.Context, accountID, destPath string) error
}

// Options configures optional backup manager collaborators.
type Options struct {
	AppVersion string
	Clock      func() time.Time
	// ChatSnapshot snapshots one open chat database. Nil copies closed chat
	// files (main plus WAL/SHM sidecars when present).
	ChatSnapshot func(ctx context.Context, accountID, chatPath, destPath string) error
	// DatabaseCheck checks one account database through its owner. Nil checks
	// the closed file.
	DatabaseCheck func(ctx context.Context, accountID, dbPath string) ([]string, error)
}

// Manager owns the backup directory for one data root.
type Manager struct {
	dataDir  string
	root     string
	systemDB *storage.DB
	profiles ProfileSnapshotter
	opts     Options
	clock    func() time.Time

	mu sync.Mutex
	// checkMu admits one database check at a time.
	checkMu sync.Mutex
}

// New builds a backup manager rooted at <dataDir>/backups.
func New(dataDir string, systemDB *storage.DB, profiles ProfileSnapshotter, opts Options) *Manager {
	clock := opts.Clock
	if clock == nil {
		clock = time.Now
	}
	return &Manager{
		dataDir:  dataDir,
		root:     filepath.Join(dataDir, backupsDir),
		systemDB: systemDB,
		profiles: profiles,
		opts:     opts,
		clock:    clock,
	}
}

// Root returns the backup directory path.
func (m *Manager) Root() string { return m.root }

func errInvalidName() error {
	return &apperr.Error{
		Code:    apperr.CodeValidation,
		Message: "invalid backup name",
		Details: map[string]any{"detail": "backup name must be a single path segment without a leading dot"},
		Cause:   ErrInvalidName,
	}
}

func errNotFound() error {
	return &apperr.Error{
		Code:    apperr.CodeNotFound,
		Message: "backup not found",
		Cause:   ErrNotFound,
	}
}

func validationErr(msg string, cause error) error {
	e := apperr.Validation(msg, "")
	if cause != nil {
		e.Cause = cause
	}
	return e
}

func internalErr(err error) error {
	if err == nil {
		return nil
	}
	return apperr.Internal(err)
}

// Create snapshots the live data tree into a new timestamped backup. The
// snapshot is built in a temporary directory and renamed into place; any
// failure removes the partial directory.
func (m *Manager) Create(ctx context.Context) (Backup, error) {
	if err := ctx.Err(); err != nil {
		return Backup{}, err
	}
	if m.systemDB == nil {
		return Backup{}, internalErr(errors.New("backup: system database is not open"))
	}
	m.mu.Lock()
	defer m.mu.Unlock()

	if err := os.MkdirAll(m.root, 0o755); err != nil {
		return Backup{}, internalErr(err)
	}
	now := m.clock().UTC()
	name, err := availableName(m.root, now.Format(nameTimeLayout), os.Lstat)
	if err != nil {
		return Backup{}, internalErr(err)
	}
	tmpDir, err := os.MkdirTemp(m.root, ".creating-")
	if err != nil {
		return Backup{}, internalErr(err)
	}
	cleanup := func() { _ = os.RemoveAll(tmpDir) }

	if err := m.snapshotInto(ctx, tmpDir); err != nil {
		cleanup()
		if apperr.Is(err, apperr.CodeBusy) {
			return Backup{}, err // the message says to try again
		}
		return Backup{}, internalErr(err)
	}
	manifest, err := buildManifest(tmpDir, now.UnixMilli(), m.opts.AppVersion)
	if err != nil {
		cleanup()
		return Backup{}, internalErr(err)
	}
	if !manifestHasSystem(manifest) {
		cleanup()
		return Backup{}, internalErr(errors.New("backup: snapshot is missing " + systemFile))
	}
	if err := writeManifest(tmpDir, manifest); err != nil {
		cleanup()
		return Backup{}, internalErr(err)
	}
	finalDir := filepath.Join(m.root, name)
	if err := os.Rename(tmpDir, finalDir); err != nil {
		cleanup()
		return Backup{}, internalErr(err)
	}
	return summarize(name, manifest), nil
}

func availableName(dir, base string, lookup func(string) (os.FileInfo, error)) (string, error) {
	name := base
	for i := 2; ; i++ {
		if _, err := lookup(filepath.Join(dir, name)); errors.Is(err, os.ErrNotExist) {
			return name, nil
		} else if err != nil {
			return "", fmt.Errorf("check availability of %s: %w", name, err)
		}
		name = fmt.Sprintf("%s-%d", base, i)
	}
}

// List returns valid backups, newest first. Foreign or corrupt directories are
// skipped.
func (m *Manager) List() ([]Backup, error) {
	entries, err := os.ReadDir(m.root)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return []Backup{}, nil
		}
		return nil, internalErr(err)
	}
	out := make([]Backup, 0, len(entries))
	for _, entry := range entries {
		name := entry.Name()
		if !entry.IsDir() || !validName(name) {
			continue
		}
		manifest, err := readManifest(filepath.Join(m.root, name))
		if err != nil {
			continue
		}
		out = append(out, summarize(name, manifest))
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
func (m *Manager) Get(name string) (Backup, Manifest, error) {
	if !validName(name) {
		return Backup{}, Manifest{}, errInvalidName()
	}
	dir := filepath.Join(m.root, name)
	info, err := os.Stat(dir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return Backup{}, Manifest{}, errNotFound()
		}
		return Backup{}, Manifest{}, internalErr(err)
	}
	if !info.IsDir() {
		return Backup{}, Manifest{}, errNotFound()
	}
	manifest, err := readManifest(dir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return Backup{}, Manifest{}, errNotFound()
		}
		return Backup{}, Manifest{}, err
	}
	return summarize(name, manifest), manifest, nil
}

// Delete removes one backup directory.
func (m *Manager) Delete(name string) error {
	if !validName(name) {
		return errInvalidName()
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	dir := filepath.Join(m.root, name)
	if _, err := os.Lstat(dir); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return errNotFound()
		}
		return internalErr(err)
	}
	if err := os.RemoveAll(dir); err != nil {
		return internalErr(err)
	}
	return nil
}

// Pending reads and validates the staged restore marker.
func (m *Manager) Pending() (PendingRestore, bool, error) {
	return readPendingMarker(m.dataDir)
}

func summarize(name string, manifest Manifest) Backup {
	var total int64
	for _, f := range manifest.Files {
		total += f.Size
	}
	return Backup{
		Name:      name,
		CreatedAt: manifest.CreatedAt,
		Files:     len(manifest.Files),
		Bytes:     total,
	}
}

func manifestHasSystem(manifest Manifest) bool {
	for _, entry := range manifest.Files {
		if entry.Path == systemFile {
			return true
		}
	}
	return false
}

func readPendingMarker(dataDir string) (PendingRestore, bool, error) {
	path := filepath.Join(dataDir, pendingName)
	raw, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return PendingRestore{}, false, nil
		}
		return PendingRestore{}, false, internalErr(err)
	}
	var pending PendingRestore
	if err := json.Unmarshal(raw, &pending); err != nil {
		return PendingRestore{}, false, validationErr("restore marker is invalid", fmt.Errorf("decode %s: %w", pendingName, err))
	}
	if !validName(pending.Source) {
		return PendingRestore{}, false, validationErr("restore marker is invalid", errors.New("invalid source backup name"))
	}
	if !validStage(pending.Staged) {
		return PendingRestore{}, false, validationErr("restore marker is invalid", errors.New("invalid staged directory"))
	}
	return pending, true, nil
}
