package media

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/storage"
)

// Gallery caps and normalization limits shared by CRUD and archive import.
const (
	MaxGalleryFileBytes = 8 << 20
	MaxGalleryTags      = 32
	MaxGalleryTagRunes  = 64
	MaxGalleryNoteRunes = 500
)

// maxUploadImages bounds one bulk upload. An archive is bounded by the limits
// its reader applies instead.
const maxUploadImages = 256

const (
	mediaArchivePrefix   = "media/"
	mediaManifestName    = "manifest.json"
	mediaManifestPath    = mediaArchivePrefix + mediaManifestName
	mediaManifestVersion = 1
)

// Asset is one entity gallery row in the profile entity_media table.
// StoragePath stays server-internal (never serialized into artifact events or
// API DTOs) and is retained for Go-side bytes routes and media hooks.
type Asset struct {
	ID string `json:"id"`
	// ShortID is what cards, commands and people call the picture. It is unique
	// in its gallery and travels with exports.
	ShortID     string   `json:"short_id"`
	EntityKind  string   `json:"entity_kind"`
	EntityID    string   `json:"entity_id"`
	StoragePath string   `json:"-"`
	MIME        string   `json:"mime"`
	SizeBytes   int64    `json:"size_bytes"`
	Tags        []string `json:"tags"`
	Note        string   `json:"note"`
	Made        *Made    `json:"made,omitempty"`
	Sound       *Sound   `json:"sound,omitempty"`
	CreatedAt   int64    `json:"created_at"`
	UpdatedAt   int64    `json:"updated_at"`
	Revision    int64    `json:"revision"`
}

// Made is how a picture was generated. A Seed of 0 was left to the provider.
type Made struct {
	Prompt   string  `json:"prompt"`
	Negative string  `json:"negative,omitempty"`
	Width    int     `json:"width,omitempty"`
	Height   int     `json:"height,omitempty"`
	Seed     int64   `json:"seed,omitempty"`
	Steps    int     `json:"steps,omitempty"`
	Cfg      float64 `json:"cfg,omitempty"`
	Provider string  `json:"provider,omitempty"`
	Model    string  `json:"model,omitempty"`
	// ChatID is the chat a track was made in, ReplyRowID the reply that asked for
	// it; empty is the user.
	ChatID     string `json:"chat_id,omitempty"`
	ReplyRowID string `json:"reply_row_id,omitempty"`
}

func encodeMade(made *Made) (string, error) {
	if made == nil {
		return "", nil
	}
	raw, err := json.Marshal(made)
	return string(raw), err
}

// Hooks wires entity-existence verification for public gallery operations.
// It must return apperr.NotFound when the entity is absent.
type Hooks struct {
	EntityExists func(ctx context.Context, kind, id string) error
}

// Manager is the sole writer of entity_media and the catalog asset port for
// entity gallery archives. Public CRUD verifies entity existence through the
// hook; transaction-aware methods only use the caller's tx.
type Manager struct {
	db    *storage.DB
	store *Store
	clock func() time.Time
	hooks Hooks

	// Post-commit media cleanup retry queue. Cleanup failures are never
	// swallowed: failed items stay pending, are retried by RetryCleanup and on
	// later manager operations, and the last error is reported by CleanupStatus.
	cleanupMu          sync.Mutex
	pendingCleanup     []cleanupItem
	pendingCleanupKeys map[string]bool
	lastCleanupErr     error
}

type cleanupKind int

const (
	cleanupFile cleanupKind = iota + 1
	cleanupGalleryOwner
)

type cleanupItem struct {
	kind      cleanupKind
	rel       string
	ownerKind string
	ownerID   string
}

func (it cleanupItem) key() string {
	if it.kind == cleanupGalleryOwner {
		return "owner:" + it.ownerKind + "/" + it.ownerID
	}
	return "file:" + it.rel
}

// queueCleanup items and attempt them immediately; failures stay queued for
// retry and are reported through CleanupStatus/RetryCleanup.
func (m *Manager) queueCleanup(ctx context.Context, items ...cleanupItem) {
	if m == nil || len(items) == 0 {
		return
	}
	m.cleanupMu.Lock()
	if m.pendingCleanupKeys == nil {
		m.pendingCleanupKeys = map[string]bool{}
	}
	for _, it := range items {
		key := it.key()
		if m.pendingCleanupKeys[key] {
			continue
		}
		m.pendingCleanupKeys[key] = true
		m.pendingCleanup = append(m.pendingCleanup, it)
	}
	m.cleanupMu.Unlock()
	_ = m.flushCleanup(context.WithoutCancel(ctx))
}

