package chat

import (
	"context"
	"fmt"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/regex"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
)

// StageMask selects the stages a destructive regenerate runs.
type StageMask struct {
	Primary  bool
	Party    bool
	Followup bool
}

// stageNames maps the wire names to their mask bit.
var stageNames = map[string]func(*StageMask){
	"primary":  func(s *StageMask) { s.Primary = true },
	"party":    func(s *StageMask) { s.Party = true },
	"followup": func(s *StageMask) { s.Followup = true },
}

// ParseStages parses the optional stage list. ok=false means the caller omitted
// the field (nil/empty), which selects the entry's default mask; an unknown
// name is a validation error.
func ParseStages(names []string) (StageMask, bool, error) {
	var mask StageMask
	if len(names) == 0 {
		return mask, false, nil
	}
	for _, name := range names {
		set, ok := stageNames[name]
		if !ok {
			return StageMask{}, false, fmt.Errorf("%w: unknown regenerate stage %q", apperr.ErrValidation, name)
		}
		set(&mask)
	}
	return mask, true, nil
}

// Names lists the selected stages in pipeline order.
func (s StageMask) Names() []string {
	out := make([]string, 0, 3)
	if s.Primary {
		out = append(out, "primary")
	}
	if s.Party {
		out = append(out, "party")
	}
	if s.Followup {
		out = append(out, "followup")
	}
	return out
}

// regenEntry is one resolved regenerate target: the keep-through row, the
// anchor that opens the rebuilt turn, the primary stage position, the narrowed
// stage mask, and the kept predecessors for R3/F5.
type regenEntry struct {
	after        storage.ChatTurn
	anchor       storage.ChatTurn
	anchorKey    string
	mainPosition float64
	mainMeta     storage.TurnMeta
	primary      storage.ChatTurn
	mask         StageMask
	kept         bool
	followupOnly bool
}

// resolveRegenEntry maps the keep-through row to its entry and default mask.
// An explicit mask may only narrow the default: a bit the entry does not offer
// is refused, so a stage can never be widened past what the target supports.
func (m *Manager) resolveRegenEntry(chatID int64, after storage.ChatTurn, turns []storage.ChatTurn, settings PartySettings, stages StageMask) (regenEntry, error) {
	party := settings.Enabled
	followup := settings.UniverseResponse != "" && settings.UniverseResponse != UniverseResponseUser
	scope := deriveTurnScope(chatID, turns)
	var (
		entry regenEntry
		def   StageMask
	)
	switch {
	case isBoundary(after):
		if after.Role != "user" {
			return regenEntry{}, fmt.Errorf("%w: a greeting cannot be regenerated; delete it instead", apperr.ErrValidation)
		}
		entry = regenEntry{
			after: after, anchor: after, anchorKey: anchorSlotKey(after),
			mainPosition: after.Position + 1000,
		}
		def = StageMask{Primary: true, Party: party, Followup: party && followup}
	case defaultSlot(after) == "main":
		if !scope.Found {
			return regenEntry{}, fmt.Errorf("%w: the chat has no prompt boundary", apperr.ErrValidation)
		}
		entry = regenEntry{
			after: after, anchor: scope.Boundary, anchorKey: anchorSlotKey(scope.Boundary),
			mainPosition: after.Position, primary: after, kept: true,
		}
		def = StageMask{Party: party, Followup: followup}
	case after.Origin == "party":
		primary, ok := primaryReplyRow(scope.Tail)
		if !ok || !isLastPartyRow(scope.Tail, after) {
			return regenEntry{}, fmt.Errorf("%w: only the last party reply of a turn can regenerate the follow-up", apperr.ErrValidation)
		}
		entry = regenEntry{
			after: after, anchor: after, anchorKey: slotLegacyKey(after),
			mainPosition: primary.Position, primary: primary, kept: true, followupOnly: true,
		}
		def = StageMask{Followup: followup}
	default:
		return regenEntry{}, fmt.Errorf("%w: this message cannot be regenerated", apperr.ErrValidation)
	}

	mask := def
	if stages != (StageMask{}) {
		if stages.Primary && !def.Primary {
			return regenEntry{}, fmt.Errorf("%w: primary can only be regenerated from a prompt boundary", apperr.ErrValidation)
		}
		if stages.Party && !def.Party {
			return regenEntry{}, fmt.Errorf("%w: party regeneration is not enabled for this target", apperr.ErrValidation)
		}
		if stages.Followup && !def.Followup {
			return regenEntry{}, fmt.Errorf("%w: follow-up regeneration is not enabled for this target", apperr.ErrValidation)
		}
		mask = stages
	}
	if !mask.Primary && !mask.Party && !mask.Followup {
		return regenEntry{}, fmt.Errorf("%w: no stage to regenerate for this target", apperr.ErrValidation)
	}
	entry.mask = mask
	entry.mainMeta = mainTurnMeta(entry.anchor, "reply")
	return entry, nil
}

