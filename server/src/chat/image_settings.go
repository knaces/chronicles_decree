// Image settings: defaults, sparse patches, and connection validation.
package chat

import (
	"context"
	"encoding/json"
	"strings"

	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/user"
)

// Defaults for image prompt generation.
const (
	defaultImageTextgenPre  = "Describe the current scene as a concise visual image prompt. Focus on subject, environment, lighting, composition, and mood."
	defaultImageTextgenPost = "Return only the image prompt, without explanations or markdown."
	defaultImagePrompt      = "{{prompt}}"
)

// Native multimodal generation has no textgen stage: the provider returns
// pixels, so the built-in prompt-writing defaults are replaced by a direct
// image instruction. Style, scenario, focus, and history still apply.
const (
	nativeImagePre       = "You generate images. Depict the request as a single image, focusing on subject, environment, lighting, composition, and mood."
	nativeImageDirective = "Generate the image now. Return the image directly, without commentary."
)

// ImageAutoSettings controls automatic image generation.
type ImageAutoSettings struct {
	Enabled     bool    `json:"enabled"`
	EveryN      int     `json:"every_n"`
	Probability float64 `json:"probability"`
	Source      string  `json:"source"` // universe | any (reserved)
	Regex       string  `json:"regex"`
}

// ImageSettings is the effective image configuration.
type ImageSettings struct {
	Auto                ImageAutoSettings `json:"auto"`
	ImageConnectionID   int64             `json:"image_connection"`
	ImageTextConnection int64             `json:"image_text_connection"`
	Style               string            `json:"image_style"`
	Focus               string            `json:"focus"`
	FocusText           string            `json:"focus_text"`
	MaxTokens           int               `json:"max_tokens"`
	MaxTurns            int               `json:"max_turns"`
	TextgenPre          string            `json:"image_textgen_pre"`
	TextgenPost         string            `json:"image_textgen_post"`
	Width               int               `json:"image_width"`
	Height              int               `json:"image_height"`
	Steps               int               `json:"image_steps"`
	CFG                 float64           `json:"image_cfg"`
	Prompt              string            `json:"image_prompt"`
	Negative            string            `json:"image_negativeprompt"`
}

// ImageSettingsPatch is a sparse override.
type ImageSettingsPatch struct {
	Enabled             *bool    `json:"enabled,omitempty"`
	EveryN              *int     `json:"every_n,omitempty"`
	Probability         *float64 `json:"probability,omitempty"`
	Source              *string  `json:"source,omitempty"`
	Regex               *string  `json:"regex,omitempty"`
	ImageConnectionID   *int64   `json:"image_connection,omitempty"`
	ImageTextConnection *int64   `json:"image_text_connection,omitempty"`
	Style               *string  `json:"image_style,omitempty"`
	Focus               *string  `json:"focus,omitempty"`
	FocusText           *string  `json:"focus_text,omitempty"`
	MaxTokens           *int     `json:"max_tokens,omitempty"`
	MaxTurns            *int     `json:"max_turns,omitempty"`
	TextgenPre          *string  `json:"image_textgen_pre,omitempty"`
	TextgenPost         *string  `json:"image_textgen_post,omitempty"`
	Width               *int     `json:"image_width,omitempty"`
	Height              *int     `json:"image_height,omitempty"`
	Steps               *int     `json:"image_steps,omitempty"`
	CFG                 *float64 `json:"image_cfg,omitempty"`
	Prompt              *string  `json:"image_prompt,omitempty"`
	Negative            *string  `json:"image_negativeprompt,omitempty"`
	// Clear names override keys that should return to the inherited
	// value. It is consumed while merging the stored patch and is never
	// persisted as an override key.
	Clear []string `json:"clear,omitempty"`
}

