package chat

import (
	"context"
	"fmt"
	"strings"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/regex"
	"chronicles-decree/server/src/storage"
)

// reserveUniverseSlot reserves the ordered slot for a universe reaction
// before its call starts.
func (m *Manager) reserveUniverseSlot(chatID int64, token, slot string, position float64, meta storage.TurnMeta) {
	m.turns.AddSlot(chatID, token, slot, StreamUniverseReaction, meta.ReplyToTurnID,
		meta.ReplyToTurnIDs, position, true, meta, "universe", "assistant")
}

// runUniversePhase reacts to the party results. user mode makes no
// call: the next user prompt carries the deferred notice instead.
func (m *Manager) runUniversePhase(ctx context.Context, chatID int64, token string, mainPosition float64, mainTurnID int64, settings PartySettings, members []partyMember, results []partyResult, mainReply string, emit func(ReplyEvent) error) error {
	switch settings.UniverseResponse {
	case UniverseResponseUser:
		return nil
	case UniverseResponseGrouped:
		if !m.turnAlive(chatID, token) {
			return nil
		}
		gen, err := m.resolvePartyGeneration(ctx, chatID, settings.UniverseGeneration.Party.ConnectionID)
		if err != nil {
			return err
		}
		built, err := m.universeResponseMessages(ctx, chatID, universeResponseGroupParty, members, results, turnMainRef(mainTurnID), mainReply)
		if err != nil {
			return err
		}
		// The reaction uses its own profile entry, so hints and the response id
		// never touch the scene chain even when the identity matches.
		applyProfileHints(gen, built.payload)
		meta := storage.TurnMeta{
			Slot: "universe:1", Phase: "universe_reaction",
			OwnerKind: "universe", TargetKind: "party_group", GroupMode: "grouped", Source: "llm",
			ReplyToTurnID: mainTurnID, AnchorTurnID: mainTurnID,
		}
		for _, r := range results {
			if r.Member > 0 {
				meta.TargetMembers = append(meta.TargetMembers, r.Member)
			}
			if r.TurnID != 0 {
				meta.ReplyToTurnIDs = append(meta.ReplyToTurnIDs, r.TurnID)
			}
		}
		pos := mainPosition + float64(len(members)+1)*1000
		m.reserveUniverseSlot(chatID, token, "universe:1", pos, meta)
		return m.streamUniverse(ctx, chatID, token, "universe:1", pos, gen, built, meta, emit)
	case UniverseResponseIndividual:
		limit := settings.ChainLimit
		if limit < 1 {
			limit = 1
		}
		for i, r := range results {
			if i >= limit {
				break
			}
			if !m.turnAlive(chatID, token) {
				return nil
			}
			gen, err := m.resolvePartyGeneration(ctx, chatID, settings.UniverseGeneration.Party.ConnectionID)
			if err != nil {
				return err
			}
			built, err := m.universeResponseMessages(ctx, chatID, universeResponseSingleParty, membersForResult(members, r), []partyResult{r}, turnMainRef(mainTurnID), mainReply)
			if err != nil {
				return err
			}
			applyProfileHints(gen, built.payload)
			slot := fmt.Sprintf("universe:%d", i+1)
			parentID := mainTurnID
			if r.TurnID != 0 {
				parentID = r.TurnID
			}
			meta := storage.TurnMeta{
				Slot: slot, Phase: "universe_reaction",
				OwnerKind: "universe", TargetKind: "party",
				TargetMember: r.Member, GroupMode: "individual", Source: "llm",
				ReplyToTurnID: parentID, AnchorTurnID: mainTurnID,
			}
			if r.TurnID != 0 {
				meta.ReplyToTurnIDs = []int64{r.TurnID}
			}
			pos := mainPosition + float64(len(members)+1+i)*1000
			m.reserveUniverseSlot(chatID, token, slot, pos, meta)
			if err := m.streamUniverse(ctx, chatID, token, slot, pos, gen, built, meta, emit); err != nil {
				return err
			}
		}
	}
	return nil
}

