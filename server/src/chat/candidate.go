package chat

import (
	"context"
	"fmt"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/storage"
)

// DeleteCandidate removes one swipe candidate from the live buffer (C-2/R6).
// One buffer transaction reindexes the slot and publishes either a full
// current_turn_reset or the slot's slot_remove; no active text job may observe
// its buffer change. Removing the selected candidate rewrites the committed row
// through the debounced selection when candidates remain. Removing the last
// candidate deletes that row through the single-row path first, then drops the
// slot, leaving the turn empty so R5 becomes available. The returned
// index/total are the post-removal view.
func (m *Manager) DeleteCandidate(ctx context.Context, chatID int64, slotKey, candidateID string) (index, total int, err error) {
	if strings.TrimSpace(slotKey) == "" || strings.TrimSpace(candidateID) == "" {
		return 0, 0, fmt.Errorf("%w: slot and candidate are required", apperr.ErrValidation)
	}
	if job := m.jobs.liveTextJob(chatID); job != nil {
		return 0, 0, fmt.Errorf("%w: %s job %s is live; candidate delete refused", apperr.ErrBusy, job.Kind, job.ID)
	}
	// Flush first so committed == selected before the buffer changes under the
	// pending write.
	if err := m.FlushSelections(ctx, chatID); err != nil {
		return 0, 0, err
	}
	unlock := m.lockChat(chatID)
	defer unlock()

	selected, _, candidates, committed, ok := m.turns.PeekCandidate(chatID, slotKey, candidateID)
	if !ok {
		return 0, 0, fmt.Errorf("%w: candidate %s not found", storage.ErrNotFound, candidateID)
	}
	// The last selected candidate leaves no text to select: the committed row
	// goes through the R6 single-row path before the slot is dropped.
	if selected && candidates == 1 && committed != 0 {
		row, err := m.store.ChatTurnByID(ctx, chatID, committed)
		if err != nil {
			return 0, 0, err
		}
		if err := m.deleteOneRowLocked(ctx, chatID, row); err != nil {
			return 0, 0, err
		}
	}
	index, total, remaining, ok := m.turns.DeleteCandidate(chatID, slotKey, candidateID)
	if !ok {
		return 0, 0, fmt.Errorf("%w: candidate %s not found", storage.ErrNotFound, candidateID)
	}
	if selected && remaining {
		// The clamped selection is the row's new text; the normal debounced
		// write persists it, never a synchronous write here.
		if _, next, found := m.turns.SelectedCommitted(chatID, slotKey); found {
			m.scheduleSelection(chatID, slotKey, next.ID)
		}
	}
	return index, total, nil
}
