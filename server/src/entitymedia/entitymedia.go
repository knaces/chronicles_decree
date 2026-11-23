// Package entitymedia owns the profile media index for entity galleries
// (universe covers and character avatars). Files live under
// <data>/media/<kind>/<owner>/<batch>/; the profile DB owns the row
// (name/path/tags/note/order).
package entitymedia

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/imageasset"
	"chronicles-decree/server/src/media"
	"chronicles-decree/server/src/storage"
)

// Kinds share one table.
const (
	KindUniverse  = "universe"
	KindCharacter = "character"
)

// batchSize bounds files per folder.
const batchSize = 1000

// File is one exported asset (path relative to the bundle folder).
type File struct {
	Path string
	Data []byte
}

// Manager indexes entity galleries for one profile.
type Manager struct {
	store *storage.Manager
	files *media.Store
}

// New wraps the profile store; files live under <data>/media.
func New(store *storage.Manager) *Manager {
	root := ""
	if store != nil {
		root = filepath.Join(store.DataDir(), "media")
	}
	return &Manager{store: store, files: media.New(root)}
}

// List returns one owner's assets in display order.
func (m *Manager) List(ctx context.Context, kind string, ownerID int64) ([]imageasset.Asset, error) {
	rows, err := m.store.ListMedia(ctx, kind, ownerID)
	if err != nil {
		return nil, err
	}
	out := make([]imageasset.Asset, 0, len(rows))
	for _, row := range rows {
		out = append(out, imageasset.Asset{File: row.Name, Tags: row.Tags, Note: row.Note})
	}
	return out, nil
}

// Add stores one upload and appends it to the gallery.
func (m *Manager) Add(ctx context.Context, kind string, ownerID int64, data []byte, ext, note string, tags []string) ([]imageasset.Asset, error) {
	asset, err := imageasset.Normalize([]imageasset.Asset{{File: "pending", Tags: tags, Note: note}})
	if err != nil {
		return nil, fmt.Errorf("%w: %v", apperr.ErrValidation, err)
	}
	if len(data) == 0 {
		return nil, fmt.Errorf("%w: image: empty upload", apperr.ErrValidation)
	}
	count, err := m.store.CountMedia(ctx, kind, ownerID)
	if err != nil {
		return nil, err
	}
	batch := count / batchSize
	stored := imageasset.NewFileName(ext)
	extWithDot := filepath.Ext(stored)
	base := strings.TrimSuffix(stored, extWithDot)
	rel, err := m.files.WriteBatch(kind, ownerID, batch, base, extWithDot, data)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", apperr.ErrValidation, err)
	}
	sum := sha256.Sum256(data)
	_, err = m.store.InsertMedia(ctx, storage.MediaRecord{
		Kind: kind, OwnerID: ownerID, Name: stored, File: rel, Batch: batch,
		MIME: http.DetectContentType(data), Bytes: int64(len(data)),
		SHA256: hex.EncodeToString(sum[:]), Tags: asset[0].Tags, Note: asset[0].Note,
	})
	if err != nil {
		_ = m.files.Delete(rel)
		return nil, err
	}
	return m.List(ctx, kind, ownerID)
}

// Update replaces one asset's tags/note.
func (m *Manager) Update(ctx context.Context, kind string, ownerID int64, name, note string, tags []string) ([]imageasset.Asset, error) {
	rec, err := m.store.GetMedia(ctx, kind, ownerID, name)
	if err != nil {
		return nil, err
	}
	normalized, err := imageasset.Normalize([]imageasset.Asset{{File: name, Tags: tags, Note: note}})
	if err != nil {
		return nil, fmt.Errorf("%w: %v", apperr.ErrValidation, err)
	}
	rec.Tags = normalized[0].Tags
	rec.Note = normalized[0].Note
	if err := m.store.UpdateMedia(ctx, rec); err != nil {
		return nil, err
	}
	return m.List(ctx, kind, ownerID)
}

// Delete removes one asset row and file.
func (m *Manager) Delete(ctx context.Context, kind string, ownerID int64, name string) ([]imageasset.Asset, error) {
	rec, err := m.store.GetMedia(ctx, kind, ownerID, name)
	if err != nil {
		return nil, err
	}
	if err := m.store.DeleteMedia(ctx, kind, ownerID, name); err != nil {
		return nil, err
	}
	_ = m.files.Delete(rec.File)
	return m.List(ctx, kind, ownerID)
}

// Promote moves one asset to the front.
func (m *Manager) Promote(ctx context.Context, kind string, ownerID int64, name string) ([]imageasset.Asset, error) {
	rec, err := m.store.GetMedia(ctx, kind, ownerID, name)
	if err != nil {
		return nil, err
	}
	min, err := m.store.MinMediaPosition(ctx, kind, ownerID)
	if err != nil {
		return nil, err
	}
	rec.Position = min - 1000
	if err := m.store.UpdateMedia(ctx, rec); err != nil {
		return nil, err
	}
	return m.List(ctx, kind, ownerID)
}

// Resolve returns the absolute path for serving one asset.
func (m *Manager) Resolve(ctx context.Context, kind string, ownerID int64, name string) (string, error) {
	rec, err := m.store.GetMedia(ctx, kind, ownerID, name)
	if err != nil {
		return "", err
	}
	return m.files.Abs(rec.File)
}