// membersForResult narrows the reacting set to one member.
func membersForResult(members []partyMember, r partyResult) []partyMember {
	for _, pm := range members {
		if pm.Row.ID == r.Member {
			return []partyMember{pm}
		}
	}
	return nil
}

// streamUniverse streams a universe reaction as party events. Its pending
// slot is dropped when the call fails, so the tail never keeps an empty
// reserved row.
func (m *Manager) streamUniverse(ctx context.Context, chatID int64, token, slot string, position float64, gen *generation, built profilePrompt, meta storage.TurnMeta, emit func(ReplyEvent) error) error {
	if !m.turnAlive(chatID, token) {
		m.turns.DropSlot(chatID, token, slot)
		return nil
	}
	if err := emit(ReplyEvent{Kind: ReplyEventPartyStart, Member: StreamUniverseReaction, Slot: slot}); err != nil {
		m.turns.DropSlot(chatID, token, slot)
		return err
	}
	final, err := m.streamOnce(ctx, chatID, gen, built.messages, streamSpec{
		Member: StreamUniverseReaction, Party: true,
		GateTarget: regex.TargetToPartyResponse, Slot: slot,
	}, emit)
	if err != nil {
		_ = emit(ReplyEvent{Kind: ReplyEventPartyError, Member: StreamUniverseReaction, Slot: slot, Err: err})
		m.turns.DropSlot(chatID, token, slot)
		return nil
	}
	m.rememberResponseID(ctx, chatID, gen, built.window)
	promptMeta := m.promptMetaFor(ctx, chatID, gen, built.messages, final)
	replyCtx := replyContextFromMeta(meta)
	blocks := m.runReplyActions(ctx, chatID, final, false, replyCtx)
	text, commands := m.applyResponse(ctx, chatID, blocks.Visible, regex.TargetToPartyResponse)
	if strings.TrimSpace(text) == "" {
		// No reaction text (empty provider reply or a rule that removed it):
		// drop the reserved slot and write no turn, matching the party path.
		// A reaction is optional; it is not an error.
		m.turns.DropSlot(chatID, token, slot)
		return emit(ReplyEvent{Kind: ReplyEventPartyDone, Member: StreamUniverseReaction, Slot: slot, Text: ""})
	}
	meta = withReasoning(meta, gen.reasoning)
	row, ok, err := m.commitReplySlot(ctx, chatID, token, slot, "assistant", nil, text, "universe", meta, promptMeta, position)
	if err != nil {
		_ = emit(ReplyEvent{Kind: ReplyEventPartyError, Member: StreamUniverseReaction, Slot: slot, Err: err})
		m.turns.DropSlot(chatID, token, slot)
		return err
	}
	if !ok {
		return emit(ReplyEvent{Kind: ReplyEventPartyDone, Member: StreamUniverseReaction, Slot: slot, Text: text})
	}
	m.runGeneratedCommands(ctx, chatID, &row.ID, replyCtx, regex.TargetToPartyResponse, blocks, commands)
	return emit(ReplyEvent{Kind: ReplyEventPartyDone, Member: StreamUniverseReaction, Slot: slot, Text: text})
}

// streamPartyRaw streams a grouped party generation as party events
// (member -2 = the group).
func (m *Manager) streamPartyRaw(ctx context.Context, chatID int64, gen *generation, msgs []api.Message, members []partyMember, emit func(ReplyEvent) error) (string, *storage.PromptMeta, error) {
	targets := make([]int64, 0, len(members))
	for _, pm := range members {
		targets = append(targets, pm.Row.ID)
	}
	final, err := m.streamOnce(ctx, chatID, gen, msgs, streamSpec{
		Member: StreamPartyGroup, Party: true,
		GateTarget:    regex.TargetToPartyGeneration,
		ExtraTags:     []string{"turn"},
		TargetMembers: targets,
		Slot:          "party:group",
	}, emit)
	if err != nil {
		return "", nil, err
	}
	return final, m.promptMetaFor(ctx, chatID, gen, msgs, final), nil
}
