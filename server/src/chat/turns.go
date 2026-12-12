package chat

import (
	"context"
	"fmt"
	"strconv"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
)

// AppendTurn appends a chatlog row (role + member attribution) and
// notifies the scroll engine. member NULL = internal system.
func (m *Manager) AppendTurn(ctx context.Context, chatID int64, role string, member *int64, text string) (storage.ChatTurn, error) {
	if !validRole(role) {
		return storage.ChatTurn{}, fmt.Errorf("%w: role %q must be user|assistant|system", apperr.ErrValidation, role)
	}
	unlock := m.lockChat(chatID)
	defer unlock()

	// A new human prompt is the turn boundary: stop prior party/regenerate
	// work and commit any text already streamed for the previous turn.
	if role == "user" {
		if err := m.settleOnSealLocked(ctx, chatID); err != nil {
			return storage.ChatTurn{}, err
		}
	}
	turnMeta := storage.TurnMeta{
		OwnerKind: "system", TargetKind: "universe", Source: "manual",
	}
	if role == "user" {
		turnMeta = storage.TurnMeta{OwnerKind: "user", TargetKind: "universe", Source: "manual"}
	}
	turn, err := m.store.AppendChatTurnMeta(ctx, chatID, role, member, text, "", "", turnMeta)
	if err != nil {
		return storage.ChatTurn{}, err
	}
	if err := m.store.TouchActivity(ctx, chatID); err != nil {
		return storage.ChatTurn{}, err
	}
	if role == "user" {
		// Snapshots now derive the new frontier from the appended prompt.
		m.turns.DropTurn(chatID)
	}
	m.notify(chatID, scroll.Change{OldestTouched: 0, Kind: scroll.ChangeAppended})
	return turn, nil
}

// validRole reports whether role is an API role.
func validRole(role string) bool {
	switch role {
	case "user", "assistant", "system":
		return true
	}
	return false
}

// syncGreetingTurnLocked rewrites the newest committed greeting when the
// selected scenario greeting changes (the tail arrows). Only a turn committed
// from the committed greeting is eligible: a normal reply is never rewritten, and a
// scenario switch appends instead of calling this. The caller holds the chat
// mutation lock.
func (m *Manager) syncGreetingTurnLocked(ctx context.Context, chatID int64) (storage.ChatTurn, bool, error) {
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return storage.ChatTurn{}, false, err
	}
	scenarioName := settings[SettingScenario]
	if scenarioName == "" {
		return storage.ChatTurn{}, false, nil
	}
	idx, err := strconv.Atoi(settings[SettingGreeting])
	if err != nil || idx < 0 {
		return storage.ChatTurn{}, false, nil
	}
	if m.universes == nil {
		return storage.ChatTurn{}, false, nil
	}
	card, ok := m.universes.Get(settings[SettingUniverse])
	if !ok {
		return storage.ChatTurn{}, false, nil
	}
	sc, ok := card.Scenario(scenarioName)
	if !ok || len(sc.FirstMessages) == 0 || idx >= len(sc.FirstMessages) {
		return storage.ChatTurn{}, false, nil
	}
	turns, err := m.store.ListChatTurns(ctx, chatID)
	if err != nil {
		return storage.ChatTurn{}, false, err
	}
	var target *storage.ChatTurn
	for i := len(turns) - 1; i >= 0; i-- {
		if turns[i].Origin == "greeting" {
			target = &turns[i]
			break
		}
	}
	if target == nil || target.Role != "assistant" || target.Member != nil {
		return storage.ChatTurn{}, false, nil
	}
	text := m.greetingVariants(ctx, chatID, card.Name, sc.FirstMessages)[idx].Text
	if target.Text == text {
		return *target, false, nil
	}
	if err := m.store.EditChatTurnText(ctx, chatID, target.ID, text); err != nil {
		return storage.ChatTurn{}, false, err
	}
	updated, err := m.store.ChatTurnByID(ctx, chatID, target.ID)
	if err != nil {
		return storage.ChatTurn{}, false, err
	}
	// The row keeps its id/position, so the open panel and the scroll engine
	// both need the rewritten text. A greeting is not a prompt user turn:
	// no prompt metadata goes stale.
	m.notify(chatID, scroll.Change{OldestTouched: target.ID, Kind: scroll.ChangeEdited})
	return updated, true, nil
}

