// Immediate turn commits and current-turn plumbing (Phase 1B).
//
// Completed generations are written to chatlog at their reserved positions;
// there is no transient turn table. The TurnManager keeps the committed id on
// the slot so snapshots and swipes have a stable identity.
package chat

import (
	"context"
	"fmt"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
)

// turnAlive reports whether a generation token may still write. token == ""
// means out-of-turn generation with no current-turn tracking.
func (m *Manager) turnAlive(chatID int64, token string) bool {
	return token == "" || m.turns.tokenValid(chatID, token)
}

// wrapTurnEmit folds reply events into the current turn before forwarding
// them to the job stream. Events from a stale token are still forwarded (a
// debug stream may finish) but never mutate the live turn.
func (m *Manager) wrapTurnEmit(chatID int64, token string, next func(ReplyEvent) error) func(ReplyEvent) error {
	return func(ev ReplyEvent) error {
		m.turns.Observe(chatID, token, &ev)
		return next(ev)
	}
}

// commitReplySlot inserts one completed slot at its reserved position and
// records the returned row id on the slot. token == "" disables the stale
// check (out-of-turn party generation). Both the chat lock and the token are
// rechecked immediately before the write so AppendTurn can never race a late
// completion into the new turn.
func (m *Manager) commitReplySlot(ctx context.Context, chatID int64, token, key, role string, member *int64, text, origin string, meta storage.TurnMeta, prompt *storage.PromptMeta, position float64) (storage.ChatTurn, bool, error) {
	unlock := m.lockChat(chatID)
	defer unlock()
	if token != "" && !m.turns.tokenValid(chatID, token) {
		return storage.ChatTurn{}, false, nil
	}
	if meta.Slot == "" {
		meta.Slot = key
	}
	meta.Prompt = prompt
	stampJobCorrelation(ctx, &meta)
	row, err := m.store.AppendChatTurnAtMeta(ctx, chatID, role, member, text, "", origin, position, meta)
	if err != nil {
		return storage.ChatTurn{}, false, err
	}
	m.turns.CommitSlot(chatID, key, row.ID, position, text)
	return row, true, nil
}

// SelectCurrentCandidate makes an existing swipe candidate the committed text
// of the same row. The row id and position never change.
func (m *Manager) SelectCurrentCandidate(ctx context.Context, chatID int64, slotKey, candidateID string) (storage.ChatTurn, error) {
	if slotKey == "" || candidateID == "" {
		return storage.ChatTurn{}, fmt.Errorf("%w: slot and candidate are required", apperr.ErrValidation)
	}
	unlock := m.lockChat(chatID)
	defer unlock()
	turn, err := m.ensureDerived(ctx, chatID)
	if err != nil {
		return storage.ChatTurn{}, err
	}
	if turn == nil {
		return storage.ChatTurn{}, fmt.Errorf("%w: no current turn", apperr.ErrValidation)
	}
	var slot *Slot
	for _, candidate := range turn.Slots {
		if candidate.Key == slotKey {
			slot = candidate
			break
		}
	}
	if slot == nil || slot.Committed == 0 {
		return storage.ChatTurn{}, fmt.Errorf("%w: slot %s is not committed", apperr.ErrValidation, slotKey)
	}
	selected, ok := m.turns.Candidate(chatID, slotKey, candidateID)
	if !ok {
		return storage.ChatTurn{}, fmt.Errorf("%w: candidate %s not found", apperr.ErrValidation, candidateID)
	}
	row, err := m.store.ChatTurnByID(ctx, chatID, slot.Committed)
	if err != nil {
		return storage.ChatTurn{}, err
	}
	meta := row.Meta
	if selected.Prompt != nil {
		meta.Prompt = selected.Prompt
	}
	meta = withReasoning(meta, selected.Reasoning)
	row, err = m.store.UpdateChatTurnContent(ctx, chatID, row.ID, selected.Text, selected.Summary, meta)
	if err != nil {
		return storage.ChatTurn{}, err
	}
	m.turns.SelectCandidate(chatID, slotKey, candidateID)
	m.turns.PublishHistoryPatch(chatID, row)
	if err := m.store.MarkPromptStaleFrom(ctx, chatID, row.Position, false); err != nil {
		return storage.ChatTurn{}, err
	}
	if err := m.store.TouchActivity(ctx, chatID); err != nil {
		return storage.ChatTurn{}, err
	}
	m.notify(chatID, scroll.Change{OldestTouched: row.ID, Kind: scroll.ChangeEdited})
	return row, nil
}

// settleTurnLocked commits any text already streamed for pending slots before
// a new user prompt is appended, then invalidates the old turn token. The
// caller holds the chat lock.
func (m *Manager) settleTurnLocked(ctx context.Context, chatID int64) error {
	_, pending := m.turns.InvalidateTurn(chatID)
	for i := range pending {
		slot := &pending[i]
		text := selectedText(slot)
		if strings.TrimSpace(text) == "" {
			continue
		}
		meta := slot.Meta
		if meta.Slot == "" {
			meta.Slot = slot.Key
		}
		stampJobCorrelation(ctx, &meta)
		var member *int64
		if slot.Member > 0 {
			id := slot.Member
			member = &id
		}
		role := slot.Role
		if role == "" {
			role = "assistant"
		}
		row, err := m.store.AppendChatTurnAtMeta(ctx, chatID, role, member, text, "", slot.Origin, slot.Reserved, meta)
		if err != nil {
			return err
		}
		m.turns.CommitSlot(chatID, slot.Key, row.ID, slot.Reserved, text)
	}
	return nil
}

// settleOnSealLocked seals the current turn before a new boundary row: it
// stops prior party/regenerate/continue work and settles pending text. It is
// the one helper both boundary writers (reply and manual append) call; the
// caller holds the chat lock.
func (m *Manager) settleOnSealLocked(ctx context.Context, chatID int64) error {
	m.cancelPriorTurnJobs(ctx, chatID)
	return m.settleTurnLocked(ctx, chatID)
}

// cancelPriorTurnJobs stops queued/running party, regenerate, and continue
// jobs when a new prompt starts. The running reply is excluded (it is the
// caller) and image work is never touched.
func (m *Manager) cancelPriorTurnJobs(ctx context.Context, chatID int64) int {
	exclude := ""
	if job := jobFromContext(ctx); job != nil {
		exclude = job.ID
	}
	return m.jobs.cancelKinds(chatID, map[string]bool{
		JobKindParty:      true,
		JobKindRegenerate: true,
		JobKindContinue:   true,
	}, exclude)
}

// cancelKinds cancels matching queued/running jobs without waiting, so it is
// safe under the chat lock.
func (jm *JobManager) cancelKinds(chatID int64, kinds map[string]bool, exclude string) int {
	jm.mu.Lock()
	ids := make([]string, 0)
	for _, job := range jm.jobs {
		if job.ChatID != chatID || job.ID == exclude {
			continue
		}
		if job.State != JobQueued && job.State != JobRunning {
			continue
		}
		if kinds[job.Kind] {
			ids = append(ids, job.ID)
		}
	}
	jm.mu.Unlock()
	n := 0
	for _, id := range ids {
		if jm.cancelJob(chatID, id) {
			n++
		}
	}
	return n
}
