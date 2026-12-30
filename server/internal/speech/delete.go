package speech

import (
	"context"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/storage"
)

// DeleteAudio removes all spoken audio of one chat, or of every chat when chatID
// is empty, and returns the bytes that are free now. A reading under way goes on
// and keeps the parts it makes from then on.
func (m *Manager) DeleteAudio(ctx context.Context, chatID string) (int64, error) {
	before, err := m.deps.Store.Usage(ctx)
	if err != nil {
		return 0, err
	}
	if chatID != "" {
		err = m.deleteChatAudio(ctx, chatID)
	} else {
		// One chat that cannot be opened does not stop the others.
		for owner := range before {
			if owner.Kind != media.AudioKind {
				continue
			}
			one := m.deleteChatAudio(ctx, owner.ID)
			if apperr.Is(one, apperr.CodeNotFound) { // left behind by a chat that is gone
				one = m.deps.Store.DeleteChatAudio(ctx, owner.ID)
			}
			if err == nil {
				err = one
			}
		}
	}
	if err != nil {
		return 0, err
	}
	after, err := m.deps.Store.Usage(ctx)
	if err != nil {
		return 0, err
	}
	var freed int64
	for owner, bytes := range before {
		if owner.Kind == media.AudioKind && (chatID == "" || owner.ID == chatID) {
			freed += max(0, bytes-after[owner])
		}
	}
	return freed, nil
}

// deleteChatAudio forgets the parts before it removes the files, so a failure in
// between leaves files the next try removes, never a part without its file.
func (m *Manager) deleteChatAudio(ctx context.Context, chatID string) error {
	m.saving.Lock()
	defer m.saving.Unlock()
	err := m.deps.Chat.WriteTx(ctx, chatID, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `DELETE FROM chat_audio`)
		return err
	})
	if err != nil {
		return err
	}
	return m.deps.Store.DeleteChatAudio(ctx, chatID)
}
