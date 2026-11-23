package chat

import (
	"context"
	"fmt"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/regex"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
)

// RegenerateDraft streams a new variant for an active draft.
func (m *Manager) RegenerateDraft(ctx context.Context, chatID int64, key string, emit func(ReplyEvent) error) error {
	if m.transport == nil {
		return fmt.Errorf("chat: reply transport not configured")
	}
	if err := m.loadDrafts(ctx, chatID); err != nil {
		return err
	}
	m.draftMu.Lock()
	d := m.drafts[chatID][key]
	if d == nil {
		m.draftMu.Unlock()
		return fmt.Errorf("%w: draft %s not found", apperr.ErrValidation, key)
	}
	snapshot := d.view()
	m.draftMu.Unlock()
	if !snapshot.CanRegenerate {
		return fmt.Errorf("%w: this draft cannot be regenerated", apperr.ErrValidation)
	}
	member := int64(0)
	if snapshot.OwnerKind == "party" {
		member = snapshot.OwnerMember
	}
	var (
		gen  *generation
		msgs []api.Message
		err  error
	)
	switch snapshot.Kind {
	case "reply":
		gen, err = m.prepareGenerationFor(ctx, chatID, 0)
		if err == nil {
			msgs, err = m.buildMessagesForGeneration(ctx, chatID)
		}
	case "party":
		gen, err = m.preparePartyGeneration(ctx, chatID, member)
		if err == nil {
			msgs, _, err = m.partyMessagesForMember(ctx, chatID, member, false, m.mainDraftText(chatID, snapshot.GroupID))
		}
	case "universe_reaction":
		gen, err = m.prepareGenerationFor(ctx, chatID, 0)
		if err == nil {
			results := m.partyResultsFromDraftKeys(ctx, chatID, snapshot.ReplyToDraftKeys)
			kind := universeResponseSingleParty
			if snapshot.Meta.GroupMode == "grouped" {
				kind = universeResponseGroupParty
			}
			msgs, _, err = m.universeResponseMessages(ctx, chatID, kind, nil, results, m.mainDraftText(chatID, snapshot.GroupID))
		}
	default:
		return fmt.Errorf("%w: unsupported draft regeneration", apperr.ErrValidation)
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
	replyCtx := replyContextFromMeta(snapshot.GroupID, storage.TurnMeta{
		OwnerKind: snapshot.OwnerKind, OwnerMember: snapshot.OwnerMember,
		TargetKind: snapshot.TargetKind, TargetMember: snapshot.TargetMember,
		TargetMembers: snapshot.TargetMembers,
	})
	// State writes stay main-reply only; a universe reaction regenerates
	// without rewriting notes.
	main := snapshot.Kind == "reply"
	blocks := m.extractReplyBlocks(ctx, chatID, final, main, replyCtx)
	channel := draftResponseTarget(snapshot.Kind)
	visible, commands := m.applyResponse(ctx, chatID, blocks.Visible, channel)
	state, err := m.addDraftVariant(ctx, chatID, key, Variant{
		Text: visible, Reasoning: gen.reasoning,
		Prompt: m.promptMetaFor(ctx, chatID, gen, msgs, final),
	})
	if err != nil {
		return err
	}
	anchor := snapshot.AnchorTurnID
	m.runGeneratedCommands(ctx, chatID, commandAnchor(anchor), key, replyCtx, channel, blocks, commands)
	return emit(ReplyEvent{
		Kind: ReplyEventDone, Text: visible, Member: member,
		Swipe: &SwipeInfo{Index: state.Index, Total: state.Total},
	})
}

// RegenerateTurn reopens a committed turn's group and streams a new target variant.
func (m *Manager) RegenerateTurn(ctx context.Context, chatID, turnID int64, emit func(ReplyEvent) error) error {
	if m.transport == nil {
		return fmt.Errorf("chat: reply transport not configured")
	}
	// The read/validate/reopen phase runs under the chat lock so a
	// concurrent commit or settings patch cannot mutate the group between
	// the swipe checks and the row rewrite. The lock is released before
	// any prompt build or provider call.
	unlock := m.lockChat(chatID)
	locked := true
	defer func() {
		if locked {
			unlock()
		}
	}()
	target, err := m.store.ChatTurnByID(ctx, chatID, turnID)
	if err != nil {
		return err
	}
	if target.Role != "assistant" {
		return fmt.Errorf("%w: only assistant turns can be regenerated", apperr.ErrValidation)
	}
	if target.Meta.System || target.Meta.Source == "injected" || target.Meta.OwnerKind == "greeting" {
		return fmt.Errorf("%w: this message cannot be regenerated", apperr.ErrValidation)
	}
	turns, err := m.store.ListChatTurns(ctx, chatID)
	if err != nil {
		return err
	}
	// Regeneration reopens a turn as swipes; only the newest group is
	// swipeable so moving history can never delete unrelated turns.
	if !inTailGroup(turns, target) {
		return fmt.Errorf("%w: only the newest group can be regenerated", apperr.ErrValidation)
	}
	groupID := target.Meta.GroupID
	if groupID == "" {
		groupID = newGroupID(chatID)
		target.Meta.GroupID = groupID
	}
	groupTurns := []storage.ChatTurn{}
	for _, t := range turns {
		if t.Meta.GroupID == groupID {
			groupTurns = append(groupTurns, t)
		}
	}
	if len(groupTurns) == 0 {
		groupTurns = []storage.ChatTurn{target}
	}
	// Build party results before deleting the group for universe reactions.
	partyResults := m.partyResultsFromTurns(ctx, chatID, groupTurns)

	// Plan the prompt family from metadata before deleting rows.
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
		return fmt.Errorf("%w: unsupported regeneration target", apperr.ErrValidation)
	}
	if err != nil {
		return err
	}

	// Reopen the group as drafts and remove the committed rows in one
	// transaction, so a failure can neither lose the reply nor leave a
	// half-open group behind.
	reopened := make([]DraftState, 0, len(groupTurns))
	for _, t := range groupTurns {
		slot := t.Meta.Slot
		if slot == "" {
			slot = defaultSlot(t)
		}
		key := draftKeyFor(groupID, slot)
		kind := t.Meta.Phase
		if kind == "" {
			kind = defaultKind(t)
		}
		d := DraftState{
			DraftKey: key, GroupID: groupID, Slot: slot, Kind: kind,
			OwnerKind: t.Meta.OwnerKind, OwnerMember: t.Meta.OwnerMember,
			TargetKind: t.Meta.TargetKind, TargetMember: t.Meta.TargetMember,
			TargetMembers:    t.Meta.TargetMembers,
			ReplyToTurnIDs:   t.Meta.ReplyToTurnIDs,
			ReplyToDraftKeys: t.Meta.ReplyToDraftKeys,
			Variants:         []string{t.Text}, Index: 0,
			Dirty: t.ID == turnID, Stale: false,
			Prompts:       []*storage.PromptMeta{t.Meta.Prompt},
			CanRegenerate: draftCanRegenerate(t.Meta),
			TargetTurnID:  t.ID, Position: t.Position,
			AnchorTurnID: t.Meta.AnchorTurnID, Meta: t.Meta,
		}
		if t.ID != turnID && containsInt64(t.Meta.ReplyToTurnIDs, turnID) {
			d.Stale = true
		}
		reopened = append(reopened, d)
	}
	if err := m.reopenGroupLocked(ctx, chatID, groupID, target.Meta.AnchorTurnID, groupTurns, reopened); err != nil {
		return err
	}
	m.notify(chatID, scroll.Change{Kind: scroll.ChangeDeleted})
	targetKey := draftKeyFor(groupID, func() string {
		if target.Meta.Slot != "" {
			return target.Meta.Slot
		}
		return defaultSlot(target)
	}())

	// Rows are consistent now; prompt assembly and streaming do not hold
	// the chat lock.
	unlock()
	locked = false

	// The group now holds only the reopened previous variants. If anything
	// below fails before a new variant lands, re-arm autosave so a failed
	// swipe cannot leave committed history in a timer-less carousel.
	rearm := true
	defer func() {
		if rearm {
			m.armGroupTimer(chatID, groupID)
		}
	}()

	if target.Meta.OwnerKind == "universe" &&
		(target.Meta.TargetKind == "party" || target.Meta.TargetKind == "party_group") {
		kind := universeResponseSingleParty
		if target.Meta.TargetKind == "party_group" {
			kind = universeResponseGroupParty
		}
		msgs, _, err = m.universeResponseMessages(ctx, chatID, kind, nil, partyResults, mainTurnReply(groupTurns))
	} else if target.Meta.OwnerKind == "party" {
		msgs, _, err = m.partyMessagesForMember(ctx, chatID, member, false, mainTurnReply(groupTurns))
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
	replyCtx := replyContextFromMeta(groupID, target.Meta)
	channel := targetResponseTarget(target)
	main := channel == regex.TargetToUserResponse
	blocks := m.extractReplyBlocks(ctx, chatID, final, main, replyCtx)
	visible, commands := m.applyResponse(ctx, chatID, blocks.Visible, channel)
	state, err := m.addDraftVariant(ctx, chatID, targetKey, Variant{
		Text: visible, Reasoning: gen.reasoning,
		Prompt: m.promptMetaFor(ctx, chatID, gen, msgs, final),
	})
	if err != nil {
		return err
	}
	rearm = false
	anchor := target.Meta.AnchorTurnID
	m.runGeneratedCommands(ctx, chatID, commandAnchor(anchor), targetKey, replyCtx, channel, blocks, commands)
	return emit(ReplyEvent{
		Kind: ReplyEventDone, Text: visible, Member: member,
		Swipe: &SwipeInfo{Index: state.Index, Total: state.Total},
	})
}

// reopenGroupLocked replaces a committed group with drafts in one storage
// transaction and mirrors the result into the cache. The caller holds the
// chat lock.
func (m *Manager) reopenGroupLocked(ctx context.Context, chatID int64, groupID string, anchor int64, turns []storage.ChatTurn, drafts []DraftState) error {
	now := time.Now().Unix()
	records := make([]storage.TurnDraftRecord, 0, len(drafts))
	states := make([]*draftState, 0, len(drafts))
	for _, d := range drafts {
		st, err := newDraftState(d)
		if err != nil {
			return err
		}
		records = append(records, m.draftRecord(st))
		states = append(states, st)
	}
	removeIDs := make([]int64, 0, len(turns))
	for _, t := range turns {
		removeIDs = append(removeIDs, t.ID)
	}
	err := m.store.ReopenGroup(ctx, chatID, storage.TurnGroupRecord{
		GroupID: groupID, AnchorTurnID: anchor, State: "transient",
		CreatedAt: now, UpdatedAt: now,
	}, removeIDs, records)
	if err != nil {
		return err
	}
	m.dropDraftCache(chatID, groupID)
	for _, st := range states {
		m.cacheDraft(chatID, st)
	}
	m.disarmGroupTimer(chatID, groupID)
	return nil
}

// draftResponseTarget maps an active draft kind to its from-provider target.
func draftResponseTarget(kind string) string {
	switch kind {
	case "party":
		return regex.TargetToPartyGeneration
	case "universe_reaction":
		return regex.TargetToPartyResponse
	default:
		return regex.TargetToUserResponse
	}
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
