package media

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/storage"
)

// Bulk gallery operations. Each is one transaction: all of it applies or none.

const galleryOrder = ` ORDER BY position, created_at, id`

// A gallery holds pictures and tracks, each in an order of its own. The first
// picture is the avatar, so nobody who asks for pictures gets a track.
const (
	pictures = ` AND mime LIKE 'image/%'`
	tracks   = ` AND mime LIKE 'audio/%'`
	anything = ``
)

func listAssetsTx(ctx context.Context, tx storage.Tx, kind, id, which string) ([]Asset, error) {
	rows, err := tx.Query(ctx, assetColumns+` FROM entity_media WHERE entity_kind = ? AND entity_id = ?`+which+galleryOrder, kind, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Asset{}
	for rows.Next() {
		asset, err := scanAsset(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, asset)
	}
	return out, rows.Err()
}

// Avatar is the first picture of one gallery, which stands for its owner in
// lists and chats.
type Avatar struct {
	EntityKind string `json:"entity_kind"`
	EntityID   string `json:"entity_id"`
	AssetID    string `json:"asset_id"`
}

// Avatars lists the first picture of every gallery that has one.
func (m *Manager) Avatars(ctx context.Context) ([]Avatar, error) {
	out := []Avatar{}
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		rows, err := tx.Query(ctx, `SELECT entity_kind, entity_id, id FROM entity_media WHERE mime LIKE 'image/%'`+galleryOrder)
		if err != nil {
			return err
		}
		defer rows.Close()
		seen := map[[2]string]bool{}
		for rows.Next() {
			var a Avatar
			if err := rows.Scan(&a.EntityKind, &a.EntityID, &a.AssetID); err != nil {
				return err
			}
			if owner := [2]string{a.EntityKind, a.EntityID}; !seen[owner] {
				seen[owner] = true
				out = append(out, a)
			}
		}
		return rows.Err()
	})
	return out, err
}

// AddMany validates every image, then stores them at the end of the gallery in
// the given order with shared tags and note.
func (m *Manager) AddMany(ctx context.Context, kind, id string, images [][]byte, tags []string, note string) ([]Asset, error) {
	files := make([]newAsset, len(images))
	for i, data := range images {
		files[i] = newAsset{data: data, tags: tags, note: note}
	}
	return m.add(ctx, kind, id, files, false)
}

// newAsset is a file on its way into a gallery.
type newAsset struct {
	data []byte
	tags []string
	note string
	// shortID is kept when the gallery has it free.
	shortID string
	made    *Made
	sound   *Sound
	// track is set for a sound; anything else has to be a picture.
	track bool
	// admitted is set when the store was asked for Room before it was made.
	admitted bool
}

func (m *Manager) add(ctx context.Context, kind, id string, files []newAsset, first bool) ([]Asset, error) {
	if err := m.requireEntity(ctx, kind, id); err != nil {
		return nil, err
	}
	return m.addTo(ctx, kind, id, files, first)
}

