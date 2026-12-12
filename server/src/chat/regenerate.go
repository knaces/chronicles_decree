package chat

import (
	"context"
	"fmt"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/regex"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
)

// RegenerateTurn streams a new candidate for one committed current-turn reply
// and updates that exact row in place. Id and position never change.
// S3: replaced by delete-then-generate (D-169 TR-6).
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
	scope := deriveTurnScope(chatID, turns)
	if !scope.inTail(target) {
		unlock()
		return fmt.Errorf("%w: only the current turn can be regenerated", apperr.ErrValidation)
	}
	current := scope.Tail
	partyResults := m.partyResultsFromTurns(ctx, chatID, current)
	member := int64(0)
	if target.Meta.OwnerKind == "party" {
		member = target.Meta.OwnerMember
	}
	var (
		gen   *generation
		built profilePrompt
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
	m.turns.EnsureDerived(chatID, scope.Turn)
	// The main reference is the last row the new prompt keeps: the user
	// boundary for a scene reply (the model regenerates the reply to it), the
	// primary reply for party/universe reactions (their text rides the
	// SourcePartyReaction block). Either way the referenced row is stripped
	// from history, so its text reaches the prompt exactly once.
	keepThrough := regenerateKeepThroughRow(scope, target)
	mainRef := turnMainRef(keepThrough.ID)
	mainText := ""
	if isReactionTarget(target) {
		if keepThrough.Role == "assistant" {
			mainText = keepThrough.Text
		} else {
			// A reaction without a committed primary cannot carry the main as
			// an assistant message; keep every row instead of stripping the
			// boundary out of the prompt.
			mainRef = scroll.Main{Kind: scroll.MainContinue}
		}
	}
	unlock()

	if target.Meta.OwnerKind == "universe" &&
		(target.Meta.TargetKind == "party" || target.Meta.TargetKind == "party_group") {
		kind := universeResponseSingleParty
		if target.Meta.TargetKind == "party_group" {
			kind = universeResponseGroupParty
		}
		built, err = m.universeResponseMessages(ctx, chatID, kind, nil, partyResults, mainRef, mainText)
	} else if target.Meta.OwnerKind == "party" {
		built, err = m.partyMessagesForMember(ctx, chatID, member, false, mainRef, mainText)
	} else {
		built, err = m.buildMessagesForGeneration(ctx, chatID, mainRef)
	}
	if err != nil {
		return err
	}
	if err := emit(ReplyEvent{Kind: ReplyEventStart, Member: member}); err != nil {
		return err
	}
	final, err := m.streamMember(ctx, chatID, gen, built.messages, member, emit)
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
	promptMeta := m.promptMetaFor(ctx, chatID, gen, built.messages, final)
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

// isReactionTarget reports a party/universe reaction row (as opposed to the
// scene reply to the user).
func isReactionTarget(target storage.ChatTurn) bool {
	return target.Meta.OwnerKind == "party" ||
		(target.Meta.OwnerKind == "universe" &&
			(target.Meta.TargetKind == "party" || target.Meta.TargetKind == "party_group"))
}

// regenerateKeepThroughRow is the last row a regenerated prompt keeps. A scene
// reply regenerates against its user boundary; a party/universe reaction keeps
// the primary reply whose text the reaction block already carries.
func regenerateKeepThroughRow(scope turnScope, target storage.ChatTurn) storage.ChatTurn {
	if !isReactionTarget(target) {
		return scope.Boundary
	}
	for _, row := range scope.Tail {
		if row.Role == "assistant" && defaultSlot(row) == "main" {
			return row
		}
	}
	return scope.Boundary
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
	if !found || !deriveTurnScope(chatID, turns).inTail(target) {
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