func (m *Manager) flushCleanup(ctx context.Context) error {
	if m == nil {
		return nil
	}
	m.cleanupMu.Lock()
	if len(m.pendingCleanup) == 0 {
		m.lastCleanupErr = nil
		m.cleanupMu.Unlock()
		return nil
	}
	items := m.pendingCleanup
	m.pendingCleanup = nil
	m.cleanupMu.Unlock()

	var (
		failed  []cleanupItem
		errs    []error
		store   = m.store
		runItem = func(it cleanupItem) error {
			if store == nil {
				return apperr.Internal(errors.New("media: store is not configured"))
			}
			switch it.kind {
			case cleanupGalleryOwner:
				return store.DeleteGalleryOwner(ctx, it.ownerKind, it.ownerID)
			case cleanupFile:
				return store.Delete(ctx, it.rel)
			default:
				return nil
			}
		}
	)
	for _, it := range items {
		if err := runItem(it); err != nil {
			failed = append(failed, it)
			errs = append(errs, err)
		}
	}
	joined := errors.Join(errs...)
	m.cleanupMu.Lock()
	merged := append([]cleanupItem{}, failed...)
	keys := map[string]bool{}
	for _, it := range failed {
		keys[it.key()] = true
	}
	for _, it := range m.pendingCleanup {
		if keys[it.key()] {
			continue
		}
		keys[it.key()] = true
		merged = append(merged, it)
	}
	m.pendingCleanup = merged
	m.pendingCleanupKeys = keys
	m.lastCleanupErr = joined
	m.cleanupMu.Unlock()
	return joined
}

// RetryCleanup retries every pending post-commit cleanup item and returns the
// remaining error (nil when everything succeeded).
func (m *Manager) RetryCleanup(ctx context.Context) error {
	if ctx == nil {
		ctx = context.Background()
	}
	return m.flushCleanup(ctx)
}

// CleanupStatus reports the pending cleanup count and the last cleanup error.
func (m *Manager) CleanupStatus() (pending int, lastErr error) {
	if m == nil {
		return 0, nil
	}
	m.cleanupMu.Lock()
	defer m.cleanupMu.Unlock()
	return len(m.pendingCleanup), m.lastCleanupErr
}

func (m *Manager) retryPendingBestEffort(ctx context.Context) {
	if m == nil {
		return
	}
	m.cleanupMu.Lock()
	hasPending := len(m.pendingCleanup) > 0
	m.cleanupMu.Unlock()
	if hasPending {
		_ = m.flushCleanup(ctx)
	}
}

// NewManager creates an entity gallery manager over db with bytes in store.
func NewManager(db *storage.DB, store *Store, clock func() time.Time, hooks Hooks) *Manager {
	if clock == nil {
		clock = time.Now
	}
	return &Manager{db: db, store: store, clock: clock, hooks: hooks}
}

func (m *Manager) now() time.Time { return m.clock() }

func validateEntityKind(kind string) error {
	if kind != "character" && kind != "universe" && kind != KindProfile && kind != KindChat {
		return apperr.Validation("invalid entity kind", "kind must be character|universe|profile")
	}
	return nil
}

func (m *Manager) requireStore() (*Store, error) {
	if m == nil || m.store == nil {
		return nil, apperr.Internal(errors.New("media: store is not configured"))
	}
	return m.store, nil
}

func (m *Manager) requireEntity(ctx context.Context, kind, id string) error {
	if err := validateEntityKind(kind); err != nil {
		return err
	}
	if err := validateSegment("entity id", id); err != nil {
		return err
	}
	if m.hooks.EntityExists != nil {
		if err := m.hooks.EntityExists(ctx, kind, id); err != nil {
			return err
		}
	}
	return nil
}

// registerTxCompensation attaches post-commit/post-rollback file compensation
// to the caller's transaction. Owners that replace or delete asset rows must
// mutate bytes only through these hooks (or restore inside the tx callback on
// error) so rollback and commit failure never leave rows and files out of
// sync.
func registerTxCompensation(tx storage.Tx, onCommit, onRollback func()) error {
	hooks, ok := tx.(storage.CommitHooks)
	if !ok {
		return apperr.Internal(errors.New("media: transaction does not support commit hooks"))
	}
	if onRollback != nil {
		hooks.AfterRollback(onRollback)
	}
	if onCommit != nil {
		hooks.AfterCommit(onCommit)
	}
	return nil
}

func truncateRunes(s string, max int) string {
	if max <= 0 {
		return ""
	}
	runes := []rune(s)
	if len(runes) <= max {
		return s
	}
	return string(runes[:max])
}

// NormalizeTags trims the tags and drops empty, repeated and surplus ones.
func NormalizeTags(tags []string) []string {
	out := make([]string, 0, len(tags))
	seen := make(map[string]bool, len(tags))
	for _, raw := range tags {
		tag := strings.TrimSpace(raw)
		if tag == "" {
			continue
		}
		tag = strings.TrimSpace(truncateRunes(tag, MaxGalleryTagRunes))
		if tag == "" || seen[tag] {
			continue
		}
		seen[tag] = true
		out = append(out, tag)
		if len(out) == MaxGalleryTags {
			break
		}
	}
	return out
}

func normalizeGalleryNote(note string) string {
	note = strings.TrimSpace(note)
	note = truncateRunes(note, MaxGalleryNoteRunes)
	return strings.TrimSpace(note)
}

