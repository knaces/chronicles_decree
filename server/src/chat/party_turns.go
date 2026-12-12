// Party generation phases: select members, generate reactions
// (individual/grouped), then run the universe reaction mode.
package chat

import (
	"context"
	"fmt"
	"math/rand/v2"
	"sort"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/regex"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
)

// partyMember joins a roster row, its config, and its character sheet.
type partyMember struct {
	Row  storage.PartyMember
	Cfg  PartyConfig
	Char character.Character
}

// partyResult is one generated party reaction. Skip means the member
// produced no turn (OFFSTAGE or an empty report).
type partyResult struct {
	Member   int64
	Name     string
	Text     string
	Skip     bool
	TurnID   int64
	DraftKey string
}

func (m *Manager) partyRand() float64 {
	if m.PartyRand != nil {
		return m.PartyRand()
	}
	return rand.Float64()
}

// partyRoster loads enabled, resolvable NPC members in id order. Presence is
// resolved by the trigger mode, not here: normal mode ignores it and sticky
// mode can bring a member back onstage during selection.
func (m *Manager) partyRoster(ctx context.Context, chatID int64) ([]partyMember, error) {
	rows, err := m.store.ListPartyMembers(ctx, chatID)
	if err != nil {
		return nil, err
	}
	out := make([]partyMember, 0, len(rows))
	for _, row := range rows {
		if row.ID == 0 || row.Persona < 1 {
			continue
		}
		cfg := ParsePartyConfig(row.Config)
		if !cfg.IsEnabled() {
			continue
		}
		if m.characters == nil {
			continue
		}
		ch, err := m.characters.Get(ctx, row.Persona)
		if err != nil {
			continue // dangling persona
		}
		out = append(out, partyMember{Row: row, Cfg: cfg, Char: ch})
	}
	return out, nil
}

// selectPartyMembers applies each member's trigger set and the party sort.
// Normal mode ORs the triggers independently. Sticky mode lets a keyword
// (or an already-toggled member) re-enter the scene, then gates the remaining
// triggers on presence.
func (m *Manager) selectPartyMembers(ctx context.Context, chatID int64, settings PartySettings, latestReply string) ([]partyMember, error) {
	roster, err := m.partyRoster(ctx, chatID)
	if err != nil {
		return nil, err
	}
	turns, err := m.store.ListChatTurns(ctx, chatID)
	if err != nil {
		return nil, err
	}
	counts := partyTurnCountsFor(turns)
	reply := strings.ToLower(latestReply)
	var chosen []partyMember
	for i := range roster {
		pm := &roster[i]
		present, entered := partyEntersScene(settings.TriggerMode, &pm.Cfg, reply)
		if entered {
			_ = m.setPartyPresent(ctx, chatID, pm.Row.ID, true)
		}
		if !present {
			continue
		}
		if resolvePartyToggle(&pm.Cfg, reply) {
			_ = m.setPartyToggleActive(ctx, chatID, pm.Row, true)
		}
		if partyTriggerFires(pm.Cfg, counts, reply, m.partyRand) {
			chosen = append(chosen, *pm)
		}
	}
	if len(chosen) == 0 {
		return nil, nil
	}
	if settings.Sort == PartySortRandom {
		m.shuffle(chosen)
	} else {
		sort.SliceStable(chosen, func(i, j int) bool { return chosen[i].Row.ID < chosen[j].Row.ID })
	}
	return chosen, nil
}

func (m *Manager) shuffle(items []partyMember) {
	for i := len(items) - 1; i > 0; i-- {
		j := int(m.partyRand() * float64(i+1))
		if j > i {
			j = i
		}
		items[i], items[j] = items[j], items[i]
	}
}

// reservePartySlot reserves one ordered slot before its call starts, so the
// tail can show ordered pending rows during streaming.
func (m *Manager) reservePartySlot(chatID int64, token string, pm partyMember, mainPosition float64, mainTurnID int64, seq int) {
	slot := fmt.Sprintf("party:%d", pm.Row.ID)
	meta := storage.TurnMeta{
		Slot: slot, Phase: "party",
		OwnerKind: "party", OwnerMember: pm.Row.ID,
		TargetKind: "universe", ReplyToTurnID: mainTurnID,
		AnchorTurnID: mainTurnID, Source: "llm",
	}
	m.turns.AddSlot(chatID, token, slot, pm.Row.ID, mainTurnID, nil,
		mainPosition+float64(seq)*1000, true, meta, "party", "assistant")
}

