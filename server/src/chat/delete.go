package chat

import (
	"context"

	"chronicles-decree/server/src/scroll"
)

// DeleteTurnsFrom removes every committed post from fromTurnID through the
// newest reply (fromTurnID 0 = the newest group), discards open draft groups,
// and optionally removes images anchored in the deleted range. It is a pure
// range delete: a prompt before the range is never removed, so deleting an
// assistant reply leaves its user prompt as the trailing prompt (the tail
// offers generate reply; delete the prompt itself to rewind further).
func (m *Manager) DeleteTurnsFrom(ctx context.Context, chatID, fromTurnID int64, includeImages bool) (deleted, images int, err error) {
	// Stop generation first: a running job would otherwise append its reply
	// after the deletion (and hold target locks). Cancellation waits outside
	// the chat lock so the job can finish its own bookkeeping.
	m.CancelChat(ctx, chatID)

	unlock := m.lockChat(chatID)
	defer unlock()

	if err := m.discardAllDraftGroupsLocked(ctx, chatID); err != nil {
		return 0, 0, err
	}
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
		last := turns[len(turns)-1]
		startPos = last.Position
		if last.Meta.GroupID != "" {
			for _, turn := range turns {
				if turn.Meta.GroupID == last.Meta.GroupID && turn.Position < startPos {
					startPos = turn.Position
				}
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
	m.notify(chatID, scroll.Change{OldestTouched: ids[0], Kind: scroll.ChangeDeleted})
	return deleted, images, nil
}

// discardAllDraftGroupsLocked drops every transient group without committing
// it. The caller holds the chat lock.
func (m *Manager) discardAllDraftGroupsLocked(ctx context.Context, chatID int64) error {
	if err := m.loadDrafts(ctx, chatID); err != nil {
		return err
	}
	m.draftMu.Lock()
	groups := make([]string, 0, len(m.drafts[chatID]))
	for _, draft := range m.drafts[chatID] {
		groups = append(groups, draft.groupID)
	}
	m.draftMu.Unlock()

	seen := make(map[string]bool, len(groups))
	for _, groupID := range groups {
		if seen[groupID] {
			continue
		}
		seen[groupID] = true
		if err := m.store.DeleteTurnGroup(ctx, chatID, groupID); err != nil {
			return err
		}
		m.dropDraftCache(chatID, groupID)
		m.disarmGroupTimer(chatID, groupID)
	}
	return nil
}
