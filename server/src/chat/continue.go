package chat

import (
	"context"
	"fmt"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/summarizer"
)

// Continue generates a brand-new assistant turn after the current tail while
// keeping every existing reply in context. It is the "regenerate as a new
// message" path: swiping reopens the tail turn (its reply excluded from the
// prompt), continue appends after it.
func (m *Manager) Continue(ctx context.Context, chatID, turnID int64, emit func(ReplyEvent) error) error {
	if m.transport == nil {
		return fmt.Errorf("chat: reply transport not configured")
	}
	tail, err := m.tailTurn(ctx, chatID)
	if err != nil {
		return err
	}
	if turnID > 0 && tail.ID != turnID {
		return fmt.Errorf("%w: only the newest turn can be continued", apperr.ErrValidation)
	}
	if tail.Role != "assistant" {
		return fmt.Errorf("%w: the newest turn is not an assistant reply", apperr.ErrValidation)
	}

	// Resolve the connection before committing groups so a misconfigured
	// chat does not finalize drafts for nothing.
	gen, err := m.prepareGeneration(ctx, chatID)
	if err != nil {
		return err
	}
	guard := generationKey{ChatID: chatID, Kind: "chat", ConnectionID: gen.rc.ID, Origin: "continue"}
	if err := m.acquireGeneration(guard); err != nil {
		return err
	}
	defer m.releaseGeneration(guard)

	// Moving on means the tail is now history: commit any open group.
	if err := m.CommitAllDraftGroups(ctx, chatID, true); err != nil {
		return err
	}
	if err := emit(ReplyEvent{Kind: ReplyEventStart}); err != nil {
		return err
	}
	msgs, err := m.buildMessagesForGeneration(ctx, chatID)
	if err != nil {
		return err
	}
	final, err := m.streamGeneration(ctx, gen, msgs, emit)
	if err != nil {
		return err
	}
	summary, stripped := summarizer.Extract(final)
	visible := m.applyOutbound(ctx, chatID, stripped)

	groupID := newGroupID(chatID)
	if err := m.CreateTurnGroup(ctx, chatID, groupID, tail.ID, "generating"); err != nil {
		return err
	}
	mainKey := draftKeyFor(groupID, "main")
	meta := storage.TurnMeta{
		GroupID: groupID, Slot: "main", Phase: "reply",
		OwnerKind: "universe", TargetKind: "user",
		ReplyToTurnID: tail.ID, AnchorTurnID: tail.ID, Source: "llm",
	}
	mainDraft, err := m.CreateDraft(ctx, chatID, DraftState{
		DraftKey: mainKey, GroupID: groupID, Slot: "main", Kind: "reply",
		OwnerKind: "universe", TargetKind: "user",
		ReplyToTurnIDs: []int64{tail.ID}, TargetTurnID: tail.ID,
		Position: tail.Position + 1000, AnchorTurnID: tail.ID,
		Variants:  []string{visible},
		Reasons:   []string{gen.reasoning},
		Summaries: []string{summary}, Index: 0, Dirty: true, CanRegenerate: true,
		Meta: withReasoning(meta, gen.reasoning),
	})
	if err != nil {
		return err
	}
	if err := emit(ReplyEvent{Kind: ReplyEventDone, Text: visible}); err != nil {
		return err
	}
	if err := m.runPartyPhases(ctx, chatID, groupID, mainKey, mainDraft.Position, tail.ID, visible, emit); err != nil {
		return err
	}
	m.maybeAutoImage(ctx, chatID, tail.ID, visible)
	return nil
}

// tailTurn returns the newest turn (assistant or not).
func (m *Manager) tailTurn(ctx context.Context, chatID int64) (storage.ChatTurn, error) {
	turns, err := m.store.ListChatTurns(ctx, chatID)
	if err != nil {
		return storage.ChatTurn{}, err
	}
	if len(turns) == 0 {
		return storage.ChatTurn{}, fmt.Errorf("%w: chat has no turns", apperr.ErrValidation)
	}
	return turns[len(turns)-1], nil
}

// inTailGroup reports whether a turn can be regenerated: only the newest
// group is swipeable. A turn without a group qualifies only when it is the
// very last turn.
func inTailGroup(turns []storage.ChatTurn, target storage.ChatTurn) bool {
	if len(turns) == 0 {
		return false
	}
	last := turns[len(turns)-1]
	if target.Meta.GroupID == "" {
		return target.ID == last.ID
	}
	return last.Meta.GroupID == target.Meta.GroupID
}