// runPartyPhases runs the party and universe phases after the main reply. The
// main reply is already committed; failures are reported and never roll it
// back. stages selects the phases: party runs only when stages.Party (and the
// settings stay enabled), the universe reaction only when stages.Followup and a
// party row was produced. token == "" means out-of-turn generation with no
// current-turn tracking.
func (m *Manager) runPartyPhases(ctx context.Context, chatID int64, token string, mainPosition float64, mainTurnID int64, latestReply string, stages StageMask, emit func(ReplyEvent) error) error {
	settings, err := m.EffectivePartySettings(ctx, chatID)
	if err != nil {
		return err
	}
	if !settings.Enabled || !stages.Party {
		return nil
	}
	members, err := m.selectPartyMembers(ctx, chatID, settings, latestReply)
	if err != nil {
		return err
	}
	if len(members) == 0 {
		return nil
	}
	turnMode := settings.PartyResponse == PartyResponseTurn
	if turnMode {
		// Turn-based individual generation picks one triggered member and
		// rotates by last-spoken order.
		sort.SliceStable(members, func(i, j int) bool {
			li, lj := lastSpoke(members[i].Cfg), lastSpoke(members[j].Cfg)
			if li != lj {
				return li < lj
			}
			return members[i].Row.ID < members[j].Row.ID
		})
		members = members[:1]
	}
	var turnNumber int64
	if turnMode {
		if turns, err := m.store.ListChatTurns(ctx, chatID); err == nil {
			turnNumber = int64(len(turns))
		}
	}
	// Reserve one ordered slot per selected member. Party slots and the
	// universe reaction use these slots, so placement follows the selected
	// (roster/sorted) order even when a grouped response writes characters
	// out of order or a member errors/offstages. Pending placeholders are
	// written up front so the UI can reserve height/order during streaming.
	memberSlot := make(map[int64]int, len(members))
	for i, pm := range members {
		memberSlot[pm.Row.ID] = i + 1
		m.reservePartySlot(chatID, token, pm, mainPosition, mainTurnID, i+1)
	}
	if !m.turnAlive(chatID, token) {
		return nil
	}

	var results []partyResult
	// A single triggered member uses the single-member prompt even when the
	// chat's response mode is grouped: the grouped `<turn>` wrapper only
	// makes sense with more than one character.
	single := settings.PartyResponse == PartyResponseIndividual || turnMode || len(members) == 1
	if single {
		for _, pm := range members {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if !m.turnAlive(chatID, token) {
				return nil
			}
			gen, err := m.preparePartyMemberGeneration(ctx, chatID, pm)
			if err != nil {
				_ = emit(ReplyEvent{Kind: ReplyEventPartyError, Member: pm.Row.ID, Err: err})
				m.turns.DropSlot(chatID, token, fmt.Sprintf("party:%d", pm.Row.ID))
				continue
			}
			built, err := m.partyMessages(ctx, chatID, settings, []partyMember{pm}, false, turnMainRef(mainTurnID), latestReply, gen.rc.ID)
			if err != nil {
				_ = emit(ReplyEvent{Kind: ReplyEventPartyError, Member: pm.Row.ID, Err: err})
				m.turns.DropSlot(chatID, token, fmt.Sprintf("party:%d", pm.Row.ID))
				continue
			}
			applyProfileHints(gen, built.payload)
			if err := emit(ReplyEvent{Kind: ReplyEventPartyStart, Member: pm.Row.ID}); err != nil {
				m.turns.DropSlot(chatID, token, fmt.Sprintf("party:%d", pm.Row.ID))
				return err
			}
			final, err := m.streamMember(ctx, chatID, gen, built.messages, pm.Row.ID, emit)
			if err != nil {
				_ = emit(ReplyEvent{Kind: ReplyEventPartyError, Member: pm.Row.ID, Err: err})
				m.turns.DropSlot(chatID, token, fmt.Sprintf("party:%d", pm.Row.ID))
				continue
			}
			m.rememberResponseID(ctx, chatID, gen, built.window)
			promptMeta := m.promptMetaFor(ctx, chatID, gen, built.messages, final)
			body, ok := partySingleText(final, pm)
			if !ok {
				m.turns.DropSlot(chatID, token, fmt.Sprintf("party:%d", pm.Row.ID))
				_ = emit(ReplyEvent{Kind: ReplyEventPartyDone, Member: pm.Row.ID, Text: ""})
				continue
			}
			res, err := m.commitPartyText(ctx, chatID, pm, body, token, mainPosition, mainTurnID, memberSlot[pm.Row.ID], gen.reasoning, promptMeta)
			if err != nil {
				_ = emit(ReplyEvent{Kind: ReplyEventPartyError, Member: pm.Row.ID, Err: err})
				m.turns.DropSlot(chatID, token, fmt.Sprintf("party:%d", pm.Row.ID))
				continue
			}
			if res.Skip {
				m.turns.DropSlot(chatID, token, fmt.Sprintf("party:%d", pm.Row.ID))
				_ = emit(ReplyEvent{Kind: ReplyEventPartyDone, Member: pm.Row.ID, Text: ""})
				continue
			}
			results = append(results, res)
			if turnMode {
				_ = m.recordLastSpoke(ctx, chatID, pm.Row, turnNumber)
			}
			_ = emit(ReplyEvent{Kind: ReplyEventPartyDone, Member: pm.Row.ID, Text: res.Text})
		}
	} else {
		discardAll := func() {
			for _, pm := range members {
				m.turns.DropSlot(chatID, token, fmt.Sprintf("party:%d", pm.Row.ID))
			}
		}
		if !m.turnAlive(chatID, token) {
			discardAll()
			return nil
		}
		groupPosition := mainPosition + float64(len(members))*1000 + 500
		gen, err := m.partyGroupGeneration(ctx, chatID, settings)
		if err != nil {
			_ = emit(ReplyEvent{Kind: ReplyEventPartyError, Member: StreamPartyGroup, Err: err})
			discardAll()
			return nil
		}
		built, err := m.partyMessages(ctx, chatID, settings, members, true, turnMainRef(mainTurnID), latestReply, gen.rc.ID)
		if err != nil {
			_ = emit(ReplyEvent{Kind: ReplyEventPartyError, Member: StreamPartyGroup, Err: err})
			discardAll()
			return nil
		}
		applyProfileHints(gen, built.payload)
		// The group slot exists before party_start so the start event binds to
		// it and every path terminates it.
		m.turns.AddSlot(chatID, token, "party:group", StreamPartyGroup, mainTurnID, nil,
			groupPosition, true, storage.TurnMeta{
				Slot: "party:group", Phase: "party",
				OwnerKind: "party", TargetKind: "universe", AnchorTurnID: mainTurnID,
			}, "party", "assistant")
		if err := emit(ReplyEvent{Kind: ReplyEventPartyStart, Member: StreamPartyGroup}); err != nil {
			m.turns.DropSlot(chatID, token, "party:group")
			discardAll()
			return err
		}
		final, promptMeta, err := m.streamPartyRaw(ctx, chatID, gen, built.messages, members, emit)
		if err != nil {
			_ = emit(ReplyEvent{Kind: ReplyEventPartyError, Member: StreamPartyGroup, Err: err})
			discardAll()
			m.turns.DropSlot(chatID, token, "party:group")
			return nil
		}
		m.rememberResponseID(ctx, chatID, gen, built.window)
		sections := parseGroupSections(final)
		if len(sections) == 0 && strings.TrimSpace(final) != "" {
			// C-1: a malformed grouped response commits its raw text as one
			// generic party row so nothing is silently lost; the job still ends
			// error so the client sees the parse failure. Never fabricate a
			// speaker.
			for _, pm := range members {
				m.turns.DropSlot(chatID, token, fmt.Sprintf("party:%d", pm.Row.ID))
			}
			_, ok, commitErr := m.commitReplySlot(ctx, chatID, token, "party:group", "assistant", nil, final, "party",
				storage.TurnMeta{
					Slot: "party:group", Phase: "party", OwnerKind: "party",
					TargetKind: "universe", AnchorTurnID: mainTurnID,
				}, nil, groupPosition)
			if commitErr != nil {
				m.turns.DropSlot(chatID, token, "party:group")
				return commitErr
			}
			if !ok {
				m.turns.DropSlot(chatID, token, "party:group")
			}
			return fmt.Errorf("%w: grouped party response did not parse", apperr.ErrUpstream)
		}
		filled := make(map[int64]bool, len(members))
		for _, section := range sections {
			pm, ok := matchMember(members, section.Name)
			if !ok {
				continue
			}
			res, err := m.commitPartyText(ctx, chatID, pm, section.Text, token, mainPosition, mainTurnID, memberSlot[pm.Row.ID], "", promptMeta)
			if err != nil {
				_ = emit(ReplyEvent{Kind: ReplyEventPartyError, Member: pm.Row.ID, Err: err})
				m.turns.DropSlot(chatID, token, fmt.Sprintf("party:%d", pm.Row.ID))
				continue
			}
			if res.Skip {
				m.turns.DropSlot(chatID, token, fmt.Sprintf("party:%d", pm.Row.ID))
				_ = emit(ReplyEvent{Kind: ReplyEventPartyDone, Member: pm.Row.ID, Text: ""})
				continue
			}
			filled[pm.Row.ID] = true
			results = append(results, res)
			_ = emit(ReplyEvent{Kind: ReplyEventPartyDone, Member: pm.Row.ID, Text: res.Text})
		}
		// A grouped reply can omit or offstage a selected member; drop any
		// placeholder that never became a row.
		for _, pm := range members {
			if !filled[pm.Row.ID] {
				m.turns.DropSlot(chatID, token, fmt.Sprintf("party:%d", pm.Row.ID))
			}
		}
		m.turns.DropSlot(chatID, token, "party:group")
	}

	if ctx.Err() != nil {
		return ctx.Err()
	}
	if len(results) == 0 {
		return nil
	}
	// Universe reactions follow the selected party order, not the order a
	// grouped model happened to write its sections in.
	sort.SliceStable(results, func(i, j int) bool {
		return memberSlot[results[i].Member] < memberSlot[results[j].Member]
	})
	if !stages.Followup {
		return nil
	}
	return m.runUniversePhase(ctx, chatID, token, mainPosition, mainTurnID, settings, members, results, latestReply, emit)
}

