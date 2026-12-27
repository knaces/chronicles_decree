package generation

import (
	"encoding/json"
	"regexp"
	"strings"

	"chronicles-decree/server/internal/apperr"
)

// ImagePayload is the shared chat image and entity image action payload
// schema. Admission, image validation, target-lock resolution, and execution
// all decode through this owner.
type ImagePayload struct {
	Mode         *string `json:"mode"`
	Prompt       string  `json:"prompt"`
	Negative     string  `json:"negative"`
	Focus        string  `json:"focus"`
	Width        int     `json:"width"`
	Height       int     `json:"height"`
	Seed         int64   `json:"seed"`
	Steps        int     `json:"steps"`
	Cfg          float64 `json:"cfg"`
	ConnectionID string  `json:"connection_id"`
	AnchorTurnID string  `json:"anchor_turn_id"`
	VariantOf    string  `json:"variant_of"`
	// ReplyRowID marks an automatic picture and names the reply it shows.
	// ID is the picture's id, by which that reply already refers to it.
	ReplyRowID string `json:"reply_row_id,omitempty"`
	// WithoutAvatars are the avatars ("kind:id") left out of this picture where
	// the connection sends them along.
	WithoutAvatars []string `json:"without_avatars,omitempty"`
	ID             string   `json:"id,omitempty"`
	// Tags are kept with the picture; one in a gallery also gets "generated".
	Tags []string `json:"tags,omitempty"`
	// Background marks a picture to stand behind the chat; Tags name its place.
	Background bool                    `json:"background,omitempty"`
	Snapshot   *ImageAdmissionSnapshot `json:"snapshot,omitempty"`
}

// ImageRegeneratePayload is the chat image.regenerate action payload.
type ImageRegeneratePayload struct {
	ImageID   string         `json:"image_id"`
	Overrides map[string]any `json:"overrides"`
	// InPlace replaces the picture of the named row instead of adding a variant.
	InPlace  bool                    `json:"in_place,omitempty"`
	Snapshot *ImageAdmissionSnapshot `json:"snapshot,omitempty"`
}

// ImageAdmissionSnapshot is the effective image configuration resolved once at
// admission and persisted on the image action/job so execution never re-reads
// later profile or chat edits.
type ImageAdmissionSnapshot struct {
	ConnectionID        string  `json:"connection_id"`
	MaxTokens           int     `json:"max_tokens"`
	MaxTurns            int     `json:"max_turns"`
	Width               int     `json:"width"`
	Height              int     `json:"height"`
	Steps               int     `json:"steps"`
	Cfg                 float64 `json:"cfg"`
	Style               string  `json:"style,omitempty"`
	TextgenConnectionID string  `json:"textgen_connection_id,omitempty"`
	PromptPre           string  `json:"prompt_pre,omitempty"`
	PromptPost          string  `json:"prompt_post,omitempty"`
	// Focus replaces the chat's focus, for a background.
	Focus string `json:"focus,omitempty"`
}

// ImageOverrides is the validated override set for image.regenerate.
type ImageOverrides struct {
	Mode         *string  `json:"mode"`
	Prompt       *string  `json:"prompt"`
	Negative     *string  `json:"negative"`
	Focus        *string  `json:"focus"`
	Width        *int     `json:"width"`
	Height       *int     `json:"height"`
	Seed         *int64   `json:"seed"`
	Steps        *int     `json:"steps"`
	Cfg          *float64 `json:"cfg"`
	ConnectionID *string  `json:"connection_id"`
	AnchorTurnID *string  `json:"anchor_turn_id"`
}

func isImageMode(mode string) bool {
	switch mode {
	case "scene", "focus", "raw":
		return true
	}
	return false
}

// NormalizeImageMode trims and validates an image mode; nil defaults to scene.
func NormalizeImageMode(mode *string) (string, error) {
	if mode == nil {
		return "scene", nil
	}
	m := strings.TrimSpace(*mode)
	if !isImageMode(m) {
		return "", apperr.Validation("invalid action payload", "mode must be scene, focus, or raw")
	}
	return m, nil
}

// Validate enforces the shared image payload ranges and raw-mode prompt rule.
func (p ImagePayload) Validate() error {
	mode, err := NormalizeImageMode(p.Mode)
	if err != nil {
		return err
	}
	if p.Width < 0 {
		return apperr.Validation("invalid action payload", "width must be non-negative")
	}
	if p.Height < 0 {
		return apperr.Validation("invalid action payload", "height must be non-negative")
	}
	if p.Seed < 0 {
		return apperr.Validation("invalid action payload", "seed must be non-negative")
	}
	if p.Steps < 0 {
		return apperr.Validation("invalid action payload", "steps must be non-negative")
	}
	if p.Cfg < 0 {
		return apperr.Validation("invalid action payload", "cfg must be non-negative")
	}
	if mode == "raw" && strings.TrimSpace(p.Prompt) == "" {
		return apperr.Validation("invalid action payload", "raw mode requires a prompt")
	}
	for _, avatar := range p.WithoutAvatars {
		if kind, id, ok := strings.Cut(avatar, ":"); !ok || kind == "" || id == "" || strings.ContainsAny(avatar, " \t\r\n") {
			return apperr.Validation("invalid action payload", `without_avatars entries must be "kind:id"`)
		}
	}
	if p.ReplyRowID != "" && p.ID == "" || p.ID != "" && p.ReplyRowID == "" && !p.Background || p.ID != "" && !imageIDPattern.MatchString(p.ID) {
		return apperr.Validation("invalid action payload", "id and reply_row_id belong together")
	}
	return nil
}

