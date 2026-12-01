package chat

import (
	"context"
	"fmt"
	"strings"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/regex"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
)

// RegenerateTurn streams a new candidate for one committed current-turn reply
// and updates that exact row in place. Id and position never change.
func (m *Manager) RegenerateTurn(ctx context.Context, chatID, turnID int64, emit func(ReplyEvent) error) error {
	if m.transport == nil {
		return fmt.Errorf("chat: reply transport not configured")
	}
	unlock := m.lockChat(chatID)
	target, err := m.store.ChatTurnByID(ctx, chatID, turnID)
	if err != nil {
		unlock()
		return err
	}
	if target.Role != "assistant" {
		unlock()
		return fmt.Errorf("%w: only assistant turns can be regenerated", apperr.ErrValidation)
	}
	if target.Meta.System || target.Meta.Source == "injected" || target.Meta.OwnerKind == "greeting" {
		unlock()
		return fmt.Errorf("%w: this message cannot be regenerated", apperr.ErrValidation)
	}
	turns, err := m.store.ListChatTurns(ctx, chatID)
	if err != nil {
		unlock()
		return err
	}
	if !currentTurnContains(turns, target.ID) {
		unlock()
		return fmt.Errorf("%w: only the current turn can be regenerated", apperr.ErrValidation)
	}
	current := currentTurnRows(turns)
	partyResults := m.partyResultsFromTurns(ctx, chatID, current)
	member := int64(0)
	if target.Meta.OwnerKind == "party" {
		member = target.Meta.OwnerMember
	}
	var (
		gen  *generation
		msgs []api.Message
	)
	if target.Meta.OwnerKind == "universe" && target.Meta.TargetKind == "user" {
		gen, err = m.prepareGenerationFor(ctx, chatID, 0)
	} else if target.Meta.OwnerKind == "party" {
		gen, err = m.preparePartyGeneration(ctx, chatID, member)
	} else if target.Meta.OwnerKind == "universe" &&
		(target.Meta.TargetKind == "party" || target.Meta.TargetKind == "party_group") {
		gen, err = m.prepareGenerationFor(ctx, chatID, 0)
	} else {
		unlock()
		return fmt.Errorf("%w: unsupported regeneration target", apperr.ErrValidation)
	}
	if err != nil {
		unlock()
		return err
	}
	targetKey := slotLegacyKey(target)
	m.turns.EnsureDerived(chatID, deriveCurrentTurn(chatID, turns))
	unlock()

	if target.Meta.OwnerKind == "universe" &&
		(target.Meta.TargetKind == "party" || target.Meta.TargetKind == "party_group") {
		kind := universeResponseSingleParty
		if target.Meta.TargetKind == "party_group" {
			kind = universeResponseGroupParty
		}
		msgs, _, err = m.universeResponseMessages(ctx, chatID, kind, nil, partyResults, mainTurnReply(current))
	} else if target.Meta.OwnerKind == "party" {
		msgs, _, err = m.partyMessagesForMember(ctx, chatID, member, false, mainTurnReply(current))
	} else {
		msgs, err = m.buildMessagesForGeneration(ctx, chatID)
	}
	if err != nil {
		return err
	}
	if err := emit(ReplyEvent{Kind: ReplyEventStart, Member: member}); err != nil {
		return err
	}
	final, err := m.streamMember(ctx, chatID, gen, msgs, member, emit)
	if err != nil {
		return err
	}
	if strings.TrimSpace(final) == "" {
		return fmt.Errorf("%w: empty reply", apperr.ErrUpstream)
	}
	replyCtx := replyContextFromMeta(target.Meta)
	channel := targetResponseTarget(target)
	main := channel == regex.TargetToUserResponse
	blocks := m.runReplyActions(ctx, chatID, final, main, replyCtx)
	visible, commands := m.applyResponse(ctx, chatID, blocks.Visible, channel)
	if strings.TrimSpace(visible) == "" {
		return emit(ReplyEvent{Kind: ReplyEventDone, Text: "", Member: member})
	}
	promptMeta := m.promptMetaFor(ctx, chatID, gen, msgs, final)
	row, index, total, ok, err := m.updateRegeneratedTurn(ctx, chatID, turnID, targetKey, visible,
		promptMeta, gen.reasoning)
	if err != nil {
		return err
	}
	if !ok {
		// A new prompt started while this swipe was in flight; drop the late
		// result instead of appending it to the new turn.
		return emit(ReplyEvent{Kind: ReplyEventDone, Text: visible, Member: member})
	}
	m.runGeneratedCommands(ctx, chatID, &row.ID, replyCtx, channel, blocks, commands)
	if refreshed, err := m.store.ChatTurnByID(ctx, chatID, row.ID); err == nil {
		m.turns.PublishHistoryPatch(chatID, refreshed)
	}
	return emit(ReplyEvent{
		Kind: ReplyEventDone, Text: visible, Member: member,
		Swipe: &SwipeInfo{Index: index, Total: total},
	})
}

