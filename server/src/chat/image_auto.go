package chat

import (
	"context"
	"math/rand/v2"
	"regexp"
	"strings"

	"chronicles-decree/server/src/storage"
)

// maybeAutoImage queues an auto image after a main reply.
func (m *Manager) maybeAutoImage(ctx context.Context, chatID, turnID int64, replyText string) {
	settings, err := m.EffectiveImageSettings(ctx, chatID)
	if err != nil || !settings.Auto.Enabled || settings.ImageConnectionID < 1 {
		return
	}
	if settings.Auto.Source != "" && settings.Auto.Source != "universe" {
		return // reserved for any-turn sources
	}
	counter, err := m.store.BumpSettingInt(ctx, chatID, SettingImageCounter)
	if err != nil {
		return
	}
	every := settings.Auto.EveryN
	if every < 1 {
		every = 1
	}
	if counter%int64(every) != 0 {
		return
	}
	prob := settings.Auto.Probability
	if prob <= 0 {
		return
	}
	if prob < 1 && rand.Float64() > prob {
		return
	}
	if strings.TrimSpace(settings.Auto.Regex) != "" {
		re, err := regexp.Compile(settings.Auto.Regex)
		if err != nil || !re.MatchString(replyText) {
			return
		}
	}
	_, _, _ = m.StartImage(ctx, chatID, ImagePromptRequest{TurnID: &turnID}, "auto")
}

func (m *Manager) latestAssistantTurn(ctx context.Context, chatID int64) *storage.ChatTurn {
	turns, err := m.store.ListChatTurns(ctx, chatID)
	if err != nil {
		return nil
	}
	for i := len(turns) - 1; i >= 0; i-- {
		if turns[i].Role == "assistant" {
			t := turns[i]
			return &t
		}
	}
	return nil
}