// GetTurn returns one committed turn fresh from the store (turn inspector).
func (m *Manager) GetTurn(ctx context.Context, chatID, turnID int64) (storage.ChatTurn, error) {
	return m.store.ChatTurnByID(ctx, chatID, turnID)
}

// EditTurn changes one turn's text and invalidates its compression state (so
// the background compressor recompresses) and notifies the engine with
// the turn id as oldest touched.
func (m *Manager) EditTurn(ctx context.Context, chatID, turnID int64, text string) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	turn, err := m.store.ChatTurnByID(ctx, chatID, turnID)
	if err != nil {
		return err
	}
	if err := m.ensureMutable(ctx, chatID, turnID, "edit"); err != nil {
		return err
	}
	if err := m.store.EditChatTurnText(ctx, chatID, turnID, text); err != nil {
		return err
	}
	m.clearEditLease(chatID, turnID)
	// The edited turn and every later prompt were generated from the old
	// text; keep the stored metadata but mark it stale.
	if err := m.store.MarkPromptStaleFrom(ctx, chatID, turn.Position, true); err != nil {
		return err
	}
	if err := m.store.TouchActivity(ctx, chatID); err != nil {
		return err
	}
	updated, err := m.store.ChatTurnByID(ctx, chatID, turnID)
	if err != nil {
		return err
	}
	// A current-turn row updates its in-panel candidate; an older row only
	// needs the history patch. Neither path drops the frontier. The re-read row
	// carries the cleared summary, so the overlay never resurrects the stale one.
	m.turns.UpdateCommittedText(chatID, slotLegacyKey(updated), updated.ID, updated.Text,
		summaryText(updated.Summary), updated.Meta, updated.Meta.Prompt)
	m.turns.PublishHistoryPatch(chatID, updated)
	m.notify(chatID, scroll.Change{OldestTouched: turnID, Kind: scroll.ChangeEdited})
	return nil
}

// summaryText unwraps the optional stored summary.
func summaryText(summary *string) string {
	if summary == nil {
		return ""
	}
	return *summary
}

// turnEdgeOf is the (position, id) ordering edge of one row.
func turnEdgeOf(t storage.ChatTurn) storage.TurnEdge {
	return storage.TurnEdge{Position: t.Position, ID: t.ID}
}

// nextBoundaryEdge returns the edge of the first boundary ordered after row by
// (position, id), or nil when row is the newest boundary. turns is in display
// order, and isBoundary/turnEdgeAfter are the overlay's only scope rules.
func nextBoundaryEdge(turns []storage.ChatTurn, row storage.ChatTurn) *storage.TurnEdge {
	for i := range turns {
		candidate := turns[i]
		if !isBoundary(candidate) || !turnEdgeAfter(candidate, row) {
			continue
		}
		edge := turnEdgeOf(candidate)
		return &edge
	}
	return nil
}

// publishDeletedRowsLocked runs the post-commit consequences shared by every
// delete path: downstream prompts go stale, edit leases clear, activity
// touches, scroll is notified, then history_delete is broadcast. Any close or
// reset follows this call, so history_delete can never arrive after it. The
// caller holds the chat lock.
func (m *Manager) publishDeletedRowsLocked(ctx context.Context, chatID int64, start float64, ids []int64) error {
	if len(ids) == 0 {
		return nil
	}
	if err := m.store.MarkPromptStaleFrom(ctx, chatID, start, true); err != nil {
		return err
	}
	for _, id := range ids {
		m.clearEditLease(chatID, id)
	}
	if err := m.store.TouchActivity(ctx, chatID); err != nil {
		return err
	}
	m.notify(chatID, scroll.Change{OldestTouched: ids[0], Kind: scroll.ChangeDeleted})
	m.turns.PublishHistoryDelete(chatID, ids...)
	return nil
}

// deleteOneRowLocked is the single-row R6 delete shared by DeleteTurn and the
// committed-candidate removal: one row, then the delete consequences.
func (m *Manager) deleteOneRowLocked(ctx context.Context, chatID int64, row storage.ChatTurn) error {
	if err := m.store.DeleteChatTurn(ctx, chatID, row.ID); err != nil {
		return err
	}
	return m.publishDeletedRowsLocked(ctx, chatID, row.Position, []int64{row.ID})
}

