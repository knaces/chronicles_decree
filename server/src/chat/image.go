package chat

import (
	"context"
	"fmt"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/storage"
)

// ImageView is the JSON-facing image row.
type ImageView struct {
	ID         int64   `json:"id"`
	URL        string  `json:"url"`
	TS         int64   `json:"ts"`
	Position   float64 `json:"position"`
	AnchorTurn *int64  `json:"anchor_turn_id,omitempty"`
	Member     int64   `json:"member"`
	Status     string  `json:"status"`
	Origin     string  `json:"origin"`
	Prompt     string  `json:"prompt,omitempty"`
	Negative   string  `json:"negative,omitempty"`
	Focus      string  `json:"focus,omitempty"`
	FocusText  string  `json:"focus_text,omitempty"`
	Width      int     `json:"width,omitempty"`
	Height     int     `json:"height,omitempty"`
	Seed       int64   `json:"seed,omitempty"`
	// Steps/CFG are per-image generation overrides; 0 means the connection
	// default was used.
	Steps int     `json:"steps,omitempty"`
	CFG   float64 `json:"cfg,omitempty"`
	// VariantOf groups regenerated variants with their original image.
	VariantOf int64  `json:"variant_of,omitempty"`
	Provider  string `json:"provider,omitempty"`
	Model     string `json:"model,omitempty"`
	Error     string `json:"error,omitempty"`
	CreatedAt int64  `json:"created_at"`
	UpdatedAt int64  `json:"updated_at"`
}

func imageView(chatID int64, r storage.ImageRecord) ImageView {
	v := ImageView{
		ID: r.ID, TS: r.TS, Position: r.Position, AnchorTurn: r.AnchorTurnID,
		Member: r.Member, Status: r.Status, Origin: r.Origin,
		Prompt: r.Prompt, Negative: r.Negative, Focus: r.Focus, FocusText: r.FocusText,
		Width: r.Width, Height: r.Height, Seed: r.Seed,
		Steps: r.Steps, CFG: r.CFG, VariantOf: r.VariantOf,
		Provider: r.Provider, Model: r.Model, Error: r.Error,
		CreatedAt: r.CreatedAt, UpdatedAt: r.UpdatedAt,
	}
	if r.Path != "" {
		v.URL = fmt.Sprintf("/chats/%d/images/%d", chatID, r.ID)
	}
	return v
}

// ImagePromptRequest is a manual image request.
type ImagePromptRequest struct {
	Focus     string `json:"focus,omitempty"`
	FocusText string `json:"focus_text,omitempty"`
	Prompt    string `json:"prompt,omitempty"`
	// Mode "raw" skips history + the prompt-writing model and sends Prompt
	// directly to the image driver (`/image`). Empty uses the two-step path
	// (`/img`), where the text model writes the description.
	Mode      string `json:"mode,omitempty"`
	TurnID    *int64 `json:"turn_id,omitempty"`
	RequestID string `json:"request_id,omitempty"`
	// DraftKey is internal: a reply's regex image command records the draft
	// that produced it, and group commit re-anchors the image to the committed
	// turn. Never accepted from HTTP.
	DraftKey string `json:"-"`
}