// prepareGalleryImage validates gallery file size and closed MIME type.
func prepareGalleryImage(data []byte) (string, string, error) {
	if len(data) == 0 {
		return "", "", apperr.Validation("image file is required", "file is empty")
	}
	if len(data) > MaxGalleryFileBytes {
		return "", "", apperr.Validation("image file is too large",
			fmt.Sprintf("%d bytes exceeds %d", len(data), MaxGalleryFileBytes))
	}
	mime, ok := DetectImageMIME(data)
	if !ok {
		return "", "", apperr.Validation("unsupported image type", "file must be png, jpeg, webp, or gif")
	}
	ext, ok := MIMEExt(mime)
	if !ok {
		return "", "", apperr.Validation("unsupported image type", mime)
	}
	return mime, ext, nil
}

const assetColumns = `SELECT id, short_id, entity_kind, entity_id, storage_path, mime, size_bytes, tags_json, note, made_json, sound_json, created_at, updated_at, revision`

func scanAsset(row storage.Row) (Asset, error) {
	var (
		asset                         Asset
		tagsJSON, madeJSON, soundJSON string
	)
	if err := row.Scan(&asset.ID, &asset.ShortID, &asset.EntityKind, &asset.EntityID, &asset.StoragePath,
		&asset.MIME, &asset.SizeBytes, &tagsJSON, &asset.Note, &madeJSON, &soundJSON,
		&asset.CreatedAt, &asset.UpdatedAt, &asset.Revision); err != nil {
		return Asset{}, err
	}
	if strings.TrimSpace(tagsJSON) != "" {
		if err := json.Unmarshal([]byte(tagsJSON), &asset.Tags); err != nil {
			return Asset{}, apperr.Internal(fmt.Errorf("media tags: %w", err))
		}
	}
	if asset.Tags == nil {
		asset.Tags = []string{}
	}
	if madeJSON != "" {
		if err := json.Unmarshal([]byte(madeJSON), &asset.Made); err != nil {
			return Asset{}, apperr.Internal(fmt.Errorf("media details: %w", err))
		}
	}
	if soundJSON != "" {
		if err := json.Unmarshal([]byte(soundJSON), &asset.Sound); err != nil {
			return Asset{}, apperr.Internal(fmt.Errorf("track measurements: %w", err))
		}
	}
	return asset, nil
}

func getAssetTx(ctx context.Context, tx storage.Tx, kind, entityID, assetID string) (Asset, error) {
	row := tx.QueryRow(ctx, assetColumns+` FROM entity_media WHERE id = ? AND entity_kind = ? AND entity_id = ?`,
		assetID, kind, entityID)
	asset, err := scanAsset(row)
	if errors.Is(err, storage.ErrNoRows) {
		return Asset{}, apperr.NotFound("media asset not found")
	}
	if err != nil {
		return Asset{}, err
	}
	return asset, nil
}

// List returns an entity's gallery pictures in gallery order.
func (m *Manager) List(ctx context.Context, kind, id string) ([]Asset, error) {
	return m.list(ctx, kind, id, pictures)
}

func (m *Manager) list(ctx context.Context, kind, id, which string) ([]Asset, error) {
	m.retryPendingBestEffort(ctx)
	if err := m.requireEntity(ctx, kind, id); err != nil {
		return nil, err
	}
	var out []Asset
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		var err error
		out, err = listAssetsTx(ctx, tx, kind, id, which)
		return err
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// Get returns one entity gallery asset.
func (m *Manager) Get(ctx context.Context, kind, id, assetID string) (Asset, error) {
	if err := m.requireEntity(ctx, kind, id); err != nil {
		return Asset{}, err
	}
	if err := validateSegment("asset id", assetID); err != nil {
		return Asset{}, err
	}
	var out Asset
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		var err error
		out, err = getAssetTx(ctx, tx, kind, id, assetID)
		return err
	})
	if err != nil {
		return Asset{}, err
	}
	return out, nil
}

// Add validates and stores one image at the end of the gallery.
func (m *Manager) Add(ctx context.Context, kind, id string, data []byte, tags []string, note string) (Asset, error) {
	assets, err := m.AddMany(ctx, kind, id, [][]byte{data}, tags, note)
	if err != nil {
		return Asset{}, err
	}
	return assets[0], nil
}

// AddGenerated is Add for a generated picture and keeps how it was made. With
// first it goes in front of the others, which makes it the avatar. The caller
// asked the store for Room before the picture was made.
func (m *Manager) AddGenerated(ctx context.Context, kind, id string, data []byte, tags []string, note string, made Made, first bool) (Asset, error) {
	assets, err := m.add(ctx, kind, id, []newAsset{{data: data, tags: tags, note: note, made: &made, admitted: true}}, first)
	if err != nil {
		return Asset{}, err
	}
	return assets[0], nil
}

// Usage is what all media of the profile take, chats included.
func (m *Manager) Usage(ctx context.Context) (Usage, error) {
	store, err := m.requireStore()
	if err != nil {
		return nil, err
	}
	return store.Usage(ctx)
}