// updateRegeneratedTurn rewrites the committed target row in place and
// publishes the candidate/history events. ok=false means the row is no longer
// part of the current turn (a new prompt landed first).
func (m *Manager) updateRegeneratedTurn(ctx context.Context, chatID, turnID int64, key, text string, prompt *storage.PromptMeta, reasoning string) (storage.ChatTurn, int, int, bool, error) {
	unlock := m.lockChat(chatID)
	defer unlock()
	turns, err := m.store.ListChatTurns(ctx, chatID)
	if err != nil {
		return storage.ChatTurn{}, 0, 0, false, err
	}
	var target storage.ChatTurn
	found := false
	for _, turn := range turns {
		if turn.ID == turnID {
			target = turn
			found = true
			break
		}
	}
	if !found || !currentTurnContains(turns, turnID) {
		return storage.ChatTurn{}, 0, 0, false, nil
	}
	meta := target.Meta
	meta.Slot = key
	meta.Prompt = prompt
	meta = withReasoning(meta, reasoning)
	stampJobCorrelation(ctx, &meta)
	row, err := m.store.UpdateChatTurnContent(ctx, chatID, turnID, text, "", meta)
	if err != nil {
		return storage.ChatTurn{}, 0, 0, false, err
	}
	index, total := m.turns.AppendCommittedCandidate(chatID, key, row.ID, text, "", meta, prompt)
	m.turns.PublishHistoryPatch(chatID, row)
	if err := m.store.MarkPromptStaleFrom(ctx, chatID, row.Position, false); err != nil {
		return storage.ChatTurn{}, 0, 0, false, err
	}
	if err := m.store.TouchActivity(ctx, chatID); err != nil {
		return storage.ChatTurn{}, 0, 0, false, err
	}
	m.notify(chatID, scroll.Change{OldestTouched: row.ID, Kind: scroll.ChangeEdited})
	return row, index, total, true, nil
}

// currentTurnContains reports whether a row belongs to the newest prompt (or
// the greeting-only frontier).
func currentTurnContains(turns []storage.ChatTurn, turnID int64) bool {
	start := currentTurnStart(turns)
	if start < 0 {
		return false
	}
	for _, turn := range turns[start:] {
		if turn.ID == turnID {
			return true
		}
	}
	return false
}

// currentTurnRows returns the newest prompt and the rows after it, or the
// greeting-only tail.
func currentTurnRows(turns []storage.ChatTurn) []storage.ChatTurn {
	start := currentTurnStart(turns)
	if start < 0 {
		return nil
	}
	return append([]storage.ChatTurn(nil), turns[start:]...)
}

func currentTurnStart(turns []storage.ChatTurn) int {
	if len(turns) == 0 {
		return -1
	}
	for i := len(turns) - 1; i >= 0; i-- {
		if turns[i].Role == "user" {
			return i
		}
	}
	return len(turns) - 1
}

// targetResponseTarget maps a committed turn to its from-provider target.
func targetResponseTarget(turn storage.ChatTurn) string {
	if turn.Meta.OwnerKind == "party" {
		return regex.TargetToPartyGeneration
	}
	if turn.Meta.OwnerKind == "universe" &&
		(turn.Meta.TargetKind == "party" || turn.Meta.TargetKind == "party_group") {
		return regex.TargetToPartyResponse
	}
	return regex.TargetToUserResponse
}