// StartImage creates an image row and enqueues an image job.
func (m *Manager) StartImage(ctx context.Context, chatID int64, req ImagePromptRequest, origin string) (ImageView, *Job, error) {
	unlock := m.lockChat(chatID)
	defer unlock()
	mode := strings.TrimSpace(strings.ToLower(req.Mode))
	if mode != "" && mode != "raw" {
		return ImageView{}, nil, fmt.Errorf("%w: image mode %q must be raw", apperr.ErrValidation, req.Mode)
	}
	if mode == "raw" {
		origin = "manual-raw"
		if strings.TrimSpace(req.Prompt) == "" {
			return ImageView{}, nil, fmt.Errorf("%w: raw image prompt is required", apperr.ErrValidation)
		}
	}
	settings, err := m.EffectiveImageSettings(ctx, chatID)
	if err != nil {
		return ImageView{}, nil, err
	}
	if settings.ImageConnectionID < 1 {
		return ImageView{}, nil, fmt.Errorf("%w: image_connection is not configured", apperr.ErrNotConfigured)
	}
	if _, err := m.resolveImageGeneration(ctx, settings.ImageConnectionID); err != nil {
		return ImageView{}, nil, err
	}
	focus := strings.TrimSpace(req.Focus)
	if focus == "" {
		focus = settings.Focus
	}
	focusText := strings.TrimSpace(req.FocusText)
	if focusText == "" {
		focusText = settings.FocusText
	}
	var anchor *int64
	if req.TurnID != nil {
		anchor = req.TurnID
	} else if latest := m.latestAssistantTurn(ctx, chatID); latest != nil {
		anchor = &latest.ID
	}
	now := m.now().Unix()
	rec := storage.ImageRecord{
		TS: now, AnchorTurnID: anchor, Member: 0,
		Status: "queued", Origin: origin, Prompt: strings.TrimSpace(req.Prompt),
		Focus: focus, FocusText: focusText, DraftKey: strings.TrimSpace(req.DraftKey),
		PromptOverride: mode == "raw", CreatedAt: now, UpdatedAt: now,
	}
	id, err := m.store.CreateImage(ctx, chatID, rec)
	if err != nil {
		return ImageView{}, nil, err
	}
	// Read the inserted row back: position, status, and timestamps are assigned
	// inside the INSERT, so the local record still has position 0.
	stored, err := m.store.GetImage(ctx, chatID, id)
	if err != nil {
		_ = m.store.DeleteImage(ctx, chatID, id)
		return ImageView{}, nil, err
	}
	view := imageView(chatID, stored)
	job, err := m.jobs.submitImage(ctx, chatID, id, req.RequestID)
	if err != nil {
		_ = m.store.DeleteImage(ctx, chatID, id)
		return ImageView{}, nil, err
	}
	return view, job, nil
}

// ImageRegenerateRequest overrides one new variant of an existing image.
// Empty/zero fields inherit the source row; a nil seed lets the provider
// pick a new one (pass an explicit seed to reproduce a roll).
type ImageRegenerateRequest struct {
	Prompt    string  `json:"prompt,omitempty"`
	Negative  string  `json:"negative,omitempty"`
	Focus     string  `json:"focus,omitempty"`
	FocusText string  `json:"focus_text,omitempty"`
	Width     int     `json:"width,omitempty"`
	Height    int     `json:"height,omitempty"`
	Steps     int     `json:"steps,omitempty"`
	CFG       float64 `json:"cfg,omitempty"`
	Seed      *int64  `json:"seed,omitempty"`
	RequestID string  `json:"request_id,omitempty"`
}

// RegenerateImage queues a variant of an existing image (or retries a failed
// one) with optional generator overrides. The source row is untouched.
func (m *Manager) RegenerateImage(ctx context.Context, chatID, imageID int64, req ImageRegenerateRequest) (ImageView, *Job, error) {
	unlock := m.lockChat(chatID)
	defer unlock()
	source, err := m.store.GetImage(ctx, chatID, imageID)
	if err != nil {
		return ImageView{}, nil, err
	}
	settings, err := m.EffectiveImageSettings(ctx, chatID)
	if err != nil {
		return ImageView{}, nil, err
	}
	if settings.ImageConnectionID < 1 {
		return ImageView{}, nil, fmt.Errorf("%w: image_connection is not configured", apperr.ErrNotConfigured)
	}
	if _, err := m.resolveImageGeneration(ctx, settings.ImageConnectionID); err != nil {
		return ImageView{}, nil, err
	}
	prompt := strings.TrimSpace(req.Prompt)
	override := prompt != ""
	if prompt == "" {
		prompt = strings.TrimSpace(source.Prompt)
		// A retry of an overridden image keeps the override.
		override = source.PromptOverride
	}
	if source.Origin == "manual-raw" && prompt == "" {
		return ImageView{}, nil, fmt.Errorf("%w: raw image prompt is required", apperr.ErrValidation)
	}
	negative := strings.TrimSpace(req.Negative)
	if negative == "" {
		negative = source.Negative
	}
	focus := strings.TrimSpace(req.Focus)
	if focus == "" {
		focus = source.Focus
	}
	focusText := strings.TrimSpace(req.FocusText)
	if focusText == "" {
		focusText = source.FocusText
	}
	width, height := req.Width, req.Height
	if width <= 0 {
		width = source.Width
	}
	if height <= 0 {
		height = source.Height
	}
	steps := req.Steps
	if steps <= 0 {
		steps = source.Steps
	}
	cfg := req.CFG
	if cfg <= 0 {
		cfg = source.CFG
	}
	var seed int64
	if req.Seed != nil {
		seed = *req.Seed
	}
	root := source.ID
	if source.VariantOf > 0 {
		root = source.VariantOf
	}
	origin := source.Origin
	if origin == "" {
		origin = "manual"
	}
	now := m.now().Unix()
	rec := storage.ImageRecord{
		TS: now, AnchorTurnID: source.AnchorTurnID, Member: 0,
		Status: "queued", Origin: origin, Prompt: prompt, Negative: negative,
		Focus: focus, FocusText: focusText, Width: width, Height: height,
		Steps: steps, CFG: cfg, Seed: seed, VariantOf: root,
		PromptOverride: override,
		CreatedAt:      now, UpdatedAt: now,
	}
	id, err := m.store.CreateImage(ctx, chatID, rec)
	if err != nil {
		return ImageView{}, nil, err
	}
	// Read the inserted row back: position, status, and timestamps are assigned
	// inside the INSERT, so the local record still has position 0.
	stored, err := m.store.GetImage(ctx, chatID, id)
	if err != nil {
		_ = m.store.DeleteImage(ctx, chatID, id)
		return ImageView{}, nil, err
	}
	view := imageView(chatID, stored)
	job, err := m.jobs.submitImage(ctx, chatID, id, req.RequestID)
	if err != nil {
		_ = m.store.DeleteImage(ctx, chatID, id)
		return ImageView{}, nil, err
	}
	return view, job, nil
}