// Update replaces asset tags/note metadata with CAS on expectedRevision. An
// empty shortID keeps the one the picture has.
func (m *Manager) Update(ctx context.Context, kind, id, assetID string, expectedRevision int64, shortID string, tags []string, note string) (Asset, error) {
	m.retryPendingBestEffort(ctx)
	if err := m.requireEntity(ctx, kind, id); err != nil {
		return Asset{}, err
	}
	if err := validateSegment("asset id", assetID); err != nil {
		return Asset{}, err
	}
	shortID, err := ParseShortID(shortID)
	if err != nil {
		return Asset{}, err
	}
	normalizedTags := NormalizeTags(tags)
	normalizedNote := normalizeGalleryNote(note)
	tagsJSON, err := json.Marshal(normalizedTags)
	if err != nil {
		return Asset{}, apperr.Internal(err)
	}
	var out Asset
	err = m.db.Write(ctx, func(tx storage.Tx) error {
		current, err := getAssetTx(ctx, tx, kind, id, assetID)
		if err != nil {
			return err
		}
		if current.Revision != expectedRevision {
			return apperr.Conflict("media asset revision conflict", current)
		}
		now := m.now().UnixMilli()
		updated := current
		if shortID != "" && shortID != current.ShortID {
			taken, err := shortIDsTx(ctx, tx, kind, id)
			if err != nil {
				return err
			}
			if taken[shortID] {
				return TakenShortID(shortID)
			}
			updated.ShortID = shortID
		}
		updated.Tags = normalizedTags
		updated.Note = normalizedNote
		updated.UpdatedAt = now
		updated.Revision = current.Revision + 1
		matched, err := storage.ExecCAS(ctx, tx, `UPDATE entity_media
			SET short_id = ?, tags_json = ?, note = ?, updated_at = ?, revision = ?
			WHERE id = ? AND entity_kind = ? AND entity_id = ? AND revision = ?`,
			updated.ShortID, string(tagsJSON), updated.Note, updated.UpdatedAt, updated.Revision,
			updated.ID, kind, id, expectedRevision)
		if err != nil {
			return err
		}
		if !matched {
			fresh, gerr := getAssetTx(ctx, tx, kind, id, assetID)
			if gerr != nil {
				return gerr
			}
			return apperr.Conflict("media asset revision conflict", fresh)
		}
		out = updated
		return nil
	})
	if err != nil {
		return Asset{}, err
	}
	return out, nil
}

// Delete removes the entity_media row with CAS on expectedRevision and removes
// the stored bytes inside the same transaction. A byte deletion failure rolls
// the row deletion back (row and bytes stay consistent); if the transaction
// rolls back after byte deletion (commit failure), the original bytes are
// restored by the rollback compensation hook.
func (m *Manager) Delete(ctx context.Context, kind, id, assetID string, expectedRevision int64) error {
	m.retryPendingBestEffort(ctx)
	store, err := m.requireStore()
	if err != nil {
		return err
	}
	if err := m.requireEntity(ctx, kind, id); err != nil {
		return err
	}
	if err := validateSegment("asset id", assetID); err != nil {
		return err
	}
	err = m.db.Write(ctx, func(tx storage.Tx) error {
		current, err := getAssetTx(ctx, tx, kind, id, assetID)
		if err != nil {
			return err
		}
		if current.Revision != expectedRevision {
			return apperr.Conflict("media asset revision conflict", current)
		}
		backup, rerr := store.Read(ctx, current.StoragePath)
		hadBackup := rerr == nil
		if rerr != nil && !apperr.Is(rerr, apperr.CodeNotFound) {
			return rerr
		}
		matched, err := storage.ExecCAS(ctx, tx,
			`DELETE FROM entity_media WHERE id = ? AND entity_kind = ? AND entity_id = ? AND revision = ?`,
			assetID, kind, id, expectedRevision)
		if err != nil {
			return err
		}
		if !matched {
			fresh, gerr := getAssetTx(ctx, tx, kind, id, assetID)
			if gerr != nil {
				return gerr
			}
			return apperr.Conflict("media asset revision conflict", fresh)
		}
		storagePath := current.StoragePath
		if hadBackup {
			backupBytes := backup
			if herr := registerTxCompensation(tx, nil, func() {
				_ = store.WriteAdmitted(context.WithoutCancel(ctx), storagePath, backupBytes)
			}); herr != nil {
				return herr
			}
		}
		if derr := store.Delete(ctx, storagePath); derr != nil {
			return derr
		}
		return nil
	})
	if err != nil {
		return err
	}
	return nil
}

