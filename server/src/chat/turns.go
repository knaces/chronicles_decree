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

	// A new human prompt commits any pending swipe first.
	if role == "user" {
		if err := m.commitAllDraftGroupsLocked(ctx, chatID); err != nil {
			return storage.ChatTurn{}, err
		}
	}
	// Greeting materialization: first prompt on an empty log with a
	// selected greeting prepends the greeting as an assistant turn.
	greeting, err := m.greetingFor(ctx, chatID)
	if err != nil {
		return storage.ChatTurn{}, err
	}
	turnMeta := storage.TurnMeta{
		OwnerKind: "system", TargetKind: "universe", Source: "manual",
	}
	if role == "user" {
		turnMeta = storage.TurnMeta{OwnerKind: "user", TargetKind: "universe", Source: "manual"}
	}
	greetingMeta := storage.TurnMeta{
		OwnerKind: "greeting", TargetKind: "user", Source: "injected", System: true,
	}
	turn, err := m.store.AppendTurnWithGreetingMeta(ctx, chatID, role, member, text, greeting, greetingMeta, turnMeta)
	if err != nil {
		return storage.ChatTurn{}, err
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

// greetingFor returns the greeting text to materialize when the log is
// empty, or nil when there is nothing to do. The caller holds the chat
// mutation lock; the storage transaction re-checks emptiness.
func (m *Manager) greetingFor(ctx context.Context, chatID int64) (*string, error) {
	turns, err := m.store.ListChatTurns(ctx, chatID)
	if err != nil {
		return nil, err
	}
	if len(turns) > 0 {
		return nil, nil
	}
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return nil, err
	}
	scenarioName := settings[SettingScenario]
	if scenarioName == "" {
		return nil, nil
	}
	idx, err := strconv.Atoi(settings[SettingGreeting])
	if err != nil || idx < 0 {
		return nil, nil
	}
	card, ok := m.universes.Get(settings[SettingUniverse])
	if !ok {
		return nil, nil
	}
	sc, ok := card.Scenario(scenarioName)
	if !ok || idx >= len(sc.FirstMessages) {
		return nil, nil
	}
	text := m.greetingVariants(ctx, chatID, card.Name, sc.FirstMessages)[idx].Text
	return &text, nil
}

// syncGreetingTurnLocked rewrites the newest committed greeting when the
// selected scenario greeting changes (the tail arrows). Only a turn committed
// from a greeting draft is eligible: a normal reply is never rewritten, and a
// scenario switch appends instead of calling this. The caller holds the chat
// mutation lock.
func (m *Manager) syncGreetingTurnLocked(ctx context.Context, chatID int64) error {
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return err
	}
	scenarioName := settings[SettingScenario]
	if scenarioName == "" {
		return nil
	}
	idx, err := strconv.Atoi(settings[SettingGreeting])
	if err != nil || idx < 0 {
		return nil
	}
	if m.universes == nil {
		return nil
	}
	card, ok := m.universes.Get(settings[SettingUniverse])
	if !ok {
		return nil
	}
	sc, ok := card.Scenario(scenarioName)
	if !ok || len(sc.FirstMessages) == 0 || idx >= len(sc.FirstMessages) {
		return nil
	}
	turns, err := m.store.ListChatTurns(ctx, chatID)
	if err != nil {
		return err
	}
	var target *storage.ChatTurn
	for i := len(turns) - 1; i >= 0; i-- {
		if turns[i].Origin == "greeting" {
			target = &turns[i]
			break
		}
	}
	if target == nil || target.Role != "assistant" || target.Member != nil {
		return nil
	}
	text := m.greetingVariants(ctx, chatID, card.Name, sc.FirstMessages)[idx].Text
	if target.Text == text {
		return nil
	}
	return m.store.EditChatTurnText(ctx, chatID, target.ID, text)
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
	if err := m.commitAllDraftGroupsLocked(ctx, chatID); err != nil {
		return err
	}
	turn, err := m.store.ChatTurnByID(ctx, chatID, turnID)
	if err != nil {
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
	m.notify(chatID, scroll.Change{OldestTouched: turnID, Kind: scroll.ChangeEdited})
	return nil
}

// DeleteTurn removes a turn and notifies the engine with the turn id
// as oldest touched.
func (m *Manager) DeleteTurn(ctx context.Context, chatID, turnID int64) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	if err := m.commitAllDraftGroupsLocked(ctx, chatID); err != nil {
		return err
	}
	turn, err := m.store.ChatTurnByID(ctx, chatID, turnID)
	if err != nil {
		return err
	}
	if err := m.store.DeleteChatTurn(ctx, chatID, turnID); err != nil {
		return err
	}
	if err := m.store.MarkPromptStaleFrom(ctx, chatID, turn.Position, true); err != nil {
		return err
	}
	if err := m.store.TouchActivity(ctx, chatID); err != nil {
		return err
	}
	m.notify(chatID, scroll.Change{OldestTouched: turnID, Kind: scroll.ChangeDeleted})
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
	if err := m.commitAllDraftGroupsLocked(ctx, chatID); err != nil {
		return err
	}
	if err := m.store.MoveChatTurn(ctx, chatID, turnID, beforeTurnID); err != nil {
		return err
	}
	// Reordering changes the context of every generated turn; keep the
	// prompt metadata but flag it stale.
	if err := m.store.MarkAllPromptsStale(ctx, chatID); err != nil {
		return err
	}
	// Moving a turn to the end makes it the tail: drop its regeneration
	// lineage so a later swipe only reopens this turn instead of deleting
	// group siblings that now sit elsewhere in history.
	if beforeTurnID == 0 {
		if turn, err := m.store.ChatTurnByID(ctx, chatID, turnID); err == nil {
			meta := turn.Meta
			if meta.GroupID != "" || meta.ReplyToTurnID != 0 || len(meta.ReplyToTurnIDs) > 0 ||
				meta.AnchorTurnID != 0 || len(meta.ReplyToDraftKeys) > 0 {
				meta.GroupID = ""
				meta.ReplyToTurnID = 0
				meta.ReplyToTurnIDs = nil
				meta.ReplyToDraftKeys = nil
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
