// Media index repo (media table in profile.db). Files stay on disk; this is
// the lookup/metadata row.
package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

// MediaRecord is one indexed binary asset.
type MediaRecord struct {
	ID        int64
	Kind      string
	OwnerID   int64
	Name      string
	File      string // path relative to <data>/media, slash-separated
	Batch     int64
	MIME      string
	Bytes     int64
	SHA256    string
	Width     int64
	Height    int64
	Tags      []string
	Note      string
	Position  float64
	CreatedAt int64
}

const mediaColumns = `id, kind, owner_id, name, file, batch, mime, bytes,
	sha256, width, height, tags, note, position, created_at`

// ListMedia returns one owner's assets ordered by position then id.
func (m *Manager) ListMedia(ctx context.Context, kind string, ownerID int64) ([]MediaRecord, error) {
	rows, err := m.core.QueryContext(ctx,
		`SELECT `+mediaColumns+` FROM media WHERE kind = ? AND owner_id = ?
		 ORDER BY position, id`, kind, ownerID)
	if err != nil {
		return nil, fmt.Errorf("storage: list media: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []MediaRecord
	for rows.Next() {
		rec, err := scanMedia(rows)
		if err != nil {
			return nil, fmt.Errorf("storage: scan media: %w", err)
		}
		out = append(out, rec)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("storage: list media: %w", err)
	}
	return out, nil
}

// GetMedia returns one asset by owner/name; missing -> ErrNotFound.
func (m *Manager) GetMedia(ctx context.Context, kind string, ownerID int64, name string) (MediaRecord, error) {
	rec, err := scanMedia(m.core.QueryRowContext(ctx,
		`SELECT `+mediaColumns+` FROM media
		 WHERE kind = ? AND owner_id = ? AND name = ?`, kind, ownerID, name))
	if errors.Is(err, sql.ErrNoRows) {
		return MediaRecord{}, fmt.Errorf("storage: media %s/%d/%s: %w", kind, ownerID, name, ErrNotFound)
	}
	if err != nil {
		return MediaRecord{}, fmt.Errorf("storage: get media: %w", err)
	}
	return rec, nil
}

// CountMedia reports how many assets one owner has (batch sizing).
func (m *Manager) CountMedia(ctx context.Context, kind string, ownerID int64) (int64, error) {
	var count int64
	if err := m.core.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM media WHERE kind = ? AND owner_id = ?`, kind, ownerID).Scan(&count); err != nil {
		return 0, fmt.Errorf("storage: count media: %w", err)
	}
	return count, nil
}

// NextMediaPosition returns the next append position (max + 1000).
func (m *Manager) NextMediaPosition(ctx context.Context, kind string, ownerID int64) (float64, error) {
	var max sql.NullFloat64
	if err := m.core.QueryRowContext(ctx,
		`SELECT MAX(position) FROM media WHERE kind = ? AND owner_id = ?`, kind, ownerID).Scan(&max); err != nil {
		return 0, fmt.Errorf("storage: max media position: %w", err)
	}
	if !max.Valid {
		return 1000, nil
	}
	return max.Float64 + 1000, nil
}

// MinMediaPosition returns the lowest position (promote uses min - 1000).
func (m *Manager) MinMediaPosition(ctx context.Context, kind string, ownerID int64) (float64, error) {
	var min sql.NullFloat64
	if err := m.core.QueryRowContext(ctx,
		`SELECT MIN(position) FROM media WHERE kind = ? AND owner_id = ?`, kind, ownerID).Scan(&min); err != nil {
		return 0, fmt.Errorf("storage: min media position: %w", err)
	}
	if !min.Valid {
		return 0, nil
	}
	return min.Float64, nil
}

// InsertMedia adds one row and fills its id/created_at. Missing position
// defaults to the append position in the same immediate transaction.
func (m *Manager) InsertMedia(ctx context.Context, rec MediaRecord) (MediaRecord, error) {
	if rec.CreatedAt == 0 {
		rec.CreatedAt = time.Now().Unix()
	}
	tags, err := mediaTags(rec.Tags)
	if err != nil {
		return MediaRecord{}, err
	}
	tx, err := m.core.BeginTx(ctx, nil)
	if err != nil {
		return MediaRecord{}, fmt.Errorf("storage: insert media begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if rec.Position == 0 {
		var max sql.NullFloat64
		if err := tx.QueryRowContext(ctx,
			`SELECT MAX(position) FROM media WHERE kind = ? AND owner_id = ?`,
			rec.Kind, rec.OwnerID).Scan(&max); err != nil {
			return MediaRecord{}, fmt.Errorf("storage: media position: %w", err)
		}
		rec.Position = 1000
		if max.Valid {
			rec.Position = max.Float64 + 1000
		}
	}
	res, err := tx.ExecContext(ctx,
		`INSERT INTO media (kind, owner_id, name, file, batch, mime, bytes, sha256,
			width, height, tags, note, position, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		rec.Kind, rec.OwnerID, rec.Name, rec.File, rec.Batch, rec.MIME, rec.Bytes,
		rec.SHA256, rec.Width, rec.Height, tags, rec.Note, rec.Position, rec.CreatedAt)
	if err != nil {
		return MediaRecord{}, fmt.Errorf("storage: insert media %q: %w", rec.Name, err)
	}
	rec.ID, err = res.LastInsertId()
	if err != nil {
		return MediaRecord{}, fmt.Errorf("storage: media id: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return MediaRecord{}, fmt.Errorf("storage: insert media commit: %w", err)
	}
	return rec, nil
}

// UpdateMedia rewrites tags/note/position for one asset.
func (m *Manager) UpdateMedia(ctx context.Context, rec MediaRecord) error {
	tags, err := mediaTags(rec.Tags)
	if err != nil {
		return err
	}
	res, err := m.core.ExecContext(ctx,
		`UPDATE media SET tags=?, note=?, position=? WHERE id=?`,
		tags, rec.Note, rec.Position, rec.ID)
	if err != nil {
		return fmt.Errorf("storage: update media %q: %w", rec.Name, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("storage: media %q: %w", rec.Name, ErrNotFound)
	}
	return nil
}

// DeleteMedia removes one row by owner/name; missing -> ErrNotFound.
func (m *Manager) DeleteMedia(ctx context.Context, kind string, ownerID int64, name string) error {
	res, err := m.core.ExecContext(ctx,
		`DELETE FROM media WHERE kind = ? AND owner_id = ? AND name = ?`, kind, ownerID, name)
	if err != nil {
		return fmt.Errorf("storage: delete media %q: %w", name, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("storage: media %q: %w", name, ErrNotFound)
	}
	return nil
}

// DeleteMediaOwner removes every asset row for one owner.
func (m *Manager) DeleteMediaOwner(ctx context.Context, kind string, ownerID int64) error {
	if _, err := m.core.ExecContext(ctx,
		`DELETE FROM media WHERE kind = ? AND owner_id = ?`, kind, ownerID); err != nil {
		return fmt.Errorf("storage: clear media: %w", err)
	}
	return nil
}

// ReplaceMediaRows swaps one owner's rows for the given list in one
// transaction (imports); ids/created_at are not preserved.
func (m *Manager) ReplaceMediaRows(ctx context.Context, kind string, ownerID int64, rows []MediaRecord) error {
	tx, err := m.core.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("storage: replace media begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx,
		`DELETE FROM media WHERE kind = ? AND owner_id = ?`, kind, ownerID); err != nil {
		return fmt.Errorf("storage: clear media: %w", err)
	}
	now := time.Now().Unix()
	for _, rec := range rows {
		if rec.CreatedAt == 0 {
			rec.CreatedAt = now
		}
		tags, err := mediaTags(rec.Tags)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO media (kind, owner_id, name, file, batch, mime, bytes, sha256,
				width, height, tags, note, position, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			kind, ownerID, rec.Name, rec.File, rec.Batch, rec.MIME, rec.Bytes,
			rec.SHA256, rec.Width, rec.Height, tags, rec.Note, rec.Position, rec.CreatedAt); err != nil {
			return fmt.Errorf("storage: replace media %q: %w", rec.Name, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("storage: replace media commit: %w", err)
	}
	return nil
}

func mediaTags(tags []string) (string, error) {
	if len(tags) == 0 {
		return "[]", nil
	}
	raw, err := json.Marshal(tags)
	if err != nil {
		return "", fmt.Errorf("storage: media tags: %w", err)
	}
	return string(raw), nil
}

func scanMedia(sc interface{ Scan(dest ...any) error }) (MediaRecord, error) {
	var rec MediaRecord
	var tags string
	if err := sc.Scan(&rec.ID, &rec.Kind, &rec.OwnerID, &rec.Name, &rec.File, &rec.Batch,
		&rec.MIME, &rec.Bytes, &rec.SHA256, &rec.Width, &rec.Height, &tags,
		&rec.Note, &rec.Position, &rec.CreatedAt); err != nil {
		return MediaRecord{}, err
	}
	if tags != "" {
		if err := json.Unmarshal([]byte(tags), &rec.Tags); err != nil {
			return MediaRecord{}, fmt.Errorf("media %q tags: %w", rec.Name, err)
		}
	}
	return rec, nil
}