// primaryReplyRow is the turn's committed 2a row (meta.slot="main").
func primaryReplyRow(tail []storage.ChatTurn) (storage.ChatTurn, bool) {
	for i := len(tail) - 1; i >= 0; i-- {
		if tail[i].Role == "assistant" && defaultSlot(tail[i]) == "main" {
			return tail[i], true
		}
	}
	return storage.ChatTurn{}, false
}

// isLastPartyRow reports whether row is the turn's final party reply.
func isLastPartyRow(tail []storage.ChatTurn, row storage.ChatTurn) bool {
	var last *storage.ChatTurn
	for i := range tail {
		if tail[i].Origin == "party" {
			last = &tail[i]
		}
	}
	return last != nil && last.ID == row.ID
}

// hasCommittedKeptSlot reports whether kept carries one committed slot by key.
func hasCommittedKeptSlot(kept []*Slot, key string) bool {
	for _, slot := range kept {
		if slot.Key == key && slot.Committed != 0 {
			return true
		}
	}
	return false
}

// regenerate is the one destructive primitive behind R2/R3/R4/R5/F23 and the
// F5 follow-up: delete every row after the keep-through row in one transaction,
// then run the stage mask. A stage failure after the deletion stands (the turn
// is complete-but-short); there is no repair, rollback, or in-place rewrite.
func (m *Manager) regenerate(ctx context.Context, chatID, afterTurnID int64, stages StageMask, emit func(ReplyEvent) error) error {
	if m.transport == nil {
		return fmt.Errorf("chat: reply transport not configured")
	}
	unlock := m.lockChat(chatID)
	after, err := m.store.ChatTurnByID(ctx, chatID, afterTurnID)
	if err != nil {
		unlock()
		return err
	}
	turns, err := m.store.ListChatTurns(ctx, chatID)
	if err != nil {
		unlock()
		return err
	}
	settings, err := m.EffectivePartySettings(ctx, chatID)
	if err != nil {
		unlock()
		return err
	}
	entry, err := m.resolveRegenEntry(chatID, after, turns, settings, stages)
	if err != nil {
		unlock()
		return err
	}
	// Regenerate never cancels: a live text job owns the tail this delete would
	// remove. The job running this regenerate is not a conflict with itself.
	if live := m.jobs.liveTextJob(chatID); live != nil {
		current := ""
		if job := jobFromContext(ctx); job != nil {
			current = job.ID
		}
		if live.ID != current {
			unlock()
			return fmt.Errorf("%w: %s job %s is live", apperr.ErrBusy, live.Kind, live.ID)
		}
	}
	unlock()

	// Flush the selection debounce before the tail it targets disappears.
	if err := m.FlushSelections(ctx, chatID); err != nil {
		return err
	}

	edge := storage.TurnEdge{Position: entry.after.Position, ID: entry.after.ID}
	unlock = m.lockChat(chatID)
	// R3 keeps the primary and F5 keeps the primary plus the party rows; the
	// candidate ids stay unchanged so swipes on the kept rows keep working.
	var kept []*Slot
	if entry.kept {
		if _, err := m.ensureDerived(ctx, chatID); err != nil {
			unlock()
			return err
		}
		kept = m.turns.KeptSlots(chatID, edge)
		if !hasCommittedKeptSlot(kept, "main") {
			unlock()
			return fmt.Errorf("%w: the keep-through reply is not part of the live turn; regenerate the turn boundary instead", apperr.ErrValidation)
		}
	}
	ids, _, err := m.store.DeleteChatTurnsAfter(ctx, chatID, edge, false)
	if err != nil {
		unlock()
		return err
	}
	// Every event follows the commit; history_delete precedes the close.
	if len(ids) > 0 {
		if err := m.store.MarkPromptStaleFrom(ctx, chatID, after.Position, false); err != nil {
			unlock()
			return err
		}
		for _, id := range ids {
			m.clearEditLease(chatID, id)
		}
		if err := m.store.TouchActivity(ctx, chatID); err != nil {
			unlock()
			return err
		}
		m.turns.PublishHistoryDelete(chatID, ids...)
		m.notify(chatID, scroll.Change{OldestTouched: ids[0], Kind: scroll.ChangeDeleted})
		m.turns.DropTurn(chatID)
	}
	unlock()

	// The keep-through row is the main and is stripped with everything after
	// it (M-20); no row is written at build time.
	var (
		gen    *generation
		built  profilePrompt
		stream *mainStream
	)
	if entry.mask.Primary {
		gen, err = m.prepareGeneration(ctx, chatID)
		if err != nil {
			return err
		}
		guard := generationKey{ChatID: chatID, Kind: "chat", ConnectionID: gen.rc.ID, Origin: "regenerate"}
		if err := m.acquireGeneration(guard); err != nil {
			return err
		}
		defer m.releaseGeneration(guard)
		built, err = m.buildMessagesForGeneration(ctx, chatID, scroll.Main{Kind: scroll.MainTurnRefs, TurnIDs: []int64{entry.after.ID}})
		if err != nil {
			return err
		}
		applyProfileHints(gen, built.payload)
		// Dispatch before minting the token: no row is written here.
		stream = m.openMainStream(ctx, chatID, gen, built.messages, emit)
	}

	unlock = m.lockChat(chatID)
	turn := m.turns.BeginWithAnchor(chatID, entry.anchor, entry.anchorKey, "main", entry.mainPosition, entry.mainMeta, kept)
	unlock()
	token := turn.Token
	// A stop settles the streamed prefix before finish marks the job
	// cancelled (TR-5 applies to regenerate and its party phases).
	defer func() {
		if ctx.Err() != nil {
			_ = m.settleStop(context.WithoutCancel(ctx), chatID, token)
		}
	}()

	if entry.mask.Primary {
		stage, err := m.runMainStage(ctx, chatID, mainStage{
			Token: token, SlotKey: "main", Position: entry.mainPosition,
			Gen: gen, Built: built, MainMeta: entry.mainMeta,
			Channel: targetResponseTarget(entry.after), Stream: stream,
		}, emit)
		if err != nil {
			return err
		}
		if stage.Row.ID == 0 {
			return nil
		}
		if err := m.runPartyPhases(ctx, chatID, token, entry.mainPosition, stage.Row.ID, stage.Text, entry.mask, emit); err != nil {
			return err
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		m.runGeneratedCommands(ctx, chatID, &stage.Row.ID, replyContextFromMeta(entry.mainMeta), regex.TargetToUserResponse, stage.Blocks, stage.Commands)
		return nil
	}

	// F5: only the follow-up re-runs; the primary and party rows were kept.
	if entry.followupOnly {
		results := m.partyResultsFromTurns(ctx, chatID, deriveTurnScope(chatID, turns).Tail)
		members := m.membersFromResults(ctx, chatID, results)
		return m.runUniversePhase(ctx, chatID, token, entry.primary.Position, entry.primary.ID, settings, members, results, entry.primary.Text, emit)
	}

	// R3: keep the primary, rerun every party member and the follow-up.
	if err := m.runPartyPhases(ctx, chatID, token, entry.primary.Position, entry.primary.ID, entry.primary.Text, entry.mask, emit); err != nil {
		return err
	}
	return nil
}

// currentPrimaryTurn resolves the live turn's committed primary reply (the
// history-derived one after a reload) for the party-block entry.
func (m *Manager) currentPrimaryTurn(ctx context.Context, chatID int64) (storage.ChatTurn, error) {
	turn, err := m.ensureDerived(ctx, chatID)
	if err != nil {
		return storage.ChatTurn{}, err
	}
	if turn != nil {
		for _, slot := range turn.Slots {
			if slot.Key == "main" && slot.Committed != 0 {
				return m.store.ChatTurnByID(ctx, chatID, slot.Committed)
			}
		}
	}
	return storage.ChatTurn{}, fmt.Errorf("%w: the current turn has no primary reply", apperr.ErrGenerateRequired)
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