// DeleteTurn removes a turn. A boundary row (user or greeting) deletes its whole
// turn, bounded by the next boundary edge, so responses are never orphaned and
// a later turn is never touched; any other row deletes one row. Deleting an
// older sealed turn leaves the live turn open.
func (m *Manager) DeleteTurn(ctx context.Context, chatID, turnID int64) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	turn, err := m.store.ChatTurnByID(ctx, chatID, turnID)
	if err != nil {
		return err
	}
	if err := m.ensureMutable(ctx, chatID, turnID, "delete"); err != nil {
		return err
	}
	if !isBoundary(turn) {
		if err := m.deleteOneRowLocked(ctx, chatID, turn); err != nil {
			return err
		}
		if m.turns.LiveTouchesIDs(chatID, []int64{turn.ID}) {
			m.turns.DropTurn(chatID)
		}
		return nil
	}
	turns, err := m.store.ListChatTurns(ctx, chatID)
	if err != nil {
		return err
	}
	ids, _, err := m.store.DeleteChatTurnRange(ctx, chatID, turnEdgeOf(turn), nextBoundaryEdge(turns, turn), false)
	if err != nil {
		return err
	}
	if err := m.publishDeletedRowsLocked(ctx, chatID, turn.Position, ids); err != nil {
		return err
	}
	if m.turns.LiveTouchesIDs(chatID, ids) {
		m.turns.DropTurn(chatID)
	}
	return nil
}

// MoveTurn reorders one turn by position (beforeTurnID = 0 moves to the
// end) and notifies the engine with the boundary the order flipped at.
func (m *Manager) MoveTurn(ctx context.Context, chatID, turnID, beforeTurnID int64) error {
	if turnID == beforeTurnID {
		return nil
	}
	unlock := m.lockChat(chatID)
	defer unlock()
	// A live generation owns the turned boundary and everything after it; a
	// destination inside that range would reorder rows the job still writes.
	if err := m.ensureMutable(ctx, chatID, turnID, "move"); err != nil {
		return err
	}
	if beforeTurnID > 0 {
		if err := m.ensureMutable(ctx, chatID, beforeTurnID, "move"); err != nil {
			return err
		}
	}
	if err := m.store.MoveChatTurn(ctx, chatID, turnID, beforeTurnID); err != nil {
		return err
	}
	// Reordering changes the context of every generated turn; keep the
	// prompt metadata but flag it stale.
	if err := m.store.MarkAllPromptsStale(ctx, chatID); err != nil {
		return err
	}
	// Moving a turn to the end makes it the tail: drop its reply lineage so
	// a later swipe targets only this row, not its old siblings.
	if beforeTurnID == 0 {
		if turn, err := m.store.ChatTurnByID(ctx, chatID, turnID); err == nil {
			meta := turn.Meta
			if meta.ReplyToTurnID != 0 || len(meta.ReplyToTurnIDs) > 0 || meta.AnchorTurnID != 0 {
				meta.ReplyToTurnID = 0
				meta.ReplyToTurnIDs = nil
				meta.AnchorTurnID = 0
				if err := m.store.SetChatTurnMeta(ctx, chatID, turnID, meta); err != nil {
					return err
				}
			}
		}
	}
	if err := m.store.TouchActivity(ctx, chatID); err != nil {
		return err
	}
	m.turns.DropTurn(chatID)
	oldest := turnID
	if beforeTurnID > 0 && beforeTurnID < oldest {
		oldest = beforeTurnID
	}
	m.notify(chatID, scroll.Change{OldestTouched: oldest, Kind: scroll.ChangeReordered})
	return nil
}

// ListTurns returns the full in-order history.
func (m *Manager) ListTurns(ctx context.Context, chatID int64) ([]storage.ChatTurn, error) {
	return m.store.ListChatTurns(ctx, chatID)
}

// ListTurnsWindow returns one pull window for the history UI.
func (m *Manager) ListTurnsWindow(ctx context.Context, chatID int64, q storage.TurnWindowQuery) (storage.TurnWindow, error) {
	return m.store.ListChatTurnsWindow(ctx, chatID, q)
}

// CountTurns returns the cheap session turn count.
func (m *Manager) CountTurns(ctx context.Context, chatID int64) (int, error) {
	return m.store.CountChatTurns(ctx, chatID)
}

// ContextWindow proxies the pull to the scroll engine.
func (m *Manager) ContextWindow(ctx context.Context, chatID int64) (scroll.Payload, error) {
	if m.scroll == nil {
		return scroll.Payload{}, fmt.Errorf("chat: no scroll engine attached")
	}
	return m.scroll.ContextWindow(ctx, chatID)
}
