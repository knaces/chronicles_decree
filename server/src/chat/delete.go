package chat

import (
	"context"

	"chronicles-decree/server/src/scroll"
)

// DeleteTurnsFrom removes every committed post from fromTurnID through the
// newest reply (fromTurnID 0 = the current turn) and optionally removes images
// anchored in the deleted range. It is a pure range delete: a prompt before the
// range is never removed, so deleting an assistant reply leaves its user prompt
// as the trailing prompt (the tail offers generate reply; delete the prompt
// itself to rewind further).
func (m *Manager) DeleteTurnsFrom(ctx context.Context, chatID, fromTurnID int64, includeImages bool) (deleted, images int, err error) {
	// Stop generation first: a running job would otherwise append its reply
	// after the deletion (and hold target locks). Cancellation waits outside
	// the chat lock so the job can finish its own bookkeeping.
	m.CancelChat(ctx, chatID)

	unlock := m.lockChat(chatID)
	defer unlock()

	startPos := 0.0
	if fromTurnID > 0 {
		start, err := m.store.ChatTurnByID(ctx, chatID, fromTurnID)
		if err != nil {
			return 0, 0, err
		}
		startPos = start.Position
	} else {
		turns, err := m.store.ListChatTurns(ctx, chatID)
		if err != nil {
			return 0, 0, err
		}
		if len(turns) == 0 {
			return 0, 0, nil
		}
		startPos = turns[len(turns)-1].Position
		for i := len(turns) - 1; i >= 0; i-- {
			if turns[i].Role == "user" {
				startPos = turns[i].Position
				break
			}
		}
	}

	ids, removed, err := m.store.DeleteChatTurnsFromPositionWithImages(ctx, chatID, startPos, includeImages)
	if err != nil {
		return 0, 0, err
	}
	deleted = len(ids)
	if deleted == 0 {
		return 0, 0, nil
	}
	if err := m.store.MarkPromptStaleFrom(ctx, chatID, startPos, true); err != nil {
		return 0, 0, err
	}

	// Rows (turns + images) committed together; asset files are removed
	// after commit. A missing file is not an error.
	for _, img := range removed {
		if img.Path != "" {
			_ = m.media.Delete(img.Path)
		}
	}
	images = len(removed)

	if err := m.store.TouchActivity(ctx, chatID); err != nil {
		return deleted, images, err
	}
	m.turns.DropTurn(chatID)
	m.notify(chatID, scroll.Change{OldestTouched: ids[0], Kind: scroll.ChangeDeleted})
	return deleted, images, nil
}