func defaultImageSettings() ImageSettings {
	return ImageSettings{
		Auto:       ImageAutoSettings{Enabled: false, EveryN: 1, Probability: 1, Source: "universe"},
		Focus:      "freefocus",
		MaxTokens:  4000,
		MaxTurns:   8,
		TextgenPre: defaultImageTextgenPre, TextgenPost: defaultImageTextgenPost,
		Width: 1024, Height: 1024, Steps: 28, CFG: 6.5,
		Prompt: defaultImagePrompt,
	}
}

func (s ImageSettings) apply(p *ImageSettingsPatch) ImageSettings {
	if p == nil {
		return s
	}
	if p.Enabled != nil {
		s.Auto.Enabled = *p.Enabled
	}
	if p.EveryN != nil && *p.EveryN > 0 {
		s.Auto.EveryN = *p.EveryN
	}
	if p.Probability != nil && *p.Probability >= 0 && *p.Probability <= 1 {
		s.Auto.Probability = *p.Probability
	}
	if p.Source != nil && *p.Source != "" {
		s.Auto.Source = *p.Source
	}
	if p.Regex != nil {
		s.Auto.Regex = *p.Regex
	}
	// A present zero is an explicit "none" override. Omitting the key is
	// how a caller inherits the lower layer.
	if p.ImageConnectionID != nil && *p.ImageConnectionID >= 0 {
		s.ImageConnectionID = *p.ImageConnectionID
	}
	if p.ImageTextConnection != nil && *p.ImageTextConnection >= 0 {
		s.ImageTextConnection = *p.ImageTextConnection
	}
	if p.Style != nil && strings.TrimSpace(*p.Style) != "" {
		s.Style = *p.Style
	}
	if p.Focus != nil && *p.Focus != "" {
		s.Focus = *p.Focus
	}
	if p.FocusText != nil {
		s.FocusText = *p.FocusText
	}
	if p.MaxTokens != nil && *p.MaxTokens > 0 {
		s.MaxTokens = *p.MaxTokens
	}
	if p.MaxTurns != nil && *p.MaxTurns > 0 {
		s.MaxTurns = *p.MaxTurns
	}
	if p.TextgenPre != nil && strings.TrimSpace(*p.TextgenPre) != "" {
		s.TextgenPre = *p.TextgenPre
	}
	if p.TextgenPost != nil && strings.TrimSpace(*p.TextgenPost) != "" {
		s.TextgenPost = *p.TextgenPost
	}
	if p.Width != nil && *p.Width > 0 {
		s.Width = *p.Width
	}
	if p.Height != nil && *p.Height > 0 {
		s.Height = *p.Height
	}
	if p.Steps != nil && *p.Steps > 0 {
		s.Steps = *p.Steps
	}
	if p.CFG != nil && *p.CFG > 0 {
		s.CFG = *p.CFG
	}
	if p.Prompt != nil && strings.TrimSpace(*p.Prompt) != "" {
		s.Prompt = *p.Prompt
	}
	if p.Negative != nil {
		s.Negative = *p.Negative
	}
	return s
}