var imageIDPattern = regexp.MustCompile(`^[0-9a-f]{32}$`)

// DecodeImagePayload decodes and validates an image payload map.
func DecodeImagePayload(payload map[string]any) (ImagePayload, error) {
	raw, err := encodePayloadMap(payload)
	if err != nil {
		return ImagePayload{}, err
	}
	return DecodeImagePayloadJSON(raw)
}

// DecodeImagePayloadJSON decodes and validates a canonical image payload.
func DecodeImagePayloadJSON(canonical []byte) (ImagePayload, error) {
	var p ImagePayload
	if err := decodeStrict(canonical, &p); err != nil {
		return ImagePayload{}, err
	}
	if err := p.Validate(); err != nil {
		return ImagePayload{}, err
	}
	return p, nil
}

// DecodeImageRegeneratePayload decodes and validates an image.regenerate map.
func DecodeImageRegeneratePayload(payload map[string]any) (ImageRegeneratePayload, ImageOverrides, error) {
	raw, err := encodePayloadMap(payload)
	if err != nil {
		return ImageRegeneratePayload{}, ImageOverrides{}, err
	}
	return DecodeImageRegeneratePayloadJSON(raw)
}

// DecodeImageRegeneratePayloadJSON decodes and validates a canonical
// image.regenerate payload plus its overrides.
func DecodeImageRegeneratePayloadJSON(canonical []byte) (ImageRegeneratePayload, ImageOverrides, error) {
	var p ImageRegeneratePayload
	if err := decodeStrict(canonical, &p); err != nil {
		return ImageRegeneratePayload{}, ImageOverrides{}, err
	}
	if strings.TrimSpace(p.ImageID) == "" {
		return ImageRegeneratePayload{}, ImageOverrides{}, apperr.Validation("invalid action payload", "image_id is required")
	}
	ov, err := DecodeImageOverrides(p.Overrides)
	if err != nil {
		return ImageRegeneratePayload{}, ImageOverrides{}, err
	}
	if p.InPlace && ov.AnchorTurnID != nil {
		return ImageRegeneratePayload{}, ImageOverrides{}, apperr.Validation("invalid action payload", "an in_place regenerate keeps the anchor; overrides.anchor_turn_id is not allowed")
	}
	return p, ov, nil
}

// DecodeImageOverrides validates the override set: no null values, no unknown
// fields, non-negative numeric ranges, and normalized mode.
func DecodeImageOverrides(raw map[string]any) (ImageOverrides, error) {
	if len(raw) == 0 {
		return ImageOverrides{}, nil
	}
	for key, value := range raw {
		if value == nil {
			return ImageOverrides{}, apperr.Validation("invalid action payload", "overrides."+key+" must not be null")
		}
	}
	data, err := encodePayloadMap(raw)
	if err != nil {
		return ImageOverrides{}, err
	}
	var out ImageOverrides
	if err := decodeStrict(data, &out); err != nil {
		return ImageOverrides{}, err
	}
	if out.Mode != nil {
		if _, err := NormalizeImageMode(out.Mode); err != nil {
			return ImageOverrides{}, err
		}
	}
	if out.Width != nil && *out.Width < 0 {
		return ImageOverrides{}, apperr.Validation("invalid action payload", "overrides.width must be non-negative")
	}
	if out.Height != nil && *out.Height < 0 {
		return ImageOverrides{}, apperr.Validation("invalid action payload", "overrides.height must be non-negative")
	}
	if out.Seed != nil && *out.Seed < 0 {
		return ImageOverrides{}, apperr.Validation("invalid action payload", "overrides.seed must be non-negative")
	}
	if out.Steps != nil && *out.Steps < 0 {
		return ImageOverrides{}, apperr.Validation("invalid action payload", "overrides.steps must be non-negative")
	}
	if out.Cfg != nil && *out.Cfg < 0 {
		return ImageOverrides{}, apperr.Validation("invalid action payload", "overrides.cfg must be non-negative")
	}
	return out, nil
}

func encodePayloadMap(payload map[string]any) ([]byte, error) {
	if payload == nil {
		payload = map[string]any{}
	}
	data, err := json.Marshal(payload)
	if err != nil {
		return nil, apperr.Validation("invalid action payload", err.Error())
	}
	return data, nil
}
