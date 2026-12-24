package space

import (
	"context"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/universe"
	vals "chronicles-decree/server/internal/values"
)

const (
	historySettingMainTurns   = "history.main_turns"
	historySettingOlderTurns  = "history.older_turns"
	historySettingMainImages  = "history.main_images"
	historySettingOlderImages = "history.older_images"
)

// HistorySettings are the effective history page defaults for one chat:
// profile history.* values overlaid by sparse chat history.* overrides.
type HistorySettings struct {
	MainTurns   int `json:"main_turns"`
	OlderTurns  int `json:"older_turns"`
	MainImages  int `json:"main_images"`
	OlderImages int `json:"older_images"`
}

func defaultHistorySettings() HistorySettings {
	return HistorySettings{
		MainTurns:   200,
		OlderTurns:  100,
		MainImages:  50,
		OlderImages: 50,
	}
}

// historySettingKeys returns the chat sparse setting keys owned by the history
// defaults (profile history.* keys with the same names). Registered once by
// space composition.
func historySettingKeys() []chat.SettingKey {
	return []chat.SettingKey{
		{Key: historySettingMainTurns, Parse: chat.ParseIntSetting(1, "must be at least 1")},
		{Key: historySettingOlderTurns, Parse: chat.ParseIntSetting(1, "must be at least 1")},
		{Key: historySettingMainImages, Parse: chat.ParseIntSetting(1, "must be at least 1")},
		{Key: historySettingOlderImages, Parse: chat.ParseIntSetting(1, "must be at least 1")},
	}
}

