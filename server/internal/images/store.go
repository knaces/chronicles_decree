package images

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/storage"
)

const imageColumns = `SELECT id, short_id, tags_json, position, anchor_turn_id, variant_of, status, origin, reply_row_id, without_avatars, background, prompt, negative,
	focus, width, height, file_width, file_height, seed, steps, cfg, provider, model, storage_path, mime, error,
	created_at, updated_at, revision FROM chat_image`

func scanImage(row storage.Row) (Image, error) {
	var img Image
	var tags, without string
	if err := row.Scan(
		&img.ID, &img.ShortID, &tags, &img.Position, &img.AnchorTurnID, &img.VariantOf, &img.Status, &img.Origin, &img.ReplyRowID, &without, &img.Background,
		&img.Prompt, &img.Negative, &img.Focus, &img.Width, &img.Height, &img.FileWidth, &img.FileHeight, &img.Seed,
		&img.Steps, &img.Cfg, &img.Provider, &img.Model, &img.StoragePath, &img.MIME,
		&img.Error, &img.CreatedAt, &img.UpdatedAt, &img.Revision,
	); err != nil {
		return Image{}, err
	}
	img.WithoutAvatars = strings.Fields(without)
	if img.AnchorTurnID != nil && strings.TrimSpace(*img.AnchorTurnID) == "" {
		img.AnchorTurnID = nil
	}
	if err := json.Unmarshal([]byte(tags), &img.Tags); err != nil {
		return Image{}, apperr.Internal(fmt.Errorf("image tags: %w", err))
	}
	return img, nil
}

func getImageTx(ctx context.Context, tx storage.Tx, id string) (Image, error) {
	img, err := scanImage(tx.QueryRow(ctx, imageColumns+` WHERE id = ?`, strings.TrimSpace(id)))
	if errors.Is(err, storage.ErrNoRows) {
		return Image{}, apperr.NotFound("image not found")
	}
	if err != nil {
		return Image{}, err
	}
	return img, nil
}

func shortIDsTx(ctx context.Context, tx storage.Tx) (map[string]bool, error) {
	all, err := queryImagesTx(ctx, tx, "")
	taken := make(map[string]bool, len(all))
	for _, img := range all {
		taken[img.ShortID] = true
	}
	return taken, err
}

