package chat

import (
	"context"
	"fmt"
	"strings"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/regex"
	"chronicles-decree/server/src/storage"
)

// reserveUniverseDraft writes the ordered placeholder for a universe
// reaction before its call starts.
func (m *Manager) reserveUniverseDraft(ctx context.Context, chatID int64, groupID, slot string, position float64, meta storage.TurnMeta) {
	_, _ = m.CreateDraft(ctx, chatID, DraftState{
		DraftKey: draftKeyFor(groupID, slot), GroupID: groupID, Slot: slot,
		Kind: "universe_reaction", OwnerKind: "universe",
		TargetKind: meta.TargetKind, TargetMember: meta.TargetMember,
		TargetMembers: meta.TargetMembers, ReplyToDraftKeys: meta.ReplyToDraftKeys,
		Position: position, AnchorTurnID: meta.AnchorTurnID,
		Pending: true, Meta: meta,
	})
}

// runUniversePhase reacts to the party results. user mode makes no
// call: the next user prompt carries the deferred notice instead.
func (m *Manager) runUniversePhase(ctx context.Context, chatID int64, groupID string, mainPosition float64, mainTurnID int64, settings PartySettings, members []partyMember, results []partyResult, mainReply string, emit func(ReplyEvent) error) error {
	switch settings.UniverseResponse {
	case UniverseResponseUser:
		return nil
	case UniverseResponseGrouped:
		gen, err := m.prepareGenerationFor(ctx, chatID, settings.UniverseGeneration.Party.ConnectionID)
		if err != nil {
			return err
		}
		msgs, specialized, err := m.universeResponseMessages(ctx, chatID, universeResponseGroupParty, members, results, mainReply)
		if err != nil {
			return err
		}
		// A specialized reaction does not share the main payload prefix, so it
		// neither reads nor stores the main cache chain.
		if !specialized {
			m.applyCacheHints(ctx, chatID, gen, settings.UniverseGeneration.Party.ConnectionID)
		}
		meta := storage.TurnMeta{
			GroupID: groupID, Slot: "universe:1", Phase: "universe_reaction",
			OwnerKind: "universe", TargetKind: "party_group", GroupMode: "grouped", Source: "llm",
			AnchorTurnID: mainTurnID,
		}
		for _, r := range results {
			if r.Member > 0 {
				meta.TargetMembers = append(meta.TargetMembers, r.Member)
			}
			if r.DraftKey != "" {
				meta.ReplyToDraftKeys = append(meta.ReplyToDraftKeys, r.DraftKey)
			}
		}
		pos := mainPosition + float64(len(members)+1)*1000
		m.reserveUniverseDraft(ctx, chatID, groupID, "universe:1", pos, meta)
		return m.streamUniverse(ctx, chatID, groupID, "universe:1", pos, gen, msgs, meta, !specialized, emit)
	case UniverseResponseIndividual:
		limit := settings.ChainLimit
		if limit < 1 {
			limit = 1
		}
		for i, r := range results {
			if i >= limit {
				break
			}
			gen, err := m.prepareGenerationFor(ctx, chatID, settings.UniverseGeneration.Party.ConnectionID)
			if err != nil {
				return err
			}
			msgs, specialized, err := m.universeResponseMessages(ctx, chatID, universeResponseSingleParty, membersForResult(members, r), []partyResult{r}, mainReply)
			if err != nil {
				return err
			}
			if !specialized {
				m.applyCacheHints(ctx, chatID, gen, settings.UniverseGeneration.Party.ConnectionID)
			}
			slot := fmt.Sprintf("universe:%d", i+1)
			meta := storage.TurnMeta{
				GroupID: groupID, Slot: slot, Phase: "universe_reaction",
				OwnerKind: "universe", TargetKind: "party",
				TargetMember: r.Member, GroupMode: "individual", Source: "llm",
				AnchorTurnID: mainTurnID,
			}
			if r.DraftKey != "" {
				meta.ReplyToDraftKeys = []string{r.DraftKey}
			}
			pos := mainPosition + float64(len(members)+1+i)*1000
			m.reserveUniverseDraft(ctx, chatID, groupID, slot, pos, meta)
			if err := m.streamUniverse(ctx, chatID, groupID, slot, pos, gen, msgs, meta, !specialized, emit); err != nil {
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
// placeholder is dropped when the call fails, so the tail never keeps an
// empty reserved row.
func (m *Manager) streamUniverse(ctx context.Context, chatID int64, groupID, slot string, position float64, gen *generation, msgs []api.Message, meta storage.TurnMeta, rememberID bool, emit func(ReplyEvent) error) error {
	key := draftKeyFor(groupID, slot)
	if err := emit(ReplyEvent{Kind: ReplyEventPartyStart, Member: StreamUniverseReaction}); err != nil {
		_ = m.DeleteDraft(ctx, chatID, key)
		return err
	}
	var raw, thinking strings.Builder
	gate := newStreamGate(
		replyGateSink{emit: emit, member: StreamUniverseReaction, party: true},
		m.streamActionTags(),
		m.regexEngine(ctx, chatID).ResponseGates(regex.TargetToPartyResponse),
	)
	onDelta := func(delta api.Delta) error {
		if gen.noteDelta(delta) {
			return nil
		}
		if delta.Reasoning != "" {
			thinking.WriteString(delta.Reasoning)
			return emit(ReplyEvent{Kind: ReplyEventPartyReasoning, Member: StreamUniverseReaction, Text: delta.Reasoning})
		}
		if delta.Text == "" {
			return nil
		}
		raw.WriteString(delta.Text)
		return gate.Write(delta.Text)
	}
	gen.reasoning = ""
	gen.beginStream()
	var final string
	var err error
	if jobFromContext(ctx) != nil {
		final, err = m.jobs.call(ctx, gen, msgs, 0, nil, onDelta)
	} else {
		final, err = m.transport.Stream(ctx, gen.rc, gen.secret, msgs, gen.opts, onDelta)
	}
	if closeErr := gate.Close(); err == nil {
		err = closeErr
	}
	gen.endStream()
	if err != nil {
		_ = m.DeleteDraft(ctx, chatID, key)
		_ = emit(ReplyEvent{Kind: ReplyEventPartyError, Member: StreamUniverseReaction, Err: err})
		return nil
	}
	if rememberID {
		m.rememberResponseID(ctx, chatID, gen, gen.rc.ID, false)
	}
	gen.reasoning = thinking.String()
	if final == "" {
		final = raw.String()
	}
	promptMeta := m.promptMetaFor(ctx, chatID, gen, msgs, final)
	replyCtx := replyContextFromMeta(groupID, meta)
	blocks := m.extractReplyBlocks(ctx, chatID, final, false, replyCtx)
	text, commands := m.applyResponse(ctx, chatID, blocks.Visible, regex.TargetToPartyResponse)
	if strings.TrimSpace(text) == "" {
		// No reaction text (empty provider reply or a rule that removed it):
		// drop the reserved placeholder and write no turn, matching the party
		// path. A reaction is optional; it is not an error.
		_ = m.DeleteDraft(ctx, chatID, key)
		return emit(ReplyEvent{Kind: ReplyEventPartyDone, Member: StreamUniverseReaction, Text: ""})
	}
	if _, err := m.CreateDraft(ctx, chatID, DraftState{
		DraftKey: key, GroupID: groupID, Slot: slot, Kind: "universe_reaction",
		OwnerKind: "universe", TargetKind: meta.TargetKind,
		TargetMember: meta.TargetMember, TargetMembers: meta.TargetMembers,
		ReplyToDraftKeys: meta.ReplyToDraftKeys,
		Position:         position, AnchorTurnID: meta.AnchorTurnID,
		Variants: []string{text}, Reasons: []string{gen.reasoning},
		Index: 0, Dirty: true, CanRegenerate: true,
		Prompts: []*storage.PromptMeta{promptMeta},
		Meta:    withReasoning(meta, gen.reasoning),
	}); err != nil {
		_ = m.DeleteDraft(ctx, chatID, key)
		return err
	}
	m.runGeneratedCommands(ctx, chatID, commandAnchor(meta.AnchorTurnID), key, replyCtx, regex.TargetToPartyResponse, blocks, commands)
	return emit(ReplyEvent{Kind: ReplyEventPartyDone, Member: StreamUniverseReaction, Text: text})
}

// streamPartyRaw streams a grouped party generation as party events
// (member 0 = the group).
func (m *Manager) streamPartyRaw(ctx context.Context, chatID int64, gen *generation, msgs []api.Message, members []partyMember, emit func(ReplyEvent) error) (string, *storage.PromptMeta, error) {
	var raw, thinking strings.Builder
	onDelta := func(delta api.Delta) error {
		if gen.noteDelta(delta) {
			return nil
		}
		if delta.Reasoning != "" {
			thinking.WriteString(delta.Reasoning)
			return emit(ReplyEvent{Kind: ReplyEventPartyReasoning, Member: StreamPartyGroup, Text: delta.Reasoning})
		}
		if delta.Text == "" {
			return nil
		}
		raw.WriteString(delta.Text)
		return emit(ReplyEvent{Kind: ReplyEventPartyDelta, Member: StreamPartyGroup, Text: delta.Text})
	}
	gen.reasoning = ""
	gen.beginStream()
	var final string
	var err error
	if jobFromContext(ctx) != nil {
		job := jobFromContext(ctx)
		targets := make([]targetKey, 0, len(members))
		for _, pm := range members {
			targets = append(targets, targetKey{ChatID: job.ChatID, Member: pm.Row.ID, Type: OpChat})
		}
		final, err = m.jobs.call(ctx, gen, msgs, 0, targets, onDelta)
	} else {
		final, err = m.transport.Stream(ctx, gen.rc, gen.secret, msgs, gen.opts, onDelta)
	}
	gen.endStream()
	if err != nil {
		return "", nil, err
	}
	gen.reasoning = thinking.String()
	if final == "" {
		final = raw.String()
	}
	return final, m.promptMetaFor(ctx, chatID, gen, msgs, final), nil
}
