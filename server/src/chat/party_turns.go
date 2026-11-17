// Party generation phases: select members, generate reactions
// (individual/grouped), then run the universe reaction mode.
package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"sort"
	"strings"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/macros"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/summarizer"
)

// partyMember joins a roster row, its config, and its character sheet.
type partyMember struct {
	Row  storage.PartyMember
	Cfg  PartyConfig
	Char character.Character
}

// partyResult is one generated party reaction.
type partyResult struct {
	Member   int64
	Name     string
	Text     string
	Offstage bool
	TurnID   int64
	DraftKey string
}

func (m *Manager) partyRand() float64 {
	if m.PartyRand != nil {
		return m.PartyRand()
	}
	return rand.Float64()
}

// partyNames maps party ids to character names (speaker tags).
func (m *Manager) partyNames(ctx context.Context, chatID int64) (map[int64]string, error) {
	roster, err := m.partyRoster(ctx, chatID)
	if err != nil {
		return nil, err
	}
	names := make(map[int64]string, len(roster))
	for _, pm := range roster {
		names[pm.Row.ID] = identity.DisplayName(pm.Char.Name)
	}
	return names, nil
}

// partyRoster loads enabled, resolvable NPC members in id order.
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
		if !cfg.IsEnabled() || !partyPresent(cfg) {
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
	var rr []partyMember
	for _, pm := range roster {
		if pm.Cfg.Triggers != nil {
			if resolvePartyToggle(&pm.Cfg, reply) {
				_ = m.setPartyToggleActive(ctx, chatID, pm.Row, true)
			}
			if partyTriggerFires(pm.Cfg, counts, reply, m.partyRand) {
				chosen = append(chosen, pm)
			}
			continue
		}
		switch pm.Cfg.Trigger {
		case "", PartyTriggerAlways:
			chosen = append(chosen, pm)
		case PartyTriggerProbability:
			if m.partyRand() < pm.Cfg.Probability {
				chosen = append(chosen, pm)
			}
		case PartyTriggerKeyword:
			if keywordMatch(reply, pm.Cfg.Keywords) {
				chosen = append(chosen, pm)
			}
		case PartyTriggerRoundRobin:
			rr = append(rr, pm)
		}
	}
	if len(rr) > 0 {
		sort.SliceStable(rr, func(i, j int) bool {
			li, lj := lastSpoke(rr[i].Cfg), lastSpoke(rr[j].Cfg)
			if li != lj {
				return li < lj
			}
			return rr[i].Row.ID < rr[j].Row.ID
		})
		chosen = append(chosen, rr[0])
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

// partyTurnCounts is the cadence input for turn-counter triggers.
type partyTurnCounts struct {
	Universe int
	Round    int
	Any      int
}

func partyTurnCountsFor(turns []storage.ChatTurn) partyTurnCounts {
	counts := partyTurnCounts{Any: len(turns)}
	for _, turn := range turns {
		if turn.Role == "user" {
			counts.Round++
		}
		if turn.Role == "assistant" && turn.Member == nil && turn.Origin != "party" {
			counts.Universe++
		}
	}
	return counts
}

func (c partyTurnCounts) basis(name string) int {
	switch name {
	case PartyTurnBasisUniverse:
		return c.Universe
	case PartyTurnBasisRound:
		return c.Round
	default:
		return c.Any
	}
}

// resolvePartyToggle activates a toggled trigger when its keywords appear.
// It returns true when the active state changed and needs persisting.
func resolvePartyToggle(cfg *PartyConfig, reply string) bool {
	if cfg.Triggers == nil || cfg.Triggers.Toggle == nil {
		return false
	}
	toggle := cfg.Triggers.Toggle
	if toggle.Active || !keywordMatch(reply, toggle.Keywords) {
		return false
	}
	toggle.Active = true
	return true
}

// partyTriggerFires ORs every concurrent trigger. Legacy trigger fields
// are handled by the caller when Triggers is nil.
func partyTriggerFires(cfg PartyConfig, counts partyTurnCounts, reply string, rand func() float64) bool {
	triggers := cfg.Triggers
	if triggers == nil {
		return false
	}
	if turn := triggers.Turn; turn != nil && turn.Every > 0 {
		count := counts.basis(turn.Basis)
		if count > 0 && (turn.Every == 1 || count%turn.Every == 0) {
			return true
		}
	}
	if prob := triggers.Probability; prob != nil && prob.Chance > 0 && rand() < prob.Chance {
		return true
	}
	if keywords := triggers.Keywords; keywords != nil && keywordMatch(reply, keywords.Keywords) {
		return true
	}
	if toggle := triggers.Toggle; toggle != nil && toggle.Active {
		return true
	}
	return false
}

// setPartyToggleActive persists the toggled-trigger state without dropping
// unknown config keys.
func (m *Manager) setPartyToggleActive(ctx context.Context, chatID int64, row storage.PartyMember, active bool) error {
	raw := partyConfigMap(row.Config)
	triggers, _ := raw["triggers"].(map[string]any)
	if triggers == nil {
		triggers = map[string]any{}
		raw["triggers"] = triggers
	}
	toggle, _ := triggers["toggle"].(map[string]any)
	if toggle == nil {
		toggle = map[string]any{}
		triggers["toggle"] = toggle
	}
	toggle["active"] = active
	return m.putPartyConfig(ctx, chatID, row, raw)
}

// recordLastSpoke marks when a turn-based member last spoke.
func (m *Manager) recordLastSpoke(ctx context.Context, chatID int64, row storage.PartyMember, turn int64) error {
	raw := partyConfigMap(row.Config)
	state, _ := raw["state"].(map[string]any)
	if state == nil {
		state = map[string]any{}
		raw["state"] = state
	}
	state["last_spoke_turn"] = turn
	return m.putPartyConfig(ctx, chatID, row, raw)
}

func partyConfigMap(raw string) map[string]any {
	out := map[string]any{}
	if strings.TrimSpace(raw) != "" {
		_ = json.Unmarshal([]byte(raw), &out)
	}
	return out
}

func (m *Manager) putPartyConfig(ctx context.Context, chatID int64, row storage.PartyMember, raw map[string]any) error {
	b, err := json.Marshal(raw)
	if err != nil {
		return err
	}
	return m.store.PutPartyMember(ctx, chatID, storage.PartyMember{
		ID: row.ID, Persona: row.Persona, Config: string(b),
	})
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

func keywordMatch(text string, keywords []string) bool {
	for _, kw := range keywords {
		kw = strings.ToLower(strings.TrimSpace(kw))
		if kw != "" && strings.Contains(text, kw) {
			return true
		}
	}
	return false
}

func lastSpoke(cfg PartyConfig) int64 {
	if cfg.State == nil {
		return 0
	}
	switch v := cfg.State["last_spoke_turn"].(type) {
	case float64:
		return int64(v)
	case int64:
		return v
	case int:
		return int64(v)
	}
	return 0
}

// partyPresent resolves state.present (default true). OFFSTAGE clears it.
func partyPresent(cfg PartyConfig) bool {
	if cfg.State == nil {
		return true
	}
	if v, ok := cfg.State["present"].(bool); ok {
		return v
	}
	return true
}

// runPartyPhases runs the party and universe phases after the main
// reply. The main reply is already committed; failures are reported and
// never roll it back.
func (m *Manager) runPartyPhases(ctx context.Context, chatID int64, groupID, mainKey string, mainPosition float64, mainTurnID int64, latestReply string, emit func(ReplyEvent) error) error {
	settings, err := m.EffectivePartySettings(ctx, chatID)
	if err != nil || !settings.Enabled {
		return nil
	}
	members, err := m.selectPartyMembers(ctx, chatID, settings, latestReply)
	if err != nil || len(members) == 0 {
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

	var results []partyResult
	if settings.PartyResponse == PartyResponseIndividual || turnMode {
		for _, pm := range members {
			gen, err := m.preparePartyMemberGeneration(ctx, chatID, pm)
			if err != nil {
				_ = emit(ReplyEvent{Kind: ReplyEventPartyError, Member: pm.Row.ID, Err: err})
				continue
			}
			msgs, err := m.partyMessages(ctx, chatID, settings, []partyMember{pm}, false, latestReply)
			if err != nil {
				_ = emit(ReplyEvent{Kind: ReplyEventPartyError, Member: pm.Row.ID, Err: err})
				continue
			}
			if err := emit(ReplyEvent{Kind: ReplyEventPartyStart, Member: pm.Row.ID}); err != nil {
				return err
			}
			final, err := m.streamMember(ctx, gen, msgs, pm.Row.ID, emit)
			if err != nil {
				_ = emit(ReplyEvent{Kind: ReplyEventPartyError, Member: pm.Row.ID, Err: err})
				continue
			}
			res, err := m.commitPartyText(ctx, chatID, pm, final, groupID, mainKey, mainPosition, mainTurnID, len(results)+1, gen.reasoning)
			if err != nil {
				_ = emit(ReplyEvent{Kind: ReplyEventPartyError, Member: pm.Row.ID, Err: err})
				continue
			}
			if res.Offstage {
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
		gen, err := m.partyGroupGeneration(ctx, chatID, settings)
		if err != nil {
			_ = emit(ReplyEvent{Kind: ReplyEventPartyError, Err: err})
			return nil
		}
		msgs, err := m.partyMessages(ctx, chatID, settings, members, true, latestReply)
		if err != nil {
			_ = emit(ReplyEvent{Kind: ReplyEventPartyError, Err: err})
			return nil
		}
		if err := emit(ReplyEvent{Kind: ReplyEventPartyStart}); err != nil {
			return err
		}
		final, err := m.streamPartyRaw(ctx, gen, msgs, members, emit)
		if err != nil {
			_ = emit(ReplyEvent{Kind: ReplyEventPartyError, Err: err})
			return nil
		}
		for _, section := range parseGroupSections(final) {
			pm, ok := matchMember(members, section.Name)
			if !ok {
				continue
			}
			res, err := m.commitPartyText(ctx, chatID, pm, section.Text, groupID, mainKey, mainPosition, mainTurnID, len(results)+1, "")
			if err != nil {
				_ = emit(ReplyEvent{Kind: ReplyEventPartyError, Member: pm.Row.ID, Err: err})
				continue
			}
			if res.Offstage {
				_ = emit(ReplyEvent{Kind: ReplyEventPartyDone, Member: pm.Row.ID, Text: ""})
				continue
			}
			results = append(results, res)
			_ = emit(ReplyEvent{Kind: ReplyEventPartyDone, Member: pm.Row.ID, Text: res.Text})
		}
	}

	if len(results) == 0 {
		return nil
	}
	return m.runUniversePhase(ctx, chatID, groupID, mainPosition, settings, members, results, latestReply, emit)
}

func matchMember(members []partyMember, name string) (partyMember, bool) {
	name = strings.TrimSpace(name)
	for _, pm := range members {
		if strings.EqualFold(strings.TrimSpace(identity.DisplayName(pm.Char.Name)), name) {
			return pm, true
		}
	}
	return partyMember{}, false
}

// commitPartyText applies outbound regex, persists the turn, and records
// the member's last turn. A bare OFFSTAGE (individual) or an OFFSTAGE
// turn body (grouped) marks the member present=false without a turn.
func (m *Manager) commitPartyText(ctx context.Context, chatID int64, pm partyMember, raw, groupID, mainKey string, mainPosition float64, mainTurnID int64, seq int, reasoning string) (partyResult, error) {
	body := strings.TrimSpace(raw)
	if strings.EqualFold(body, "OFFSTAGE") {
		if err := m.markOffstage(ctx, chatID, pm); err != nil {
			return partyResult{}, err
		}
		return partyResult{Member: pm.Row.ID, Name: identity.DisplayName(pm.Char.Name), Offstage: true}, nil
	}
	if body == "" {
		return partyResult{}, fmt.Errorf("chat: empty party response")
	}
	summary, stripped := summarizer.Extract(body)
	text := m.applyOutbound(ctx, chatID, stripped)
	if strings.TrimSpace(text) == "" {
		return partyResult{}, fmt.Errorf("chat: empty party response")
	}
	slot := fmt.Sprintf("party:%d", pm.Row.ID)
	key := draftKeyFor(groupID, slot)
	meta := storage.TurnMeta{
		GroupID: groupID, Slot: slot, Phase: "party",
		OwnerKind: "party", OwnerMember: pm.Row.ID,
		TargetKind: "universe", ReplyToTurnID: mainTurnID,
		ReplyToDraftKeys: []string{mainKey},
		AnchorTurnID:     mainTurnID, Source: "llm",
	}
	_, err := m.CreateDraft(ctx, chatID, DraftState{
		DraftKey: key, GroupID: groupID, Slot: slot, Kind: "party",
		OwnerKind: "party", OwnerMember: pm.Row.ID, TargetKind: "universe",
		ReplyToDraftKeys: []string{mainKey}, TargetTurnID: mainTurnID,
		Position: mainPosition + float64(seq)*1000, AnchorTurnID: mainTurnID,
		Variants: []string{text}, Reasons: []string{reasoning},
		Summaries: []string{summary}, Index: 0, Dirty: true, CanRegenerate: true,
		Meta: withReasoning(meta, reasoning),
	})
	if err != nil {
		return partyResult{}, err
	}
	return partyResult{Member: pm.Row.ID, Name: identity.DisplayName(pm.Char.Name), Text: text, DraftKey: key}, nil
}

// markOffstage sets state.present=false without dropping other keys.
func (m *Manager) markOffstage(ctx context.Context, chatID int64, pm partyMember) error {
	raw := partyConfigMap(pm.Row.Config)
	state, _ := raw["state"].(map[string]any)
	if state == nil {
		state = map[string]any{}
	}
	state["present"] = false
	raw["state"] = state
	// OFFSTAGE also disables a toggled trigger until it is re-enabled.
	if triggers, ok := raw["triggers"].(map[string]any); ok {
		if toggle, ok := triggers["toggle"].(map[string]any); ok {
			toggle["active"] = false
		}
	}
	if err := m.putPartyConfig(ctx, chatID, pm.Row, raw); err != nil {
		return err
	}
	m.notify(chatID, scroll.Change{Kind: scroll.ChangeParty})
	return nil
}

// buildPartyHistoryMessages returns only chat history for party
// generation: summary head plus chat turns. Universe static blocks,
// normal instructions/post instructions, lorebook, promptbook, and
// chat-defines are deliberately excluded; the party prompt supplies
// its own instructions and character sheet.
func (m *Manager) buildPartyHistoryMessages(ctx context.Context, chatID int64) ([]api.Message, error) {
	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		return nil, err
	}
	filtered := make([]scroll.Block, 0, len(payload.Blocks))
	for _, block := range payload.Blocks {
		if block.Source == scroll.SourceSummaryHead || block.Source == scroll.SourceChatTurn {
			filtered = append(filtered, block)
		}
	}
	names, err := m.partyNames(ctx, chatID)
	if err != nil {
		return nil, err
	}
	return messagesFromPayload(
		scroll.Payload{Blocks: filtered},
		names,
		m.regexEngine(ctx, chatID),
		m.profileName(ctx),
	), nil
}

// partyMessages builds the provider messages for one member or a group:
//
//	[system] base + profile/chat appends
//	[system] character definition / cast
//	[assistant/user] chat history + current main reply draft
//	[user] post appends + generation directive
func (m *Manager) partyMessages(ctx context.Context, chatID int64, settings PartySettings, members []partyMember, grouped bool, mainReply string) ([]api.Message, error) {
	history, err := m.buildPartyHistoryMessages(ctx, chatID)
	if err != nil {
		return nil, err
	}

	pre := strings.TrimSpace(settings.PartySingleResponsePre)
	post := strings.TrimSpace(settings.PartySingleResponsePost)
	if grouped {
		pre = strings.TrimSpace(settings.PartyGroupResponsePre)
		post = strings.TrimSpace(settings.PartyGroupResponsePost)
	}

	userName := m.profileName(ctx)
	partyCtx := identity.DisplayName(members[0].Char.Name)
	names := make([]string, 0, len(members))
	for _, pm := range members {
		names = append(names, identity.DisplayName(pm.Char.Name))
	}
	if grouped {
		partyCtx = strings.Join(names, ", ")
	}
	pre = macros.ExpandUser(macros.ExpandParty(pre, partyCtx), userName)
	post = macros.ExpandUser(macros.ExpandParty(post, partyCtx), userName)

	participants := make([]character.Participant, 0, len(members))
	for _, pm := range members {
		participants = append(participants, character.Participant{Character: pm.Char})
	}

	msgs := make([]api.Message, 0, len(history)+3)
	if strings.TrimSpace(pre) != "" {
		msgs = append(msgs, api.Message{Role: "system", Content: strings.TrimSpace(pre)})
	}
	if definition := strings.TrimSpace(macros.ExpandUser(character.RenderParty(participants), userName)); definition != "" {
		msgs = append(msgs, api.Message{Role: "system", Content: definition})
	}
	msgs = append(msgs, history...)
	// The main reply is still a transient draft while party generation
	// runs; inject it so the member reacts to the current scene reply.
	if reply := strings.TrimSpace(mainReply); reply != "" {
		msgs = append(msgs, api.Message{Role: "assistant", Content: reply})
	}

	var directive string
	if grouped {
		directive = "Continue the scene. Write one short reaction for each character: " +
			strings.Join(names, ", ") +
			". Wrap every reaction in its own <turn character=\"Name\">...</turn> block, " +
			"using the character's exact name. Put OFFSTAGE inside the block if the character is not present. " +
			"Do not add text outside the turn blocks."
	} else {
		directive = "Continue the scene. Write " + identity.DisplayName(members[0].Char.Name) +
			"'s next reaction in character. Reply with the response text only; " +
			"write OFFSTAGE alone if the character is not present."
	}
	tail := strings.TrimSpace(post)
	if tail != "" {
		tail += "\n\n"
	}
	tail += directive
	// Keep the final role user. Merge with the current user prompt when
	// history already ends on a user turn.
	if n := len(msgs); n > 0 && msgs[n-1].Role == "user" {
		msgs[n-1].Content = strings.TrimRight(msgs[n-1].Content, "\n") + "\n\n" + tail
	} else {
		msgs = append(msgs, api.Message{Role: "user", Content: tail})
	}
	return msgs, nil
}

// partyMessagesForMember is used by per-member regeneration.
func (m *Manager) partyMessagesForMember(ctx context.Context, chatID, member int64, grouped bool, mainReply string) ([]api.Message, error) {
	settings, err := m.EffectivePartySettings(ctx, chatID)
	if err != nil {
		return nil, err
	}
	roster, err := m.partyRoster(ctx, chatID)
	if err != nil {
		return nil, err
	}
	for _, pm := range roster {
		if pm.Row.ID == member {
			return m.partyMessages(ctx, chatID, settings, []partyMember{pm}, grouped, mainReply)
		}
	}
	return nil, fmt.Errorf("%w: party member %d not found", apperr.ErrValidation, member)
}

// preparePartyMemberGeneration resolves the single-member connection:
// member card > chat party-response override > user default > chat.
func (m *Manager) preparePartyMemberGeneration(ctx context.Context, chatID int64, pm partyMember) (*generation, error) {
	if pm.Cfg.ConnectionID > 0 {
		return m.prepareGenerationFor(ctx, chatID, pm.Cfg.ConnectionID)
	}
	settings, err := m.EffectivePartySettings(ctx, chatID)
	if err != nil {
		return nil, err
	}
	connID := settings.PartyResponseConnectionID
	gen, err := m.prepareGenerationFor(ctx, chatID, connID)
	if err != nil && connID > 0 {
		// An inherited default may be stale after a connection delete;
		// fall back to the chat connection at generation time.
		if fallback, ferr := m.prepareGenerationFor(ctx, chatID, 0); ferr == nil {
			return fallback, nil
		}
	}
	return gen, err
}

// preparePartyGeneration resolves a member's connection for regeneration.
func (m *Manager) preparePartyGeneration(ctx context.Context, chatID, member int64) (*generation, error) {
	roster, err := m.partyRoster(ctx, chatID)
	if err != nil {
		return nil, err
	}
	for _, pm := range roster {
		if pm.Row.ID == member {
			return m.preparePartyMemberGeneration(ctx, chatID, pm)
		}
	}
	return nil, fmt.Errorf("%w: party member %d not found", apperr.ErrValidation, member)
}

// partyGroupGeneration resolves the grouped-party connection:
// group_connection=chat uses the chat connection; party uses the chat
// override > user party-generation default > chat connection.
func (m *Manager) partyGroupGeneration(ctx context.Context, chatID int64, settings PartySettings) (*generation, error) {
	connID := int64(0)
	if settings.GroupConnection == PartyConnParty {
		connID = settings.PartyGenerationConnectionID
	}
	gen, err := m.prepareGenerationFor(ctx, chatID, connID)
	if err != nil && connID > 0 {
		if fallback, ferr := m.prepareGenerationFor(ctx, chatID, 0); ferr == nil {
			return fallback, nil
		}
	}
	return gen, err
}

// runUniversePhase reacts to the party results. user mode makes no
// call: the next user prompt carries the deferred notice instead.
func (m *Manager) runUniversePhase(ctx context.Context, chatID int64, groupID string, mainPosition float64, settings PartySettings, members []partyMember, results []partyResult, mainReply string, emit func(ReplyEvent) error) error {
	switch settings.UniverseResponse {
	case UniverseResponseUser:
		return nil
	case UniverseResponseGrouped:
		gen, err := m.prepareGenerationFor(ctx, chatID, 0)
		if err != nil {
			_ = emit(ReplyEvent{Kind: ReplyEventPartyError, Err: err})
			return nil
		}
		msgs, err := m.universeResponseMessages(ctx, chatID, universeResponseGroupParty, members, results, mainReply)
		if err != nil {
			return nil
		}
		meta := storage.TurnMeta{
			GroupID: groupID, Slot: "universe:1", Phase: "universe_reaction",
			OwnerKind: "universe", TargetKind: "party_group", GroupMode: "grouped", Source: "llm",
		}
		for _, r := range results {
			if r.Member > 0 {
				meta.TargetMembers = append(meta.TargetMembers, r.Member)
			}
			if r.DraftKey != "" {
				meta.ReplyToDraftKeys = append(meta.ReplyToDraftKeys, r.DraftKey)
			}
		}
		pos := mainPosition + float64(len(results)+1)*1000
		return m.streamUniverse(ctx, chatID, groupID, "universe:1", pos, gen, msgs, meta, emit)
	case UniverseResponseIndividual:
		limit := settings.ChainLimit
		if limit < 1 {
			limit = 1
		}
		for i, r := range results {
			if i >= limit {
				break
			}
			gen, err := m.prepareGenerationFor(ctx, chatID, 0)
			if err != nil {
				_ = emit(ReplyEvent{Kind: ReplyEventPartyError, Err: err})
				return nil
			}
			msgs, err := m.universeResponseMessages(ctx, chatID, universeResponseSingleParty, membersForResult(members, r), []partyResult{r}, mainReply)
			if err != nil {
				return nil
			}
			slot := fmt.Sprintf("universe:%d", i+1)
			meta := storage.TurnMeta{
				GroupID: groupID, Slot: slot, Phase: "universe_reaction",
				OwnerKind: "universe", TargetKind: "party",
				TargetMember: r.Member, GroupMode: "individual", Source: "llm",
			}
			if r.DraftKey != "" {
				meta.ReplyToDraftKeys = []string{r.DraftKey}
			}
			pos := mainPosition + float64(len(results)+1+i)*1000
			if err := m.streamUniverse(ctx, chatID, groupID, slot, pos, gen, msgs, meta, emit); err != nil {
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

// streamUniverse streams a universe reaction as party events.
func (m *Manager) streamUniverse(ctx context.Context, chatID int64, groupID, slot string, position float64, gen *generation, msgs []api.Message, meta storage.TurnMeta, emit func(ReplyEvent) error) error {
	if err := emit(ReplyEvent{Kind: ReplyEventPartyStart}); err != nil {
		return err
	}
	var raw, thinking strings.Builder
	onDelta := func(delta api.Delta) error {
		if delta.Reasoning != "" {
			thinking.WriteString(delta.Reasoning)
			return emit(ReplyEvent{Kind: ReplyEventPartyReasoning, Text: delta.Reasoning})
		}
		if delta.Text == "" {
			return nil
		}
		raw.WriteString(delta.Text)
		return emit(ReplyEvent{Kind: ReplyEventPartyDelta, Text: delta.Text})
	}
	gen.reasoning = ""
	var final string
	var err error
	if jobFromContext(ctx) != nil {
		final, err = m.jobs.call(ctx, gen, msgs, 0, nil, onDelta)
	} else {
		final, err = m.transport.Stream(ctx, gen.rc, gen.secret, msgs, gen.opts, onDelta)
	}
	if err != nil {
		_ = emit(ReplyEvent{Kind: ReplyEventPartyError, Err: err})
		return nil
	}
	gen.reasoning = thinking.String()
	if final == "" {
		final = raw.String()
	}
	summary, stripped := summarizer.Extract(final)
	text := m.applyOutbound(ctx, chatID, stripped)
	key := draftKeyFor(groupID, slot)
	if _, err := m.CreateDraft(ctx, chatID, DraftState{
		DraftKey: key, GroupID: groupID, Slot: slot, Kind: "universe_reaction",
		OwnerKind: "universe", TargetKind: meta.TargetKind,
		TargetMember: meta.TargetMember, TargetMembers: meta.TargetMembers,
		ReplyToDraftKeys: meta.ReplyToDraftKeys,
		Position:         position, AnchorTurnID: meta.AnchorTurnID,
		Variants: []string{text}, Reasons: []string{gen.reasoning},
		Summaries: []string{summary}, Index: 0, Dirty: true, CanRegenerate: true,
		Meta: withReasoning(meta, gen.reasoning),
	}); err != nil {
		return err
	}
	return emit(ReplyEvent{Kind: ReplyEventPartyDone, Member: 0, Text: text})
}

// streamPartyRaw streams a grouped party generation as party events
// (member 0 = the group).
func (m *Manager) streamPartyRaw(ctx context.Context, gen *generation, msgs []api.Message, members []partyMember, emit func(ReplyEvent) error) (string, error) {
	var raw, thinking strings.Builder
	onDelta := func(delta api.Delta) error {
		if delta.Reasoning != "" {
			thinking.WriteString(delta.Reasoning)
			return emit(ReplyEvent{Kind: ReplyEventPartyReasoning, Text: delta.Reasoning})
		}
		if delta.Text == "" {
			return nil
		}
		raw.WriteString(delta.Text)
		return emit(ReplyEvent{Kind: ReplyEventPartyDelta, Text: delta.Text})
	}
	gen.reasoning = ""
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
	if err != nil {
		return "", err
	}
	gen.reasoning = thinking.String()
	if final == "" {
		final = raw.String()
	}
	return final, nil
}

// groupSection is one parsed <turn character="Name"> block.
type groupSection struct {
	Name string
	Text string
}

// parseGroupSections splits a grouped response into XML turn blocks:
//
//	<turn character="Name">...</turn>
//
// Unclosed blocks consume the rest of the response. Unknown text
// outside blocks is ignored.
func parseGroupSections(text string) []groupSection {
	var out []groupSection
	rest := text
	for {
		open := indexFold(rest, "<turn")
		if open < 0 {
			break
		}
		rest = rest[open:]
		tagEnd := strings.Index(rest, ">")
		if tagEnd < 0 {
			break
		}
		openTag := rest[:tagEnd+1]
		name := turnName(openTag)
		bodyStart := tagEnd + 1
		closeAt := indexFold(rest[bodyStart:], "</turn>")
		var body string
		if closeAt < 0 {
			body = rest[bodyStart:]
			rest = ""
		} else {
			body = rest[bodyStart : bodyStart+closeAt]
			rest = rest[bodyStart+closeAt+len("</turn>"):]
		}
		if name != "" {
			out = append(out, groupSection{Name: name, Text: strings.TrimSpace(body)})
		}
		if rest == "" {
			break
		}
	}
	return out
}

func indexFold(s, sub string) int {
	return strings.Index(strings.ToLower(s), strings.ToLower(sub))
}

// turnName extracts character="Name" (single or double quotes).
func turnName(tag string) string {
	lower := strings.ToLower(tag)
	idx := strings.Index(lower, "character")
	if idx < 0 {
		return ""
	}
	rest := tag[idx+len("character"):]
	eq := strings.Index(rest, "=")
	if eq < 0 {
		return ""
	}
	rest = strings.TrimSpace(rest[eq+1:])
	if len(rest) < 2 {
		return ""
	}
	quote := rest[0]
	if quote != '"' && quote != '\'' {
		return ""
	}
	end := strings.IndexByte(rest[1:], quote)
	if end < 0 {
		return ""
	}
	return strings.TrimSpace(rest[1 : 1+end])
}
