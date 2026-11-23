package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
)

// ImageRecord is one display-only generated image. Images are never
// chatlog rows; position shares the chatlog ordering scale.
type ImageRecord struct {
	ID           int64
	TS           int64
	Position     float64
	AnchorTurnID *int64
	Member       int64
	Status       string
	Origin       string
	Prompt       string
	Negative     string
	Focus        string
	FocusText    string
	Path         string
	MIME         string
	Width        int
	Height       int
	Seed         int64
	// Steps/CFG are per-image generation overrides (0 = inherit the
	// connection defaults). Seed doubles as the override seed until the
	// provider reports the result seed.
	Steps     int
	CFG       float64
	VariantOf int64
	// DraftKey links an image created while a reply is still a draft to that
	// draft; CommitTurnGroup re-anchors it to the committed turn and clears it.
	DraftKey string
	// PromptOverride keeps an inspector-supplied prompt instead of re-running
	// text generation.
	PromptOverride bool
	Provider       string
	Model          string
	Error          string
	CreatedAt      int64
	UpdatedAt      int64
}

// CreateImage inserts one image row and returns its id. A zero Position
// appends after every existing turn/image, computed inside the INSERT so
// concurrent image jobs cannot share a position.
func (m *Manager) CreateImage(ctx context.Context, chatID int64, r ImageRecord) (int64, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return 0, err
	}
	const cols = `INSERT INTO image (ts, position, anchor_turn_id, member, status, origin,
		 prompt, negative, focus, focus_text, path, mime, width, height, seed,
		 steps, cfg, variant_of, draft_key, prompt_override, provider, model, error, created_at, updated_at)`
	res, err := db.ExecContext(ctx, cols+` VALUES (
		 ?, CASE WHEN ? > 0 THEN ? ELSE (
		   SELECT COALESCE(MAX(p), 0) + 1000 FROM (
		     SELECT MAX(position) AS p FROM chatlog
		     UNION ALL
		     SELECT MAX(position) AS p FROM image
		   )
		 ) END,
		 ?, ?, ?, ?, ?,
		 ?, ?, ?, ?, ?,
		 ?, ?, ?, ?, ?,
		 ?, ?, ?, ?, ?, ?,
		 ?, ?)`,
		r.TS, r.Position, r.Position,
		nullableInt(r.AnchorTurnID), r.Member, r.Status, r.Origin, r.Prompt,
		r.Negative, r.Focus, r.FocusText, r.Path, r.MIME,
		r.Width, r.Height, r.Seed, r.Steps, r.CFG,
		r.VariantOf, r.DraftKey, r.PromptOverride, r.Provider, r.Model, r.Error, r.CreatedAt,
		r.UpdatedAt,
	)
	if err != nil {
		return 0, fmt.Errorf("storage: create image %d: %w", chatID, err)
	}
	return res.LastInsertId()
}

// GetImage returns one image row.
func (m *Manager) GetImage(ctx context.Context, chatID, imageID int64) (ImageRecord, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return ImageRecord{}, err
	}
	row := db.QueryRowContext(ctx,
		`SELECT id, ts, position, anchor_turn_id, member, status, origin,
		 COALESCE(prompt,''), COALESCE(negative,''), COALESCE(focus,''), COALESCE(focus_text,''),
		 COALESCE(path,''), COALESCE(mime,''), COALESCE(width,0), COALESCE(height,0), COALESCE(seed,0),
		 COALESCE(steps,0), COALESCE(cfg,0), COALESCE(variant_of,0),
		 COALESCE(draft_key,''), COALESCE(prompt_override,0),
		 COALESCE(provider,''), COALESCE(model,''), COALESCE(error,''), created_at, updated_at
		 FROM image WHERE id = ?`, imageID)
	r, err := scanImage(row.Scan)
	if errors.Is(err, sql.ErrNoRows) {
		return ImageRecord{}, fmt.Errorf("storage: image %d/%d: %w", chatID, imageID, ErrNotFound)
	}
	if err != nil {
		return ImageRecord{}, fmt.Errorf("storage: get image %d/%d: %w", chatID, imageID, err)
	}
	return r, nil
}

