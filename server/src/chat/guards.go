// Active-generation guards (D-169 S2 M-21): destructive operations on rows the
// live generation still owns are refused with the conflicting job, while older
// committed rows stay editable.
package chat

import (
	"context"
	"fmt"

	"chronicles-decree/server/src/apperr"
)

// ensureMutable refuses an edit/select/delete whose target row is covered by
// the live generation for the chat. A live text job means every row at or after
// the current turn boundary may still be produced or replaced, so the operation
// is refused naming the job; part B wires edit/delete/move here.
func (m *Manager) ensureMutable(ctx context.Context, chatID, rowID int64, op string) error {
	job := m.jobs.liveTextJob(chatID)
	if job == nil {
		return nil
	}
	start, ok, err := m.rangeStart(ctx, chatID)
	if err != nil {
		return err
	}
	if !ok {
		return nil
	}
	target, err := m.store.ChatTurnByID(ctx, chatID, rowID)
	if err != nil {
		return err
	}
	if target.Position >= start {
		return fmt.Errorf("%w: %s job %s is live; %s refused", apperr.ErrBusy, job.Kind, job.ID, op)
	}
	return nil
}

// rangeStart is the first position the live generation may still write: the
// live overlay boundary, else the history-derived boundary. ok=false means no
// boundary exists (nothing is covered).
func (m *Manager) rangeStart(ctx context.Context, chatID int64) (float64, bool, error) {
	if _, _, turn := m.turns.state(chatID); turn != nil {
		return turn.Position, true, nil
	}
	_, boundary, found, err := m.deriveTurn(ctx, chatID)
	if err != nil {
		return 0, false, err
	}
	if !found {
		return 0, false, nil
	}
	return boundary.Position, true, nil
}
