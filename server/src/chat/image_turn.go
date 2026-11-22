package chat

import (
	"context"

	"chronicles-decree/server/src/storage"
)

// latestAssistantTurn returns the newest assistant turn (the default image
// anchor for requests that do not name one).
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