// addTo is add for an owner known to exist.
func (m *Manager) addTo(ctx context.Context, kind, id string, files []newAsset, first bool) ([]Asset, error) {
	m.retryPendingBestEffort(ctx)
	store, err := m.requireStore()
	if err != nil {
		return nil, err
	}
	if len(files) == 0 {
		return nil, apperr.Validation("a file is required", "no files")
	}
	if len(files) > maxUploadImages {
		return nil, apperr.Validation("too many media assets", fmt.Sprintf("limit is %d", maxUploadImages))
	}
	now := m.now().UnixMilli()
	assets := make([]Asset, len(files))
	for i, file := range files {
		prepare := prepareGalleryImage
		if file.track {
			prepare = prepareTrack
		}
		mime, ext, err := prepare(file.data)
		if err != nil {
			return nil, err
		}
		assetID := library.NewID()
		rel, err := GalleryAssetRelPath(kind, id, assetID, ext)
		if err != nil {
			return nil, err
		}
		assets[i] = Asset{
			ID: assetID, EntityKind: kind, EntityID: id, StoragePath: rel, MIME: mime,
			SizeBytes: int64(len(file.data)), Tags: NormalizeTags(file.tags), Note: normalizeGalleryNote(file.note), Made: file.made, Sound: file.sound.checked(),
			CreatedAt: now, UpdatedAt: now, Revision: 1,
		}
	}
	written := []string{}
	removeWritten := func() {
		for _, rel := range written {
			_ = store.Delete(context.WithoutCancel(ctx), rel)
		}
	}
	for i, asset := range assets {
		write := store.Write
		if files[i].admitted {
			write = store.WriteAdmitted
		}
		if err := write(ctx, asset.StoragePath, files[i].data); err != nil {
			removeWritten()
			return nil, err
		}
		written = append(written, asset.StoragePath)
	}
	err = m.db.Write(ctx, func(tx storage.Tx) error {
		var position int64
		if err := tx.QueryRow(ctx, `SELECT COALESCE(MAX(position), 0) FROM entity_media WHERE entity_kind = ? AND entity_id = ?`,
			kind, id).Scan(&position); err != nil {
			return err
		}
		if first {
			if _, err := tx.Exec(ctx, `UPDATE entity_media SET position = position + ? WHERE entity_kind = ? AND entity_id = ?`,
				position+int64(len(assets)), kind, id); err != nil {
				return err
			}
			position = 0
		}
		taken, err := shortIDsTx(ctx, tx, kind, id)
		if err != nil {
			return err
		}
		for i := range assets {
			if own, err := ParseShortID(files[i].shortID); err == nil && own != "" && !taken[own] {
				assets[i].ShortID, taken[own] = own, true
			} else {
				assets[i].ShortID = NewShortID(taken, assets[i].Tags, assets[i].IsTrack())
			}
			asset := assets[i]
			tagsJSON, err := json.Marshal(asset.Tags)
			if err != nil {
				return apperr.Internal(err)
			}
			madeJSON, err := encodeMade(asset.Made)
			if err != nil {
				return err
			}
			soundJSON, err := encodeSound(asset.Sound)
			if err != nil {
				return apperr.Internal(err)
			}
			position++
			_, err = tx.Exec(ctx, `INSERT INTO entity_media
				(id, short_id, entity_kind, entity_id, storage_path, mime, size_bytes, tags_json, note, made_json, sound_json, position, created_at, updated_at, revision)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				asset.ID, asset.ShortID, kind, id, asset.StoragePath, asset.MIME, asset.SizeBytes,
				string(tagsJSON), asset.Note, madeJSON, soundJSON, position, asset.CreatedAt, asset.UpdatedAt, asset.Revision)
			if errors.Is(err, storage.ErrConstraint) {
				return apperr.Conflict("media asset already exists", nil)
			}
			if err != nil {
				return err
			}
		}
		return registerTxCompensation(tx, nil, removeWritten)
	})
	if err != nil {
		removeWritten()
		return nil, err
	}
	return assets, nil
}

// TagMany removes then adds tags on the listed assets and returns them. It is
// a delta applied to current rows, so it takes no revisions; rows whose tags
// change get a new revision.
func (m *Manager) TagMany(ctx context.Context, kind, id string, assetIDs, add, remove []string) ([]Asset, error) {
	if err := m.requireEntity(ctx, kind, id); err != nil {
		return nil, err
	}
	add, remove = NormalizeTags(add), NormalizeTags(remove)
	if len(assetIDs) == 0 || len(add)+len(remove) == 0 {
		return nil, apperr.Validation("asset_ids and add or remove are required", "")
	}
	out := []Asset{}
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		out = out[:0]
		for _, assetID := range assetIDs {
			asset, err := getAssetTx(ctx, tx, kind, id, assetID)
			if err != nil {
				return err
			}
			kept := slices.DeleteFunc(slices.Clone(asset.Tags), func(tag string) bool { return slices.Contains(remove, tag) })
			tags := NormalizeTags(append(kept, add...))
			if !slices.Equal(tags, asset.Tags) {
				tagsJSON, err := json.Marshal(tags)
				if err != nil {
					return apperr.Internal(err)
				}
				asset.Tags, asset.UpdatedAt = tags, m.now().UnixMilli()
				asset.Revision++
				if _, err := tx.Exec(ctx, `UPDATE entity_media SET tags_json = ?, updated_at = ?, revision = ? WHERE id = ?`,
					string(tagsJSON), asset.UpdatedAt, asset.Revision, asset.ID); err != nil {
					return err
				}
			}
			out = append(out, asset)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// Reorder sets the order from a complete permutation of the ids of a gallery's
// pictures, or of its tracks.
// Order belongs to the collection: asset revisions do not change.
func (m *Manager) Reorder(ctx context.Context, kind, id string, assetIDs []string) ([]Asset, error) {
	if err := m.requireEntity(ctx, kind, id); err != nil {
		return nil, err
	}
	var out []Asset
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		if len(assetIDs) == 0 {
			return apperr.Validation("asset_ids must list every gallery asset once", "")
		}
		leading, err := getAssetTx(ctx, tx, kind, id, assetIDs[0])
		if err != nil {
			return err
		}
		which := pictures
		if leading.IsTrack() {
			which = tracks
		}
		current, err := listAssetsTx(ctx, tx, kind, id, which)
		if err != nil {
			return err
		}
		byID := make(map[string]Asset, len(current))
		for _, asset := range current {
			byID[asset.ID] = asset
		}
		if len(assetIDs) != len(current) {
			return apperr.Validation("asset_ids must list every gallery asset once", "")
		}
		out = make([]Asset, 0, len(current))
		for i, assetID := range assetIDs {
			asset, ok := byID[assetID]
			if !ok {
				return apperr.Validation("asset_ids must list every gallery asset once", assetID)
			}
			delete(byID, assetID)
			if _, err := tx.Exec(ctx, `UPDATE entity_media SET position = ? WHERE id = ?`, i+1, assetID); err != nil {
				return err
			}
			out = append(out, asset)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}