// imageSettingsLayer is the layered image setting. The middle layers are
// domain-specific: the active scenario's style and the image target
// connection's model defaults.
var imageSettingsLayer = settingsLayer[ImageSettings, ImageSettingsPatch]{
	profileKey: "image",
	chatKey:    chatsettings.Image,
	defaults:   func(*Manager) ImageSettings { return defaultImageSettings() },
	apply:      func(s ImageSettings, p *ImageSettingsPatch) ImageSettings { return s.apply(p) },
	customize: func(ctx context.Context, m *Manager, settings map[string]string, _ *user.Profile, v ImageSettings) ImageSettings {
		if m.universes != nil {
			if card, ok := m.universes.Get(settings[SettingUniverse]); ok {
				// Style is scenario-scoped: switching the active scenario
				// switches the bias. No scenario (or an empty style) leaves
				// the profile value in place.
				if sc, ok := card.Scenario(settings[SettingScenario]); ok && strings.TrimSpace(sc.ImageStyle) != "" {
					v.Style = sc.ImageStyle
				}
			}
		}
		// Image target connection supplies model-specific defaults.
		if v.ImageConnectionID > 0 && m.apis != nil {
			if conn, err := m.apis.GetConnection(ctx, v.ImageConnectionID); err == nil && conn.Config != nil {
				if strings.TrimSpace(conn.Config.ImageTextgenPre) != "" {
					v.TextgenPre = conn.Config.ImageTextgenPre
				}
				if strings.TrimSpace(conn.Config.ImageTextgenPost) != "" {
					v.TextgenPost = conn.Config.ImageTextgenPost
				}
				if conn.Config.ImageWidth > 0 {
					v.Width = conn.Config.ImageWidth
				}
				if conn.Config.ImageHeight > 0 {
					v.Height = conn.Config.ImageHeight
				}
				if conn.Config.ImageSteps > 0 {
					v.Steps = conn.Config.ImageSteps
				}
				if conn.Config.ImageCFG > 0 {
					v.CFG = conn.Config.ImageCFG
				}
				if strings.TrimSpace(conn.Config.ImagePrompt) != "" {
					v.Prompt = conn.Config.ImagePrompt
				}
				if strings.TrimSpace(conn.Config.ImageNegative) != "" {
					v.Negative = conn.Config.ImageNegative
				}
			}
		}
		return v
	},
}

// EffectiveImageSettings resolves defaults <- user <- universe style <-
// image target connection <- chat override.
func (m *Manager) EffectiveImageSettings(ctx context.Context, chatID int64) (ImageSettings, error) {
	_, effective, err := imageSettingsLayer.resolve(ctx, m, chatID)
	return effective, err
}

// imageSettingsLayers returns the inherited image settings (everything
// before the chat override) and the effective settings.
func (m *Manager) imageSettingsLayers(ctx context.Context, settings map[string]string) (ImageSettings, ImageSettings, error) {
	inherited, effective := imageSettingsLayer.layers(ctx, m, settings)
	return inherited, effective, nil
}

// ParseImageSettingsPatch decodes a stored override.
func ParseImageSettingsPatch(raw string) *ImageSettingsPatch {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var p ImageSettingsPatch
	if json.Unmarshal([]byte(raw), &p) != nil {
		return nil
	}
	return &p
}

// UpdateImageSettings validates and merges a chat image override into
// the stored patch (partial updates keep earlier fields).
func (m *Manager) UpdateImageSettings(ctx context.Context, chatID int64, patch *ImageSettingsPatch) error {
	if patch == nil {
		return nil
	}
	unlock := m.lockChat(chatID)
	defer unlock()
	raw, err := m.buildImageSettingsPatch(ctx, chatID, patch)
	if err != nil {
		return err
	}
	return m.store.SetUniverseSetting(ctx, chatID, SettingImage, raw)
}

// buildImageSettingsPatch validates and merges an image patch against
// the stored override, returning the JSON to persist. The caller holds
// the chat mutation lock when a write follows.
func (m *Manager) buildImageSettingsPatch(ctx context.Context, chatID int64, patch *ImageSettingsPatch) (string, error) {
	if patch == nil {
		return "", nil
	}
	if patch.ImageConnectionID != nil && *patch.ImageConnectionID > 0 {
		if err := m.validateImageConnection(ctx, *patch.ImageConnectionID); err != nil {
			return "", err
		}
	}
	if patch.ImageTextConnection != nil && *patch.ImageTextConnection > 0 {
		if err := m.validateImageTextConnection(ctx, *patch.ImageTextConnection); err != nil {
			return "", err
		}
	}
	return imageSettingsLayer.storePatch(ctx, m, chatID, patch, patch.Clear)
}

func (m *Manager) validateImageConnection(ctx context.Context, connID int64) error {
	return m.validateConnection(ctx, connID, useImage)
}

func (m *Manager) validateImageTextConnection(ctx context.Context, connID int64) error {
	return m.validateConnection(ctx, connID, useImageText)
}