// ImageWindowQuery selects one image pull window. Before is the oldest
// loaded position (exclusive); zero means newest. TurnID optionally
// restricts to images anchored to one turn.
type ImageWindowQuery struct {
	Before    float64
	BeforeSet bool
	Limit     int
	TurnID    *int64
}

// ImageWindow is one image pull window plus its continuation cursor.
type ImageWindow struct {
	Images     []ImageRecord
	HasMore    bool
	NextBefore float64
}

const (
	// DefaultImageWindow and MaxImageWindow bound the UI pull amount.
	DefaultImageWindow = 100
	MaxImageWindow     = 200
)

// ListImagesWindow returns up to Limit images ending at Before. Rows stay
// in display order.
func (m *Manager) ListImagesWindow(ctx context.Context, chatID int64, q ImageWindowQuery) (ImageWindow, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return ImageWindow{}, err
	}
	limit := q.Limit
	if limit <= 0 {
		limit = DefaultImageWindow
	}
	if limit > MaxImageWindow {
		limit = MaxImageWindow
	}
	where := []string{"1=1"}
	args := []any{}
	if q.BeforeSet || q.Before != 0 {
		where = append(where, "position < ?")
		args = append(args, q.Before)
	}
	if q.TurnID != nil {
		where = append(where, "anchor_turn_id = ?")
		args = append(args, *q.TurnID)
	}
	args = append(args, limit+1)
	rows, err := db.QueryContext(ctx,
		`SELECT id, ts, position, anchor_turn_id, member, status, origin,
			COALESCE(prompt,''), COALESCE(negative,''), COALESCE(focus,''), COALESCE(focus_text,''),
			COALESCE(path,''), COALESCE(mime,''), COALESCE(width,0), COALESCE(height,0), COALESCE(seed,0),
			COALESCE(steps,0), COALESCE(cfg,0), COALESCE(variant_of,0),
			COALESCE(draft_key,''), COALESCE(prompt_override,0),
			COALESCE(provider,''), COALESCE(model,''), COALESCE(error,''), created_at, updated_at
		 FROM image WHERE `+strings.Join(where, " AND ")+`
		 ORDER BY position DESC, id DESC LIMIT ?`, args...)
	if err != nil {
		return ImageWindow{}, fmt.Errorf("storage: list image window %d: %w", chatID, err)
	}
	defer func() { _ = rows.Close() }()
	out := make([]ImageRecord, 0, limit+1)
	for rows.Next() {
		r, err := scanImage(rows.Scan)
		if err != nil {
			return ImageWindow{}, fmt.Errorf("storage: scan image window: %w", err)
		}
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		return ImageWindow{}, err
	}
	hasMore := len(out) > limit
	if hasMore {
		out = out[:limit]
	}
	for i, j := 0, len(out)-1; i < j; i, j = i+1, j-1 {
		out[i], out[j] = out[j], out[i]
	}
	next := 0.0
	if len(out) > 0 {
		next = out[0].Position
	}
	return ImageWindow{Images: out, HasMore: hasMore, NextBefore: next}, nil
}