// OpenAsset returns an open file and the asset row for HTTP streaming. The
// caller closes the returned file.
func (m *Manager) OpenAsset(ctx context.Context, kind, id, assetID string) (*os.File, Asset, error) {
	m.retryPendingBestEffort(ctx)
	store, err := m.requireStore()
	if err != nil {
		return nil, Asset{}, err
	}
	if err := m.requireEntity(ctx, kind, id); err != nil {
		return nil, Asset{}, err
	}
	if err := validateSegment("asset id", assetID); err != nil {
		return nil, Asset{}, err
	}
	var asset Asset
	err = m.db.Read(ctx, func(tx storage.Tx) error {
		var err error
		asset, err = getAssetTx(ctx, tx, kind, id, assetID)
		return err
	})
	if err != nil {
		return nil, Asset{}, err
	}
	f, _, err := store.Open(ctx, asset.StoragePath)
	if err != nil {
		return nil, Asset{}, err
	}
	return f, asset, nil
}

// --- catalog asset port and tx-aware owner operations ---

type exportManifest struct {
	Version int                   `json:"version"`
	Assets  []exportManifestAsset `json:"assets"`
}

type exportManifestAsset struct {
	File    string   `json:"file"`
	ShortID string   `json:"short_id,omitempty"`
	Tags    []string `json:"tags"`
	Note    string   `json:"note,omitempty"`
	// ID is the one inside the app. It keeps chats that show the picture right
	// when the same card comes back, and may be missing.
	ID   string `json:"id,omitempty"`
	Made *Made  `json:"made,omitempty"`
	// Sound is what was measured of a track.
	Sound *Sound `json:"sound,omitempty"`
}

// ExportAssets returns deterministic archive files for one entity's gallery:
// media/<short id><ext> bytes plus media/manifest.json with their order, tags
// and notes. Entities without assets export no files. Tracks go along only
// withMusic: a user's own are often not theirs to share.
func (m *Manager) ExportAssets(ctx context.Context, kind, id string, withMusic bool) ([]bundle.File, error) {
	store, err := m.requireStore()
	if err != nil {
		return nil, err
	}
	if err := validateEntityKind(kind); err != nil {
		return nil, err
	}
	if err := validateSegment("entity id", id); err != nil {
		return nil, err
	}
	var assets []Asset
	err = m.db.Read(ctx, func(tx storage.Tx) error {
		which := pictures
		if withMusic {
			which = anything
		}
		var err error
		assets, err = listAssetsTx(ctx, tx, kind, id, which)
		return err
	})
	if err != nil {
		return nil, err
	}
	if len(assets) == 0 {
		return []bundle.File{}, nil
	}
	files := make([]bundle.File, 0, len(assets)+1)
	manifest := exportManifest{Version: mediaManifestVersion, Assets: make([]exportManifestAsset, 0, len(assets))}
	for _, asset := range assets {
		ext, ok := assetExt(asset.MIME)
		if !ok {
			return nil, apperr.Internal(fmt.Errorf("media asset %s has unsupported mime %q", asset.ID, asset.MIME))
		}
		data, err := store.Read(ctx, asset.StoragePath)
		if err != nil {
			return nil, err
		}
		filePath := mediaArchivePrefix + asset.ShortID + "." + ext
		tags := asset.Tags
		if tags == nil {
			tags = []string{}
		}
		manifest.Assets = append(manifest.Assets, exportManifestAsset{
			ID: asset.ID, ShortID: asset.ShortID, File: strings.TrimPrefix(filePath, mediaArchivePrefix), Tags: tags, Note: asset.Note, Made: asset.Made, Sound: asset.Sound,
		})
		files = append(files, bundle.File{Path: filePath, Data: data})
	}
	manifestJSON, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return nil, apperr.Internal(err)
	}
	files = append(files, bundle.File{Path: mediaManifestPath, Data: manifestJSON})
	return files, nil
}

type plannedImportAsset struct {
	id      string
	shortID string
	mime    string
	ext     string
	data    []byte
	tags    []string
	note    string
	made    *Made
	sound   *Sound
}

