// Package images owns chat_image rows, the chat-image position source,
// image generation/regeneration execution, entity image generation, chat
// branch/delete media hooks, and interrupted-image recovery. It is the sole
// writer of chat_image; rows are reached only through held chat sessions.
package images

import (
	"context"
	"io"
	"log/slog"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

// Row status vocabulary for chat_image.status.
const (
	StatusQueued     = "queued"
	StatusGenerating = "generating"
	StatusReady      = "ready"
	StatusError      = "error"
	StatusCancelled  = "cancelled"
)

// Row origin vocabulary for chat_image.origin.
const (
	OriginManual = "manual"
	OriginRaw    = "raw"
	OriginScene  = "scene"
)

// Image mirrors one chat_image row. Field names use the same snake_case JSON
// tags as the chat image DTO; StoragePath stays server-internal (never
// serialized into artifact events or API DTOs) and is retained for Go-side
// bytes routes and media hooks.
type Image struct {
	ID string `json:"id"`
	// ShortID and Tags are what commands and people call the picture, as in a
	// gallery (media.Asset).
	ShortID      string   `json:"short_id"`
	Tags         []string `json:"tags"`
	Position     int64    `json:"position"`
	AnchorTurnID *string  `json:"anchor_turn_id"`
	VariantOf    string   `json:"variant_of"`
	Status       string   `json:"status"`
	Origin       string   `json:"origin"`
	ReplyRowID   string   `json:"reply_row_id,omitempty"` // set on an automatic picture: the reply it was made for
	Background   bool     `json:"background,omitempty"`   // made to stand behind the chat, not in it
	Removed      bool     `json:"removed,omitempty"`      // its turn or reply version is gone; only the chat's gallery has it
	Prompt       string   `json:"prompt"`
	Negative     string   `json:"negative"`
	Focus        string   `json:"focus"`
	Width        int      `json:"width"`
	Height       int      `json:"height"`
	// FileWidth and FileHeight are the size of the picture that came back, which
	// need not be the one asked for (Width, Height); 0 while there is none.
	FileWidth   int     `json:"file_width,omitempty"`
	FileHeight  int     `json:"file_height,omitempty"`
	Seed        int64   `json:"seed"`
	Steps       int     `json:"steps"`
	Cfg         float64 `json:"cfg"`
	Provider    string  `json:"provider"`
	Model       string  `json:"model"`
	StoragePath string  `json:"-"`
	// WithoutAvatars are the avatars the user took out of this picture; making
	// it again leaves them out too.
	WithoutAvatars []string `json:"-"`
	MIME           string   `json:"mime"`
	Error          string   `json:"error"`
	CreatedAt      int64    `json:"created_at"`
	UpdatedAt      int64    `json:"updated_at"`
	Revision       int64    `json:"revision"`
}

// ImageSettings is the effective image configuration for one chat or profile.
type ImageSettings struct {
	ConnectionID string
	AutoEvery    int // a picture after every N main replies; 0 = off
	AutoLimit    AutoLimit
	// SceneBackgrounds lets a reply have a background made for its place.
	SceneBackgrounds bool
	MaxTokens        int
	MaxTurns         int
	Width            int
	Height           int
	Steps            int
	Cfg              float64
}

// ImagePromptPieces are the profile-owned image prompt pieces.
type ImagePromptPieces struct {
	Style       string
	TextgenPre  string
	TextgenPost string
	// Background is what a picture to stand behind the chat shows.
	Background string
}

// ImageStyleLayers are the style bias layers below target connection: the
// profile image style, active scenario image_style, and chat sparse override.
type ImageStyleLayers struct {
	Profile      string
	Scenario     string
	ChatOverride string
}

// SettingsProvider resolves effective profile + chat sparse image settings,
// profile prompt pieces, the image-text capability connection, and style bias
// layers. chatID "" requests profile-only values for entity image generation.
type SettingsProvider interface {
	EffectiveImageSettings(ctx context.Context, chatID string) (ImageSettings, error)
	PromptPieces(ctx context.Context) (ImagePromptPieces, error)
	ImageTextConnectionID(ctx context.Context, chatID string) (string, error)
	StyleLayers(ctx context.Context, chatID string) (ImageStyleLayers, error)
}

// EntityDetails is the deterministic prompt input for one entity. Its tags,
// creator and version are metadata and never part of a prompt.
type EntityDetails struct {
	Name        string
	Description string
	// World marks a universe card; anything else is one character.
	World bool
	// Setting is where a universe's first scenario takes place, and Style that
	// scenario's picture style, which goes before the profile's as in a chat.
	Setting string
	Style   string
	// Appearance is a character's own look; it replaces Description.
	Appearance string
	// Cast is a universe's characters; a picture gets those its prompt names.
	Cast []CharacterLook
}

func (d EntityDetails) look() CharacterLook {
	return SheetLook(d.Name, scroll.CharacterSheet{Appearance: d.Appearance})
}

// Deps are the injected managers and closures for an images Manager.
type Deps struct {
	DB    *storage.DB
	Chat  *chat.Manager
	Chats *chat.Store
	Store *media.Store
	Media *media.Manager

	// ReferenceLimit is how many avatars a picture of a connection may take
	// along, 0 while it does not send them.
	ReferenceLimit func(ctx context.Context, connectionID string) (int, error)
	// MadeToday is the count and the daily maximum of an image connection.
	MadeToday     func(ctx context.Context, connectionID string) (count, limit int, err error)
	GenerateImage func(ctx context.Context, req provider.GenerateImageRequest) (provider.GenerateImageResult, error)
	GenerateText  func(ctx context.Context, req provider.OpenChatRequest) (provider.ChatResult, error)
	// ShareReplyPrompt reports whether a prompt built on the last reply's costs
	// less than a separate one of separateTokens (nil never shares).
	ShareReplyPrompt func(conn provider.ConnectionSnapshot, scrollConn scroll.ConnectionSnapshot, shared scroll.ImageOnReply, separateTokens int) bool

	ResolveConnection func(ctx context.Context, connectionID string) (provider.ConnectionSnapshot, error)
	ScrollConnection  func(ctx context.Context, connectionID string) (scroll.ConnectionSnapshot, error)

	Scroll       *scroll.ScrollEngine
	PromptSource scroll.PromptSource
	Settings     SettingsProvider
	// PendingImages lists the image requests of a chat that wait or run. A request
	// gets its row (of the same id) a moment after it starts, so read these before
	// the rows: one without a row is still to come, one with a row is what it says.
	PendingImages func(ctx context.Context, chatID string) ([]generation.ImagePayload, error)
	EntityInfo    func(ctx context.Context, kind, id string) (EntityDetails, error)
	Clock         func() time.Time
	// Logger records cleanup failures that must not be silently dropped
	// (nil discards).
	Logger *slog.Logger
}

// Manager owns all chat_image writes and the image executor.
type Manager struct {
	deps   Deps
	clock  func() time.Time
	logger *slog.Logger
}

// NewManager builds an images Manager over the injected dependencies.
func NewManager(deps Deps) (*Manager, error) {
	clock := deps.Clock
	if clock == nil {
		clock = time.Now
	}
	logger := deps.Logger
	if logger == nil {
		logger = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	return &Manager{deps: deps, clock: clock, logger: logger}, nil
}

func (m *Manager) nowMs() int64 { return m.clock().UnixMilli() }

func originForMode(mode string) string {
	switch mode {
	case "raw":
		return OriginRaw
	case "scene":
		return OriginScene
	default:
		return OriginManual
	}
}

func errorCodeMessage(err error) (string, string) {
	if err == nil {
		return "", ""
	}
	if ae, ok := apperr.From(err); ok {
		msg := ae.Message
		if msg == "" {
			msg = ae.Error()
		}
		return string(ae.Code), msg
	}
	return string(apperr.CodeInternal), err.Error()
}

func anchorValue(anchor *string) any {
	if anchor == nil {
		return nil
	}
	return *anchor
}

func copyAnchor(anchor *string) *string {
	if anchor == nil {
		return nil
	}
	v := *anchor
	return &v
}

func cancelErr(ctx context.Context) error {
	if ctx != nil {
		if err := ctx.Err(); err != nil {
			return err
		}
	}
	return context.Canceled
}

var _ generation.Executor = (*Manager)(nil)