// ListImages returns images for display.
func (m *Manager) ListImages(ctx context.Context, chatID int64, turnID *int64) ([]ImageView, error) {
	recs, err := m.store.ListImages(ctx, chatID, turnID)
	if err != nil {
		return nil, err
	}
	return m.imageViews(chatID, recs), nil
}

// ListImagesWindow returns one image pull window for the media UI.
func (m *Manager) ListImagesWindow(ctx context.Context, chatID int64, q storage.ImageWindowQuery) (storage.ImageWindow, []ImageView, error) {
	win, err := m.store.ListImagesWindow(ctx, chatID, q)
	if err != nil {
		return storage.ImageWindow{}, nil, err
	}
	return win, m.imageViews(chatID, win.Images), nil
}

func (m *Manager) imageViews(chatID int64, recs []storage.ImageRecord) []ImageView {
	out := make([]ImageView, 0, len(recs))
	for _, r := range recs {
		out = append(out, imageView(chatID, r))
	}
	return out
}

// GetImageView returns one image.
func (m *Manager) GetImageView(ctx context.Context, chatID, imageID int64) (ImageView, error) {
	r, err := m.store.GetImage(ctx, chatID, imageID)
	if err != nil {
		return ImageView{}, err
	}
	return imageView(chatID, r), nil
}

// DeleteImage removes the row and asset.
func (m *Manager) DeleteImage(ctx context.Context, chatID, imageID int64) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	return m.deleteImageLocked(ctx, chatID, imageID)
}

// deleteImageLocked removes the row and file; the caller holds the chat lock.
func (m *Manager) deleteImageLocked(ctx context.Context, chatID, imageID int64) error {
	r, err := m.store.GetImage(ctx, chatID, imageID)
	if err != nil {
		return err
	}
	if r.Path != "" {
		_ = m.media.Delete(r.Path)
	}
	return m.store.DeleteImage(ctx, chatID, imageID)
}

// ImageAssetPath returns the absolute asset path for serving. The path
// must stay inside the data directory (defense-in-depth against a
// corrupted row).
func (m *Manager) ImageAssetPath(ctx context.Context, chatID, imageID int64) (string, string, error) {
	rec, err := m.store.GetImage(ctx, chatID, imageID)
	if err != nil {
		return "", "", err
	}
	if rec.Path == "" {
		return "", "", fmt.Errorf("chat: image %d has no asset: %w", imageID, storage.ErrNotFound)
	}
	abs, err := m.media.Abs(rec.Path)
	if err != nil {
		return "", "", fmt.Errorf("chat: image %d: %w", imageID, storage.ErrNotFound)
	}
	return abs, rec.MIME, nil
}