// entityAssetPathsTx lists the stored paths of one entity's pictures, tracks or
// anything inside the caller's transaction.
func entityAssetPathsTx(ctx context.Context, tx storage.Tx, kind, id, which string) ([]string, error) {
	rows, err := tx.Query(ctx, `SELECT storage_path FROM entity_media
		WHERE entity_kind = ? AND entity_id = ?`+which+` ORDER BY id ASC`, kind, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var path string
		if err := rows.Scan(&path); err != nil {
			return nil, err
		}
		out = append(out, path)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// HasAssetsTx reports whether an entity holds something that an import of files
// would replace.
func (m *Manager) HasAssetsTx(ctx context.Context, tx storage.Tx, kind, id string, files []bundle.File) (bool, error) {
	replaced := pictures
	if slices.ContainsFunc(files, func(f bundle.File) bool { _, _, sound := DetectAudioMIME(f.Data); return sound }) {
		replaced = anything
	}
	paths, err := entityAssetPathsTx(ctx, tx, kind, id, replaced)
	return len(paths) > 0, err
}

type writtenImportFile struct {
	rel       string
	backup    []byte
	hadBackup bool
}

// ImportAssetsTx replaces one entity's gallery inside the caller's tx. It
// uses only tx for SQL (never db.Read/Write), writes bytes via the store,
// inserts rows via tx, and registers compensation hooks: on rollback/commit
// failure newly written files are removed and overwritten files restored; on
// commit old asset files whose paths were replaced are removed. Any in-callback
// error compensates immediately (restoring overwritten backups). Files without
// a track leave the entity's tracks alone: the usual archive has none.
func (m *Manager) ImportAssetsTx(ctx context.Context, tx storage.Tx, kind, id string, files []bundle.File) error {
	store, err := m.requireStore()
	if err != nil {
		return err
	}
	if err := validateEntityKind(kind); err != nil {
		return err
	}
	if err := validateSegment("entity id", id); err != nil {
		return err
	}
	if tx == nil {
		return apperr.Internal(errors.New("media: transaction is required"))
	}
	planned, err := planImportAssets(files)
	if err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	replaced := pictures
	if slices.ContainsFunc(planned, func(a plannedImportAsset) bool { return a.track() }) {
		replaced = anything
	}
	oldPaths, err := entityAssetPathsTx(ctx, tx, kind, id, replaced)
	if err != nil {
		return err
	}
	// The files of the gallery it replaces go only after the commit.
	var size, freed int64
	for _, asset := range planned {
		size += int64(len(asset.data))
	}
	if err := tx.QueryRow(ctx, `SELECT COALESCE(SUM(size_bytes), 0) FROM entity_media WHERE entity_kind = ? AND entity_id = ?`+replaced,
		kind, id).Scan(&freed); err != nil {
		return err
	}
	if size > freed {
		if err := store.Fits(ctx, size, freed); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(ctx, `DELETE FROM entity_media WHERE entity_kind = ? AND entity_id = ?`+replaced, kind, id); err != nil {
		return err
	}
	now := m.now().UnixMilli()
	// Asset ids are unique per install: an id still held by another entity (an
	// archive copy imported next to its source) is replaced with a fresh one.
	for i := range planned {
		var held int
		err := tx.QueryRow(ctx, `SELECT 1 FROM entity_media WHERE id = ?`, planned[i].id).Scan(&held)
		if err == nil {
			planned[i].id = library.NewID()
		} else if !errors.Is(err, storage.ErrNoRows) {
			return err
		}
	}
	// Given ids are kept, and the others are numbered around them.
	taken, err := shortIDsTx(ctx, tx, kind, id)
	if err != nil {
		return err
	}
	for i := range planned {
		if taken[planned[i].shortID] {
			planned[i].shortID = ""
		}
		taken[planned[i].shortID] = true
	}
	for i := range planned {
		if planned[i].shortID == "" {
			planned[i].shortID = NewShortID(taken, planned[i].tags, planned[i].track())
		}
	}
	written := make([]writtenImportFile, 0, len(planned))
	newPaths := make(map[string]bool, len(planned))
	cleanupCtx := context.WithoutCancel(ctx)
	restoreWritten := func(files []writtenImportFile) {
		for i := len(files) - 1; i >= 0; i-- {
			w := files[i]
			if w.hadBackup {
				_ = store.WriteAdmitted(cleanupCtx, w.rel, w.backup)
			} else {
				_ = store.Delete(cleanupCtx, w.rel)
			}
		}
	}
	rollbackLocal := func() { restoreWritten(written) }
	for _, asset := range planned {
		if err := ctx.Err(); err != nil {
			rollbackLocal()
			return err
		}
		rel, err := GalleryAssetRelPath(kind, id, asset.id, asset.ext)
		if err != nil {
			rollbackLocal()
			return err
		}
		w := writtenImportFile{rel: rel}
		if backup, rerr := store.Read(cleanupCtx, rel); rerr == nil {
			w.backup = backup
			w.hadBackup = true
		} else if !apperr.Is(rerr, apperr.CodeNotFound) {
			rollbackLocal()
			return rerr
		}
		if err := store.WriteAdmitted(ctx, rel, asset.data); err != nil {
			rollbackLocal()
			return err
		}
		written = append(written, w)
		newPaths[rel] = true
	}
	for i, asset := range planned {
		rel, err := GalleryAssetRelPath(kind, id, asset.id, asset.ext)
		if err != nil {
			rollbackLocal()
			return err
		}
		tagsJSON, err := json.Marshal(asset.tags)
		if err != nil {
			rollbackLocal()
			return apperr.Internal(err)
		}
		madeJSON, err := encodeMade(asset.made)
		if err != nil {
			rollbackLocal()
			return err
		}
		soundJSON, err := encodeSound(asset.sound)
		if err != nil {
			rollbackLocal()
			return err
		}
		_, err = tx.Exec(ctx, `INSERT INTO entity_media
			(id, short_id, entity_kind, entity_id, storage_path, mime, size_bytes, tags_json, note, made_json, sound_json, position, created_at, updated_at, revision)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			asset.id, asset.shortID, kind, id, rel, asset.mime, int64(len(asset.data)),
			string(tagsJSON), asset.note, madeJSON, soundJSON, i+1, now, now, 1)
		if err != nil {
			rollbackLocal()
			if errors.Is(err, storage.ErrConstraint) {
				return apperr.Conflict("media asset already exists", nil)
			}
			return err
		}
	}
	oldToDelete := make([]string, 0, len(oldPaths))
	seenOld := make(map[string]bool, len(oldPaths))
	for _, path := range oldPaths {
		if newPaths[path] || seenOld[path] {
			continue
		}
		seenOld[path] = true
		oldToDelete = append(oldToDelete, path)
	}
	writtenSnapshot := append([]writtenImportFile(nil), written...)
	onCommit := func() {
		items := make([]cleanupItem, 0, len(oldToDelete))
		for _, rel := range oldToDelete {
			items = append(items, cleanupItem{kind: cleanupFile, rel: rel})
		}
		m.queueCleanup(cleanupCtx, items...)
	}
	onRollback := func() { restoreWritten(writtenSnapshot) }
	if err := registerTxCompensation(tx, onCommit, onRollback); err != nil {
		rollbackLocal()
		return err
	}
	return nil
}

// FirstPicture is the picture that leads the gallery the files of a card make.
func (m *Manager) FirstPicture(files []bundle.File) (data []byte, mime string, err error) {
	planned, err := planImportAssets(files)
	if err != nil {
		return nil, "", err
	}
	for _, asset := range planned {
		if !asset.track() {
			return asset.data, asset.mime, nil
		}
	}
	return nil, "", apperr.NotFound("template picture not found")
}

func planImportAssets(files []bundle.File) ([]plannedImportAsset, error) {
	type imageFile struct {
		path string
		mime string
		ext  string
		data []byte
	}
	images := map[string]imageFile{}
	imageOrder := []string{}
	seenPaths := map[string]bool{}
	var manifestData []byte
	hasManifest := false
	for _, file := range files {
		if err := bundle.ValidatePath(file.Path); err != nil {
			return nil, err
		}
		if !strings.HasPrefix(file.Path, mediaArchivePrefix) {
			return nil, apperr.Validation("pictures go into the folder media", file.Path)
		}
		rest := strings.TrimPrefix(file.Path, mediaArchivePrefix)
		if rest == "" || strings.Contains(rest, "/") {
			return nil, apperr.Validation("invalid media asset path", file.Path)
		}
		if seenPaths[file.Path] {
			return nil, apperr.Validation("duplicate media asset path", file.Path)
		}
		seenPaths[file.Path] = true
		if rest == mediaManifestName {
			hasManifest = true
			manifestData = file.Data
			continue
		}
		prepare := prepareGalleryImage
		if _, _, sound := DetectAudioMIME(file.Data); sound {
			prepare = prepareTrack
		}
		mime, ext, err := prepare(file.Data)
		if err != nil {
			return nil, apperr.Validation("a file in the archive cannot be used", rest+": "+library.ErrorText(err))
		}
		images[file.Path] = imageFile{path: file.Path, mime: mime, ext: ext, data: file.Data}
		imageOrder = append(imageOrder, file.Path)
	}

	planned := make([]plannedImportAsset, 0, len(imageOrder))
	usedFiles := map[string]bool{}
	usedIDs := map[string]bool{}
	if hasManifest {
		var manifest exportManifest
		plain, err := bundle.PlainJSON(manifestData)
		if err == nil {
			err = library.DecodeStrictJSON(plain, &manifest)
		}
		if err != nil {
			return nil, apperr.Validation("invalid media manifest", library.ErrorText(err))
		}
		if manifest.Version != mediaManifestVersion {
			return nil, apperr.Validation("unsupported media manifest version", fmt.Sprintf("version must be %d", mediaManifestVersion))
		}
		for _, entry := range manifest.Assets {
			if entry.ID == "" {
				entry.ID = library.NewID()
			}
			if err := validateSegment("asset id", entry.ID); err != nil {
				return nil, err
			}
			if usedIDs[entry.ID] {
				return nil, apperr.Validation("duplicate media asset id", entry.ID)
			}
			filePath, err := manifestFilePath(entry.File)
			if err != nil {
				return nil, err
			}
			img, ok := images[filePath]
			if !ok {
				return nil, apperr.Validation("media manifest references a missing file", entry.File)
			}
			if usedFiles[filePath] {
				return nil, apperr.Validation("duplicate media manifest file", entry.File)
			}
			usedIDs[entry.ID] = true
			usedFiles[filePath] = true
			planned = append(planned, plannedImportAsset{
				id: entry.ID, shortID: CleanShortID(entry.ShortID), mime: img.mime, ext: img.ext, data: img.data,
				tags: NormalizeTags(entry.Tags), note: normalizeGalleryNote(entry.Note), made: entry.Made, sound: entry.Sound.checked(),
			})
		}
	}
	for _, filePath := range imageOrder {
		if usedFiles[filePath] {
			continue
		}
		img := images[filePath]
		name := strings.TrimPrefix(filePath, mediaArchivePrefix)
		asset := plannedImportAsset{id: library.NewID(), mime: img.mime, ext: img.ext, data: img.data}
		if asset.track() {
			asset.note, asset.tags = readTrackName(name)
		} else {
			asset.shortID, asset.tags = readFileName(name)
		}
		planned = append(planned, asset)
	}
	return planned, nil
}

var (
	fileCount   = regexp.MustCompile(`[-_ ]*(?:\(\d+\)|\d+)$`)
	fileFeeling = regexp.MustCompile(`(?i)^expression[-_ ]+`)
)

// readFileName takes the tags of a picture from the name of its file, so a card
// can be packed by hand: "angry.png" and "angry-2.png" are tagged angry,
// "harbor, night.png" has two tags, and "expression joy.png" is the feeling
// joy, since a file name cannot hold the ":" of its tag. A numbered name is
// also the picture's id.
func readFileName(name string) (shortID string, tags []string) {
	name = strings.TrimSpace(strings.TrimSuffix(name, path.Ext(name)))
	base := fileCount.ReplaceAllString(name, "")
	if base == "" { // nothing but a number
		return CleanShortID(name), []string{}
	}
	if base != name && !strings.Contains(name, ",") {
		shortID = CleanShortID(fileFeeling.ReplaceAllString(name, ""))
	}
	parts := strings.Split(base, ",")
	for i, tag := range parts {
		parts[i] = fileFeeling.ReplaceAllString(strings.TrimSpace(tag), "expression:")
	}
	return shortID, NormalizeTags(parts)
}

func manifestFilePath(raw string) (string, error) {
	p := strings.TrimSpace(raw)
	if p == "" {
		return "", apperr.Validation("media manifest entry is missing a file", "")
	}
	if !strings.HasPrefix(p, mediaArchivePrefix) && !strings.Contains(p, "/") {
		p = mediaArchivePrefix + p
	}
	if err := bundle.ValidatePath(p); err != nil {
		return "", err
	}
	if !strings.HasPrefix(p, mediaArchivePrefix) {
		return "", apperr.Validation("invalid media asset path", raw)
	}
	rest := strings.TrimPrefix(p, mediaArchivePrefix)
	if rest == "" || strings.Contains(rest, "/") || rest == mediaManifestName {
		return "", apperr.Validation("invalid media asset path", raw)
	}
	return p, nil
}

// AssetCleanerTx deletes an entity's entity_media rows via tx and registers
// post-commit removal of its gallery owner directory. The directory is never
// removed before commit, so a caller rollback leaves rows and files intact.
// Any safe kind segment is accepted so the same hook can clean non-gallery
// entity kinds without error.
func (m *Manager) AssetCleanerTx(ctx context.Context, tx storage.Tx, kind, id string) error {
	if _, err := m.requireStore(); err != nil {
		return err
	}
	if err := validateSegment("entity kind", kind); err != nil {
		return err
	}
	if err := validateSegment("entity id", id); err != nil {
		return err
	}
	if tx == nil {
		return apperr.Internal(errors.New("media: transaction is required"))
	}
	if _, err := tx.Exec(ctx, `DELETE FROM entity_media WHERE entity_kind = ? AND entity_id = ?`, kind, id); err != nil {
		return err
	}
	cleanupCtx := context.WithoutCancel(ctx)
	return registerTxCompensation(tx, func() {
		m.queueCleanup(cleanupCtx, cleanupItem{kind: cleanupGalleryOwner, ownerKind: kind, ownerID: id})
	}, nil)
}

// ResetTx deletes the galleries of the libraries and the user's own music via tx
// (profile reset hook "media"); chats stay, and so do the tracks made in them. It
// registers post-commit removal of the affected gallery owner directories.
func (m *Manager) ResetTx(ctx context.Context, tx storage.Tx) error {
	if tx == nil {
		return apperr.Internal(errors.New("media: transaction is required"))
	}
	type owner struct {
		kind string
		id   string
	}
	rows, err := tx.Query(ctx, `SELECT DISTINCT entity_kind, entity_id FROM entity_media WHERE entity_kind <> ? ORDER BY entity_kind, entity_id`, KindChat)
	if err != nil {
		return err
	}
	owners := []owner{}
	for rows.Next() {
		var o owner
		if err := rows.Scan(&o.kind, &o.id); err != nil {
			_ = rows.Close()
			return err
		}
		owners = append(owners, o)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM entity_media WHERE entity_kind <> ?`, KindChat); err != nil {
		return err
	}
	if len(owners) == 0 || m.store == nil {
		return nil
	}
	cleanupCtx := context.WithoutCancel(ctx)
	return registerTxCompensation(tx, func() {
		items := make([]cleanupItem, 0, len(owners))
		for _, o := range owners {
			items = append(items, cleanupItem{kind: cleanupGalleryOwner, ownerKind: o.kind, ownerID: o.id})
		}
		m.queueCleanup(cleanupCtx, items...)
	}, nil)
}