// ListImages returns images in display order, optionally one anchor turn.
func (m *Manager) ListImages(ctx context.Context, chatID int64, anchorTurnID *int64) ([]ImageRecord, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return nil, err
	}
	q := `SELECT id, ts, position, anchor_turn_id, member, status, origin,
		COALESCE(prompt,''), COALESCE(negative,''), COALESCE(focus,''), COALESCE(focus_text,''),
		COALESCE(path,''), COALESCE(mime,''), COALESCE(width,0), COALESCE(height,0), COALESCE(seed,0),
		COALESCE(steps,0), COALESCE(cfg,0), COALESCE(variant_of,0),
		COALESCE(draft_key,''), COALESCE(prompt_override,0),
		COALESCE(provider,''), COALESCE(model,''), COALESCE(error,''), created_at, updated_at
		FROM image`
	args := []any{}
	if anchorTurnID != nil {
		q += ` WHERE anchor_turn_id = ?`
		args = append(args, *anchorTurnID)
	}
	q += ` ORDER BY position, id`
	rows, err := db.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, fmt.Errorf("storage: list images %d: %w", chatID, err)
	}
	defer func() { _ = rows.Close() }()
	out := []ImageRecord{}
	for rows.Next() {
		r, err := scanImage(rows.Scan)
		if err != nil {
			return nil, fmt.Errorf("storage: scan image %d: %w", chatID, err)
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// UpdateImage writes the mutable fields of one image row.
func (m *Manager) UpdateImage(ctx context.Context, chatID int64, r ImageRecord) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	_, err = db.ExecContext(ctx,
		`UPDATE image SET status=?, prompt=?, negative=?, focus=?, focus_text=?,
		 path=?, mime=?, width=?, height=?, seed=?, steps=?, cfg=?,
		 draft_key=?, prompt_override=?, provider=?, model=?, error=?, updated_at=?
		 WHERE id = ?`,
		r.Status, r.Prompt, r.Negative, r.Focus, r.FocusText,
		r.Path, r.MIME, r.Width, r.Height, r.Seed, r.Steps, r.CFG,
		r.DraftKey, r.PromptOverride, r.Provider, r.Model, r.Error, r.UpdatedAt, r.ID,
	)
	if err != nil {
		return fmt.Errorf("storage: update image %d/%d: %w", chatID, r.ID, err)
	}
	return nil
}

// DeleteImage removes one image row.
func (m *Manager) DeleteImage(ctx context.Context, chatID, imageID int64) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	res, err := db.ExecContext(ctx, `DELETE FROM image WHERE id = ?`, imageID)
	if err != nil {
		return fmt.Errorf("storage: delete image %d/%d: %w", chatID, imageID, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("storage: image %d/%d: %w", chatID, imageID, ErrNotFound)
	}
	return nil
}

// MarkInterruptedImages marks queued/generating rows as failed. Jobs are
// in-memory, so after a restart any pending row is an orphan.
func (m *Manager) MarkInterruptedImages(ctx context.Context, chatID int64, reason string) (int64, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return 0, err
	}
	res, err := db.ExecContext(ctx,
		`UPDATE image SET status = 'error', error = ?, updated_at = ?
		 WHERE status IN ('queued', 'generating')`,
		reason, time.Now().Unix(),
	)
	if err != nil {
		return 0, fmt.Errorf("storage: mark interrupted images %d: %w", chatID, err)
	}
	n, _ := res.RowsAffected()
	return n, nil
}

// NextImagePosition places a new image after all existing turns/images.
func (m *Manager) NextImagePosition(ctx context.Context, chatID int64) (float64, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return 0, err
	}
	var pos float64
	err = db.QueryRowContext(ctx,
		`SELECT COALESCE(MAX(p), 0) + 1000 FROM (
		   SELECT MAX(position) AS p FROM chatlog
		   UNION ALL
		   SELECT MAX(position) AS p FROM image
		 )`).Scan(&pos)
	if err != nil {
		return 0, fmt.Errorf("storage: next image position %d: %w", chatID, err)
	}
	if pos == 0 {
		pos = 1000
	}
	return pos, nil
}

func scanImage(scan func(...any) error) (ImageRecord, error) {
	var r ImageRecord
	var anchor sql.NullInt64
	var seed sql.NullInt64
	if err := scan(&r.ID, &r.TS, &r.Position, &anchor, &r.Member, &r.Status, &r.Origin,
		&r.Prompt, &r.Negative, &r.Focus, &r.FocusText, &r.Path, &r.MIME, &r.Width, &r.Height, &seed,
		&r.Steps, &r.CFG, &r.VariantOf,
		&r.DraftKey, &r.PromptOverride,
		&r.Provider, &r.Model, &r.Error, &r.CreatedAt, &r.UpdatedAt); err != nil {
		return ImageRecord{}, err
	}
	if anchor.Valid {
		v := anchor.Int64
		r.AnchorTurnID = &v
	}
	if seed.Valid {
		r.Seed = seed.Int64
	}
	return r, nil
}

func nullableInt(v *int64) any {
	if v == nil {
		return nil
	}
	return *v
}