// ReplaceMetadata reconciles rows to the supplied asset list (files must
// already exist). Rows removed from the list lose their files.
func (m *Manager) ReplaceMetadata(ctx context.Context, kind string, ownerID int64, assets []imageasset.Asset) error {
	normalized, err := imageasset.Normalize(assets)
	if err != nil {
		return fmt.Errorf("%w: %v", apperr.ErrValidation, err)
	}
	existing, err := m.store.ListMedia(ctx, kind, ownerID)
	if err != nil {
		return err
	}
	wanted := map[string]bool{}
	for _, asset := range normalized {
		wanted[asset.File] = true
	}
	for _, row := range existing {
		if wanted[row.Name] {
			continue
		}
		if err := m.store.DeleteMedia(ctx, kind, ownerID, row.Name); err != nil {
			return err
		}
		_ = m.files.Delete(row.File)
	}
	byName := map[string]storage.MediaRecord{}
	for _, row := range existing {
		byName[row.Name] = row
	}
	for i, asset := range normalized {
		row, ok := byName[asset.File]
		if !ok {
			continue
		}
		row.Tags = asset.Tags
		row.Note = asset.Note
		row.Position = float64((i + 1) * 1000)
		if err := m.store.UpdateMedia(ctx, row); err != nil {
			return err
		}
	}
	return nil
}

// Clear removes every asset row and file for one owner.
func (m *Manager) Clear(ctx context.Context, kind string, ownerID int64) error {
	if err := m.store.DeleteMediaOwner(ctx, kind, ownerID); err != nil {
		return err
	}
	return m.files.DeleteOwner(kind, ownerID)
}

// Copy duplicates every asset from one owner to another.
func (m *Manager) Copy(ctx context.Context, kind string, fromOwner, toOwner int64) error {
	rows, err := m.store.ListMedia(ctx, kind, fromOwner)
	if err != nil {
		return err
	}
	if len(rows) == 0 {
		return nil
	}
	out := make([]storage.MediaRecord, 0, len(rows))
	for i, row := range rows {
		batch := int64(i / batchSize)
		ext := filepath.Ext(row.Name)
		base := strings.TrimSuffix(row.Name, ext)
		rel, err := m.files.CopyTo(row.File, kind, toOwner, batch, base, ext)
		if err != nil {
			_ = m.files.DeleteOwner(kind, toOwner)
			return err
		}
		row.File = rel
		row.Batch = batch
		row.ID = 0
		row.CreatedAt = time.Now().Unix()
		out = append(out, row)
	}
	if err := m.store.ReplaceMediaRows(ctx, kind, toOwner, out); err != nil {
		_ = m.files.DeleteOwner(kind, toOwner)
		return err
	}
	return nil
}

// ImportFiles indexes files from an extracted bundle folder. Assets select
// names/tags/notes; an empty list indexes every file in name order.
func (m *Manager) ImportFiles(ctx context.Context, kind string, ownerID int64, dir string, assets []imageasset.Asset) error {
	if strings.TrimSpace(dir) == "" {
		return nil
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return m.Clear(ctx, kind, ownerID)
		}
		return fmt.Errorf("media: read %s: %w", dir, err)
	}
	if len(assets) == 0 {
		names := make([]string, 0, len(entries))
		for _, entry := range entries {
			if !entry.IsDir() && imageasset.ValidFile(entry.Name()) {
				names = append(names, entry.Name())
			}
		}
		sort.Strings(names)
		for _, name := range names {
			assets = append(assets, imageasset.Asset{File: name})
		}
	}
	normalized, err := imageasset.Normalize(assets)
	if err != nil {
		return fmt.Errorf("%w: %v", apperr.ErrValidation, err)
	}
	if err := m.Clear(ctx, kind, ownerID); err != nil {
		return err
	}
	rows := make([]storage.MediaRecord, 0, len(normalized))
	for i, asset := range normalized {
		raw, err := os.ReadFile(filepath.Join(dir, asset.File))
		if err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				continue
			}
			return fmt.Errorf("media: read %s: %w", asset.File, err)
		}
		mime := http.DetectContentType(raw)
		if !strings.HasPrefix(mime, "image/") {
			// Bundle import must not index arbitrary bytes that the media
			// route would later serve back.
			continue
		}
		batch := int64(i / batchSize)
		ext := filepath.Ext(asset.File)
		base := strings.TrimSuffix(asset.File, ext)
		rel, err := m.files.WriteBatch(kind, ownerID, batch, base, ext, raw)
		if err != nil {
			_ = m.files.DeleteOwner(kind, ownerID)
			return err
		}
		sum := sha256.Sum256(raw)
		rows = append(rows, storage.MediaRecord{
			Kind: kind, OwnerID: ownerID, Name: asset.File, File: rel, Batch: batch,
			MIME: mime, Bytes: int64(len(raw)),
			SHA256: hex.EncodeToString(sum[:]), Tags: asset.Tags, Note: asset.Note,
			Position: float64((i + 1) * 1000), CreatedAt: time.Now().Unix(),
		})
	}
	if len(rows) == 0 {
		return nil
	}
	if err := m.store.ReplaceMediaRows(ctx, kind, ownerID, rows); err != nil {
		_ = m.files.DeleteOwner(kind, ownerID)
		return err
	}
	return nil
}

// ExportFiles projects one owner's assets into bundle files.
func (m *Manager) ExportFiles(ctx context.Context, kind string, ownerID int64) ([]File, error) {
	rows, err := m.store.ListMedia(ctx, kind, ownerID)
	if err != nil {
		return nil, err
	}
	out := make([]File, 0, len(rows))
	for _, row := range rows {
		data, err := m.files.Read(row.File)
		if err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				continue
			}
			return nil, err
		}
		out = append(out, File{Path: "images/" + row.Name, Data: data})
	}
	return out, nil
}
