// History settings: profile defaults, sparse chat overrides, and
// effective pull windows for the chat UI.
package chat

import (
	"context"
	"encoding/json"
	"fmt"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chatsettings"
)

// SettingHistory stores the sparse chat-level history override.
const SettingHistory = chatsettings.History

const (
	historyMainTurnsMin   = 50
	historyMainTurnsMax   = 500
	historyOlderTurnsMin  = 25
	historyOlderTurnsMax  = 500
	historyMainImagesMin  = 10
	historyMainImagesMax  = 200
	historyOlderImagesMin = 10
	historyOlderImagesMax = 200
)

// HistorySettings is one effective pull configuration.
type HistorySettings struct {
	MainTurns     int    `json:"main_turns"`
	OlderTurns    int    `json:"older_turns"`
	MainImages    int    `json:"main_images"`
	OlderImages   int    `json:"older_images"`
	DefaultFilter string `json:"default_filter"`
}

// HistorySettingsPatch is a sparse override.
type HistorySettingsPatch struct {
	MainTurns     *int     `json:"main_turns,omitempty"`
	OlderTurns    *int     `json:"older_turns,omitempty"`
	MainImages    *int     `json:"main_images,omitempty"`
	OlderImages   *int     `json:"older_images,omitempty"`
	DefaultFilter string   `json:"default_filter,omitempty"`
	Clear         []string `json:"clear,omitempty"`
}

func defaultHistorySettings() HistorySettings {
	return HistorySettings{
		MainTurns: 200, OlderTurns: 100, MainImages: 50, OlderImages: 50,
		DefaultFilter: "all",
	}
}

func clampInt(value, min, max int) int {
	if value < min {
		return min
	}
	if value > max {
		return max
	}
	return value
}

func validHistoryFilter(value string) bool {
	switch value {
	case "all", "user", "assistant", "party", "universe":
		return true
	default:
		return false
	}
}

func (s HistorySettings) apply(p *HistorySettingsPatch) HistorySettings {
	if p == nil {
		return s
	}
	if p.MainTurns != nil {
		s.MainTurns = clampInt(*p.MainTurns, historyMainTurnsMin, historyMainTurnsMax)
	}
	if p.OlderTurns != nil {
		s.OlderTurns = clampInt(*p.OlderTurns, historyOlderTurnsMin, historyOlderTurnsMax)
	}
	if p.MainImages != nil {
		s.MainImages = clampInt(*p.MainImages, historyMainImagesMin, historyMainImagesMax)
	}
	if p.OlderImages != nil {
		s.OlderImages = clampInt(*p.OlderImages, historyOlderImagesMin, historyOlderImagesMax)
	}
	if p.DefaultFilter != "" && validHistoryFilter(p.DefaultFilter) {
		s.DefaultFilter = p.DefaultFilter
	}
	return s
}

// historySettingsLayer is the layered defaults -> profile -> chat setting.
var historySettingsLayer = settingsLayer[HistorySettings, HistorySettingsPatch]{
	profileKey: "history",
	chatKey:    chatsettings.History,
	defaults:   func(*Manager) HistorySettings { return defaultHistorySettings() },
	apply:      func(s HistorySettings, p *HistorySettingsPatch) HistorySettings { return s.apply(p) },
}

// ProfileHistorySettings resolves the history layer without a chat override:
// the value the Profile editor shows before a chat exists.
func (m *Manager) ProfileHistorySettings(ctx context.Context) HistorySettings {
	inherited, _ := historySettingsLayer.layers(ctx, m, nil)
	return inherited
}

// historySettingsLayers returns inherited profile settings and the
// effective settings after the chat override.
func (m *Manager) historySettingsLayers(ctx context.Context, settings map[string]string) (HistorySettings, HistorySettings) {
	return historySettingsLayer.layers(ctx, m, settings)
}

// EffectiveHistorySettings resolves profile defaults <- chat override.
func (m *Manager) EffectiveHistorySettings(ctx context.Context, chatID int64) (HistorySettings, error) {
	_, effective, err := historySettingsLayer.resolve(ctx, m, chatID)
	return effective, err
}

// buildHistorySettingsPatch validates and merges a sparse chat history
// override into the stored patch.
func (m *Manager) buildHistorySettingsPatch(ctx context.Context, chatID int64, patch *HistorySettingsPatch) (string, error) {
	if patch == nil {
		return "", nil
	}
	if patch.MainTurns != nil && (*patch.MainTurns < historyMainTurnsMin || *patch.MainTurns > historyMainTurnsMax) {
		return "", fmt.Errorf("%w: main_turns must be %d..%d", apperr.ErrValidation, historyMainTurnsMin, historyMainTurnsMax)
	}
	if patch.OlderTurns != nil && (*patch.OlderTurns < historyOlderTurnsMin || *patch.OlderTurns > historyOlderTurnsMax) {
		return "", fmt.Errorf("%w: older_turns must be %d..%d", apperr.ErrValidation, historyOlderTurnsMin, historyOlderTurnsMax)
	}
	if patch.MainImages != nil && (*patch.MainImages < historyMainImagesMin || *patch.MainImages > historyMainImagesMax) {
		return "", fmt.Errorf("%w: main_images must be %d..%d", apperr.ErrValidation, historyMainImagesMin, historyMainImagesMax)
	}
	if patch.OlderImages != nil && (*patch.OlderImages < historyOlderImagesMin || *patch.OlderImages > historyOlderImagesMax) {
		return "", fmt.Errorf("%w: older_images must be %d..%d", apperr.ErrValidation, historyOlderImagesMin, historyOlderImagesMax)
	}
	if patch.DefaultFilter != "" && !validHistoryFilter(patch.DefaultFilter) {
		return "", fmt.Errorf("%w: invalid history filter %q", apperr.ErrValidation, patch.DefaultFilter)
	}
	return historySettingsLayer.storePatch(ctx, m, chatID, patch, patch.Clear)
}

// ParseHistorySettingsPatch decodes a stored override.
func ParseHistorySettingsPatch(raw string) *HistorySettingsPatch {
	if raw == "" {
		return nil
	}
	var p HistorySettingsPatch
	if json.Unmarshal([]byte(raw), &p) != nil {
		return nil
	}
	return &p
}