// HistorySettings resolves effective history defaults from shipped defaults
// merged with stored profile config, then sparse chat overrides for chatID.
func (s *Space) HistorySettings(ctx context.Context, chatID string) (HistorySettings, error) {
	if s == nil {
		return HistorySettings{}, apperr.NotConfigured("history settings are not configured")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	out := defaultHistorySettings()
	if s.Profile != nil && s.defs != nil {
		effective, err := effectiveProfileValues(ctx, s.Profile, s.defs)
		if err != nil {
			return HistorySettings{}, err
		}
		applyHistoryPath(effective, historySettingMainTurns, &out.MainTurns)
		applyHistoryPath(effective, historySettingOlderTurns, &out.OlderTurns)
		applyHistoryPath(effective, historySettingMainImages, &out.MainImages)
		applyHistoryPath(effective, historySettingOlderImages, &out.OlderImages)
	}
	if chatID != "" && s.Chat != nil {
		settings, err := s.Chat.GetSettings(ctx, chatID)
		if err != nil {
			return HistorySettings{}, err
		}
		applyHistoryValue(settings.Values, historySettingMainTurns, &out.MainTurns)
		applyHistoryValue(settings.Values, historySettingOlderTurns, &out.OlderTurns)
		applyHistoryValue(settings.Values, historySettingMainImages, &out.MainImages)
		applyHistoryValue(settings.Values, historySettingOlderImages, &out.OlderImages)
	}
	return out, nil
}

func applyHistoryPath(values map[string]any, path string, target *int) {
	raw, ok := config.GetPath(values, path)
	if !ok || raw == nil {
		return
	}
	if n, ok := vals.IntValue(raw); ok && n >= 1 {
		*target = n
	}
}

func applyHistoryValue(values map[string]any, key string, target *int) {
	if values == nil {
		return
	}
	raw, ok := values[key]
	if !ok || raw == nil {
		return
	}
	if n, ok := vals.IntValue(raw); ok && n >= 1 {
		*target = n
	}
}

func defaultGenerationProfileSettings() generation.ProfileSettings {
	return generation.ProfileSettings{
		APISlots:        4,
		ConnectionSlots: 4,
		MaxGlobalJobs:   32,
		MaxChatJobs:     32,
		Adaptive: generation.AdaptiveSettings{
			Enabled:             true,
			MinConcurrency:      1,
			PoolMax:             32,
			IncrementTimerSecs:  60,
			InitialCooldownSecs: 5,
			MaxCooldownSecs:     60,
			MaxRetryWaitSecs:    60,
			MaxAttempts:         5,
		},
	}
}

// generationProfileSettings resolves effective profile generation.* scheduling
// settings. Missing or unexpected values fall back to the shipped schema
// defaults; only a profile read error is returned.
func generationProfileSettings(profile *config.ProfileConfig, defs *defaults.Manager) func(context.Context) (generation.ProfileSettings, error) {
	return func(ctx context.Context) (generation.ProfileSettings, error) {
		out := defaultGenerationProfileSettings()
		if profile == nil || defs == nil {
			return out, nil
		}
		effective, err := effectiveProfileValues(ctx, profile, defs)
		if err != nil {
			return generation.ProfileSettings{}, err
		}
		if v, ok := pathInt(effective, "generation.api_slots"); ok && v > 0 {
			out.APISlots = v
		}
		if v, ok := pathInt(effective, "generation.connection_slots"); ok && v > 0 {
			out.ConnectionSlots = v
		}
		if v, ok := pathInt(effective, "generation.max_global_jobs"); ok && v > 0 {
			out.MaxGlobalJobs = v
		}
		if v, ok := pathInt(effective, "generation.max_chat_jobs"); ok && v > 0 {
			out.MaxChatJobs = v
		}
		if v, ok := pathBool(effective, "generation.adaptive.enabled"); ok {
			out.Adaptive.Enabled = v
		}
		genIntPath(effective, "generation.adaptive.min_concurrency", &out.Adaptive.MinConcurrency, 1)
		genIntPath(effective, "generation.adaptive.pool_max", &out.Adaptive.PoolMax, 1)
		genIntPath(effective, "generation.adaptive.increment_timer_secs", &out.Adaptive.IncrementTimerSecs, 1)
		genIntPath(effective, "generation.adaptive.initial_cooldown_secs", &out.Adaptive.InitialCooldownSecs, 0)
		genIntPath(effective, "generation.adaptive.max_cooldown_secs", &out.Adaptive.MaxCooldownSecs, 0)
		genIntPath(effective, "generation.adaptive.max_retry_wait_secs", &out.Adaptive.MaxRetryWaitSecs, 0)
		genIntPath(effective, "generation.adaptive.max_attempts", &out.Adaptive.MaxAttempts, 1)
		return out, nil
	}
}

func genIntPath(values map[string]any, path string, target *int, min int) {
	if v, ok := pathInt(values, path); ok && v >= min {
		*target = v
	}
}

// generationOwnerExists validates owner existence for action submission. Chat
// owners must name an existing chat, character owners an existing character
// sheet, universe owners an existing universe card, and guided owners carry an
// empty id.
func generationOwnerExists(chatManager *chat.Manager, characters *character.Manager, universes *universe.Manager) func(context.Context, generation.Owner) error {
	return func(ctx context.Context, owner generation.Owner) error {
		if ctx == nil {
			ctx = context.Background()
		}
		switch owner.Kind {
		case generation.OwnerChat:
			if chatManager == nil {
				return apperr.NotConfigured("chat manager is not configured")
			}
			_, err := chatManager.Get(ctx, owner.ID)
			return err
		case generation.OwnerCharacter:
			if characters == nil {
				return apperr.NotConfigured("character manager is not configured")
			}
			if _, err := characters.Get(ctx, owner.ID); err != nil {
				if apperr.Is(err, apperr.CodeNotFound) {
					return apperr.NotFound("character not found")
				}
				return err
			}
			return nil
		case generation.OwnerUniverse:
			if universes == nil {
				return apperr.NotConfigured("universe manager is not configured")
			}
			if _, err := universes.Get(ctx, owner.ID); err != nil {
				if apperr.Is(err, apperr.CodeNotFound) {
					return apperr.NotFound("universe not found")
				}
				return err
			}
			return nil
		case generation.OwnerGuided:
			if owner.ID != "" {
				return apperr.Validation("invalid owner", "guided owner id must be empty")
			}
			return nil
		default:
			return apperr.Validation("invalid owner", "unsupported owner kind")
		}
	}
}