func matchMember(members []partyMember, name string) (partyMember, bool) {
	name = strings.TrimSpace(name)
	for _, pm := range members {
		if strings.EqualFold(strings.TrimSpace(identity.DisplayName(pm.Char.Name)), name) ||
			strings.EqualFold(strings.TrimSpace(pm.Char.Name), name) {
			return pm, true
		}
	}
	return partyMember{}, false
}

// partySingleText resolves one member's response through the same <turn>
// parser as grouped calls. A response without any turn block is accepted as
// compatibility, but a turn block for another member never gets attributed to
// this one. An empty block is a silent turn and yields an empty body.
func partySingleText(raw string, pm partyMember) (string, bool) {
	sections := parseGroupSections(raw)
	if len(sections) == 0 {
		return strings.TrimSpace(raw), true
	}
	for _, section := range sections {
		if _, ok := matchMember([]partyMember{pm}, section.Name); ok {
			return section.Text, true
		}
	}
	return "", false
}

// commitPartyText applies outbound regex, persists the turn, and records
// the member's last turn. A bare OFFSTAGE (individual) or an OFFSTAGE turn
// body (grouped) marks the member absent without a turn. Empty or
// regex-emptied text also produces no turn, so a silent character never
// becomes an empty history row. Presence only affects sticky-mode selection.
func (m *Manager) commitPartyText(ctx context.Context, chatID int64, pm partyMember, raw, token string, mainPosition float64, mainTurnID int64, seq int, reasoning string, prompt *storage.PromptMeta) (partyResult, error) {
	body := strings.TrimSpace(raw)
	if strings.EqualFold(body, "OFFSTAGE") {
		if err := m.markOffstage(ctx, chatID, pm); err != nil {
			return partyResult{}, err
		}
		return partyResult{Member: pm.Row.ID, Name: identity.DisplayName(pm.Char.Name), Skip: true}, nil
	}
	if body == "" {
		return partyResult{Member: pm.Row.ID, Name: identity.DisplayName(pm.Char.Name), Skip: true}, nil
	}
	slot := fmt.Sprintf("party:%d", pm.Row.ID)
	meta := storage.TurnMeta{
		Slot: slot, Phase: "party",
		OwnerKind: "party", OwnerMember: pm.Row.ID,
		TargetKind: "universe", ReplyToTurnID: mainTurnID,
		AnchorTurnID: mainTurnID, Source: "llm",
	}
	replyCtx := replyContextFromMeta(meta)
	blocks := m.runReplyActions(ctx, chatID, body, false, replyCtx)
	text, commands := m.applyResponse(ctx, chatID, blocks.Visible, regex.TargetToPartyGeneration)
	if strings.TrimSpace(text) == "" {
		return partyResult{Member: pm.Row.ID, Name: identity.DisplayName(pm.Char.Name), Skip: true}, nil
	}
	meta = withReasoning(meta, reasoning)
	member := pm.Row.ID
	row, ok, err := m.commitReplySlot(ctx, chatID, token, slot, "assistant", &member, text, "party", meta, prompt, mainPosition+float64(seq)*1000)
	if err != nil {
		return partyResult{}, err
	}
	if !ok {
		return partyResult{Member: pm.Row.ID, Name: identity.DisplayName(pm.Char.Name), Skip: true}, nil
	}
	m.runGeneratedCommands(ctx, chatID, &row.ID, replyCtx, regex.TargetToPartyGeneration, blocks, commands)
	return partyResult{Member: pm.Row.ID, Name: identity.DisplayName(pm.Char.Name), Text: text, TurnID: row.ID}, nil
}

// markOffstage sets state.present=false without dropping other keys.
func (m *Manager) markOffstage(ctx context.Context, chatID int64, pm partyMember) error {
	if err := m.mutatePartyConfig(ctx, chatID, pm.Row.ID, func(raw map[string]any) {
		nestedMap(raw, "state")["present"] = false
		// OFFSTAGE also disables a toggled trigger until it is re-enabled.
		if triggers, ok := raw["triggers"].(map[string]any); ok {
			if toggle, ok := triggers["toggle"].(map[string]any); ok {
				toggle["active"] = false
			}
		}
	}); err != nil {
		return err
	}
	m.notify(chatID, scroll.Change{Kind: scroll.ChangeParty})
	return nil
}