// insertImageTx stores img, whose empty ShortID gets the next free one.
func insertImageTx(ctx context.Context, tx storage.Tx, img *Image) error {
	if img.ShortID == "" {
		taken, err := shortIDsTx(ctx, tx)
		if err != nil {
			return err
		}
		img.ShortID = media.NewShortID(taken, img.Tags, false)
	}
	img.Tags = media.NormalizeTags(img.Tags)
	tags, err := json.Marshal(img.Tags)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx,
		`INSERT INTO chat_image
		 (id, short_id, tags_json, position, anchor_turn_id, variant_of, status, origin, reply_row_id, without_avatars, background, prompt, negative, focus,
		  width, height, file_width, file_height, seed, steps, cfg, provider, model, storage_path, mime, error,
		  created_at, updated_at, revision)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		img.ID, img.ShortID, string(tags), img.Position, anchorValue(img.AnchorTurnID), img.VariantOf, img.Status,
		img.Origin, img.ReplyRowID, strings.Join(img.WithoutAvatars, " "), img.Background, img.Prompt, img.Negative, img.Focus, img.Width, img.Height, img.FileWidth, img.FileHeight, img.Seed,
		img.Steps, img.Cfg, img.Provider, img.Model, img.StoragePath, img.MIME, img.Error,
		img.CreatedAt, img.UpdatedAt, img.Revision)
	return err
}

func clampImageLimit(limit int) int {
	if limit <= 0 {
		return 50
	}
	if limit > 200 {
		return 200
	}
	return limit
}

func requireChat(m *Manager) error {
	if m == nil || m.deps.Chat == nil {
		return apperr.NotConfigured("chat manager is not configured")
	}
	return nil
}

func requireStore(m *Manager) error {
	if m == nil || m.deps.Store == nil {
		return apperr.NotConfigured("media store is not configured")
	}
	return nil
}

// --- reads ---

// Newest returns the newest limit image rows ordered ascending by
// (position, id). limit defaults to 50 and is clamped to 200.
func (m *Manager) Newest(ctx context.Context, chatID string, limit int) ([]Image, error) {
	if err := requireChat(m); err != nil {
		return nil, err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	limit = clampImageLimit(limit)
	out := []Image{}
	err := m.deps.Chat.ReadTx(ctx, chatID, func(tx storage.Tx) error {
		rows, err := tx.Query(ctx, imageColumns+` ORDER BY position DESC, id DESC LIMIT ?`, limit)
		if err != nil {
			return err
		}
		defer rows.Close()
		desc := make([]Image, 0, limit)
		for rows.Next() {
			img, err := scanImage(rows)
			if err != nil {
				return err
			}
			desc = append(desc, img)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		out = make([]Image, len(desc))
		for i := range desc {
			out[len(desc)-1-i] = desc[i]
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// Page is one ascending page of image rows with a before-position cursor.
type Page struct {
	Images             []Image `json:"images"`
	HasMore            bool    `json:"has_more"`
	NextBeforePosition int64   `json:"next_before_position,omitempty"`
}

// ListPage returns one ascending page of image rows. A nil beforePosition
// returns the newest page; a non-nil cursor returns rows strictly older
// (position < beforePosition). limit defaults to 50 and is clamped to 200.
func (m *Manager) ListPage(ctx context.Context, chatID string, limit int, beforePosition *int64) (Page, error) {
	if err := requireChat(m); err != nil {
		return Page{}, err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	limit = clampImageLimit(limit)
	if beforePosition != nil && *beforePosition < 0 {
		return Page{}, apperr.Validation("invalid images page", "before_position must be >= 0")
	}
	var out Page
	err := m.deps.Chat.ReadTx(ctx, chatID, func(tx storage.Tx) error {
		var (
			rows storage.Rows
			err  error
		)
		if beforePosition == nil {
			rows, err = tx.Query(ctx, imageColumns+` ORDER BY position DESC, id DESC LIMIT ?`, limit+1)
		} else {
			rows, err = tx.Query(ctx, imageColumns+` WHERE position < ? ORDER BY position DESC, id DESC LIMIT ?`, *beforePosition, limit+1)
		}
		if err != nil {
			return err
		}
		defer rows.Close()
		desc := make([]Image, 0, limit+1)
		for rows.Next() {
			img, err := scanImage(rows)
			if err != nil {
				return err
			}
			desc = append(desc, img)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		hasMore := len(desc) > limit
		if hasMore {
			desc = desc[:limit]
		}
		images := make([]Image, len(desc))
		for i := range desc {
			images[len(desc)-1-i] = desc[i]
		}
		next := int64(0)
		if len(images) > 0 {
			next = images[0].Position
		}
		out = Page{Images: images, HasMore: hasMore, NextBeforePosition: next}
		return nil
	})
	if err != nil {
		return Page{}, err
	}
	if out.Images == nil {
		out.Images = []Image{}
	}
	return out, nil
}

// Get returns one image row for a chat.
func (m *Manager) Get(ctx context.Context, chatID, imageID string) (Image, error) {
	if err := requireChat(m); err != nil {
		return Image{}, err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if strings.TrimSpace(imageID) == "" {
		return Image{}, apperr.NotFound("image not found")
	}
	var out Image
	err := m.deps.Chat.ReadTx(ctx, chatID, func(tx storage.Tx) error {
		img, err := getImageTx(ctx, tx, imageID)
		if err != nil {
			return err
		}
		out = img
		return nil
	})
	if err != nil {
		return Image{}, err
	}
	return out, nil
}

// OpenBytes opens the stored bytes for one image row. The caller closes the
// returned file. Missing rows/files return NotFound; rows without a stored
// path return a Conflict not_ready error.
func (m *Manager) OpenBytes(ctx context.Context, chatID, imageID string) (*os.File, Image, error) {
	if err := requireStore(m); err != nil {
		return nil, Image{}, err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	img, err := m.Get(ctx, chatID, imageID)
	if err != nil {
		return nil, Image{}, err
	}
	if strings.TrimSpace(img.StoragePath) == "" {
		return nil, Image{}, apperr.Conflict("image bytes are not ready", nil)
	}
	f, _, err := m.deps.Store.Open(ctx, img.StoragePath)
	if err != nil {
		return nil, Image{}, err
	}
	return f, img, nil
}

// --- row creation helpers (caller holds chat write tx) ---

// validateAnchorRowTx validates an explicit anchor row id through the chat
// owner's boundary-row tx helper (images never queries chat_row directly).
func (m *Manager) validateAnchorRowTx(ctx context.Context, tx storage.Tx, anchorID string) (string, error) {
	id := strings.TrimSpace(anchorID)
	if id == "" {
		return "", apperr.Validation("invalid action payload", "anchor_turn_id must not be empty")
	}
	if err := requireChat(m); err != nil {
		return "", err
	}
	if err := m.deps.Chat.ValidateBoundaryRowTx(ctx, tx, id); err != nil {
		if apperr.Is(err, apperr.CodeValidation) {
			return "", apperr.Validation("invalid action payload", "anchor_turn_id must reference a boundary row")
		}
		return "", err
	}
	return id, nil
}

// latestBoundaryAnchorTx defaults an absent anchor to the chat owner's latest
// boundary row id, or nil when the chat has no boundary rows (no non-boundary
// fallback).
func (m *Manager) latestBoundaryAnchorTx(ctx context.Context, tx storage.Tx) (*string, error) {
	if err := requireChat(m); err != nil {
		return nil, err
	}
	return m.deps.Chat.LatestBoundaryRowIDTx(ctx, tx)
}

func (m *Manager) resolveAnchorTx(ctx context.Context, tx storage.Tx, explicit string, fallback *string, hasFallback bool) (*string, error) {
	trimmed := strings.TrimSpace(explicit)
	if trimmed != "" {
		id, err := m.validateAnchorRowTx(ctx, tx, trimmed)
		if err != nil {
			return nil, err
		}
		return &id, nil
	}
	if hasFallback {
		return copyAnchor(fallback), nil
	}
	return m.latestBoundaryAnchorTx(ctx, tx)
}

func (m *Manager) resolveRegenerateAnchorTx(ctx context.Context, tx storage.Tx, source Image, ov generation.ImageOverrides) (*string, error) {
	explicit := ""
	hasFallback := ov.AnchorTurnID == nil
	if ov.AnchorTurnID != nil {
		explicit = *ov.AnchorTurnID
	}
	return m.resolveAnchorTx(ctx, tx, explicit, source.AnchorTurnID, hasFallback)
}

func imageGroupRoot(source Image) string {
	root := strings.TrimSpace(source.VariantOf)
	if root == "" {
		root = source.ID
	}
	return root
}

func variantRootTx(ctx context.Context, tx storage.Tx, sourceID string) (string, error) {
	source, err := getImageTx(ctx, tx, sourceID)
	if err != nil {
		return "", err
	}
	return imageGroupRoot(source), nil
}

func newImageRow(now int64) Image {
	return Image{
		ID:        library.NewID(),
		Status:    StatusQueued,
		CreatedAt: now,
		UpdatedAt: now,
		Revision:  1,
	}
}

func applyOverridesToRow(row *Image, o generation.ImageOverrides) {
	if o.Mode != nil {
		mode, _ := generation.NormalizeImageMode(o.Mode)
		row.Origin = originForMode(mode)
	}
	if o.Prompt != nil {
		row.Prompt = strings.TrimSpace(*o.Prompt)
	}
	if o.Negative != nil {
		row.Negative = strings.TrimSpace(*o.Negative)
	}
	if o.Focus != nil {
		row.Focus = strings.TrimSpace(*o.Focus)
	}
	if o.Width != nil {
		row.Width = *o.Width
	}
	if o.Height != nil {
		row.Height = *o.Height
	}
	if o.Seed != nil {
		row.Seed = *o.Seed
	}
	if o.Steps != nil {
		row.Steps = *o.Steps
	}
	if o.Cfg != nil {
		row.Cfg = *o.Cfg
	}
}

func effectiveModeForRegenerate(source Image, o generation.ImageOverrides) (string, error) {
	if o.Mode != nil {
		return generation.NormalizeImageMode(o.Mode)
	}
	switch source.Origin {
	case OriginRaw:
		return "raw", nil
	case OriginManual:
		return "focus", nil
	default:
		return "scene", nil
	}
}

// AssetsTx lists the chat's finished pictures in the form of a gallery.
func AssetsTx(ctx context.Context, tx storage.Tx) ([]media.Asset, error) {
	all, err := queryImagesTx(ctx, tx, ` WHERE status = 'ready' ORDER BY position ASC, id ASC`)
	out := make([]media.Asset, 0, len(all))
	for _, img := range all {
		out = append(out, media.Asset{ID: img.ID, ShortID: img.ShortID, Tags: img.Tags, MIME: img.MIME, Revision: img.Revision})
	}
	return out, err
}

// SaveToGallery copies a chat picture and how it was made into the gallery of a
// character or universe card. A nil tags keeps those of the picture; avatar puts
// it first.
func (m *Manager) SaveToGallery(ctx context.Context, chatID, imageID, kind, entityID string, tags *[]string, avatar bool) (media.Asset, error) {
	if m.deps.Media == nil {
		return media.Asset{}, apperr.NotConfigured("media manager is not configured")
	}
	if err := m.deps.Store.Room(ctx); err != nil {
		return media.Asset{}, err
	}
	f, img, err := m.OpenBytes(ctx, chatID, imageID)
	if err != nil {
		return media.Asset{}, err
	}
	data, err := io.ReadAll(f)
	if err = errors.Join(err, f.Close()); err != nil {
		return media.Asset{}, err
	}
	if tags == nil {
		tags = &img.Tags
	}
	return m.deps.Media.AddGenerated(ctx, kind, entityID, data, *tags, "", media.Made{
		Prompt: img.Prompt, Negative: img.Negative, Width: img.Width, Height: img.Height, Seed: img.Seed,
		Steps: img.Steps, Cfg: img.Cfg, Provider: img.Provider, Model: img.Model,
	}, avatar)
}
