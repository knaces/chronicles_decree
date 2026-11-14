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
	"chronicles-decree/server/src/macros"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/summarizer"
)

// SettingPartyPending holds party results prepended to the next user
// message (universe_response=user).
const SettingPartyPending = "party.pending"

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
		names[pm.Row.ID] = pm.Char.Name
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

// selectPartyMembers applies each member's trigger and the party sort.
func (m *Manager) selectPartyMembers(ctx context.Context, chatID int64, settings PartySettings, latestReply string) ([]partyMember, error) {
	roster, err := m.partyRoster(ctx, chatID)
	if err != nil {
		return nil, err
	}
	reply := strings.ToLower(latestReply)
	var chosen []partyMember
	var rr []partyMember
	for _, pm := range roster {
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
func (m *Manager) runPartyPhases(ctx context.Context, chatID int64, latestReply string, emit func(ReplyEvent) error) error {
	settings, err := m.EffectivePartySettings(ctx, chatID)
	if err != nil || !settings.Enabled {
		return nil
	}
	members, err := m.selectPartyMembers(ctx, chatID, settings, latestReply)
	if err != nil || len(members) == 0 {
		return nil
	}

	var results []partyResult
	if settings.PartyResponse == PartyResponseIndividual {
		for _, pm := range members {
			gen, err := m.preparePartyMemberGeneration(ctx, chatID, pm)
			if err != nil {
				_ = emit(ReplyEvent{Kind: ReplyEventPartyError, Member: pm.Row.ID, Err: err})
				continue
			}
			msgs, err := m.partyMessages(ctx, chatID, settings, []partyMember{pm}, false)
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
			res, err := m.commitPartyText(ctx, chatID, pm, final)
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
	} else {
		gen, err := m.partyGroupGeneration(ctx, chatID, settings)
		if err != nil {
			_ = emit(ReplyEvent{Kind: ReplyEventPartyError, Err: err})
			return nil
		}
		msgs, err := m.partyMessages(ctx, chatID, settings, members, true)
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
			res, err := m.commitPartyText(ctx, chatID, pm, section.Text)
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
	return m.runUniversePhase(ctx, chatID, settings, members, results, emit)
}

func matchMember(members []partyMember, name string) (partyMember, bool) {
	name = strings.TrimSpace(name)
	for _, pm := range members {
		if strings.EqualFold(strings.TrimSpace(pm.Char.Name), name) {
			return pm, true
		}
	}
	return partyMember{}, false
}

// commitPartyText applies outbound regex, persists the turn, and records
// the member's last turn. A bare OFFSTAGE (individual) or an OFFSTAGE
// turn body (grouped) marks the member present=false without a turn.
func (m *Manager) commitPartyText(ctx context.Context, chatID int64, pm partyMember, raw string) (partyResult, error) {
	body := strings.TrimSpace(raw)
	if strings.EqualFold(body, "OFFSTAGE") {
		if err := m.markOffstage(ctx, chatID, pm); err != nil {
			return partyResult{}, err
		}
		return partyResult{Member: pm.Row.ID, Name: pm.Char.Name, Offstage: true}, nil
	}
	if body == "" {
		return partyResult{}, fmt.Errorf("chat: empty party response")
	}
	summary, stripped := summarizer.Extract(body)
	text := m.applyOutbound(ctx, chatID, stripped)
	if strings.TrimSpace(text) == "" {
		return partyResult{}, fmt.Errorf("chat: empty party response")
	}
	mid := pm.Row.ID
	turn, err := m.AppendReplyOrigin(ctx, chatID, &mid, text, summary, "party")
	if err != nil {
		return partyResult{}, err
	}
	if err := m.savePartyState(ctx, chatID, pm, turn.ID); err != nil {
		return partyResult{}, err
	}
	return partyResult{Member: pm.Row.ID, Name: pm.Char.Name, Text: text}, nil
}

// markOffstage sets state.present=false without dropping other keys.
func (m *Manager) markOffstage(ctx context.Context, chatID int64, pm partyMember) error {
	var raw map[string]any
	if strings.TrimSpace(pm.Row.Config) != "" {
		_ = json.Unmarshal([]byte(pm.Row.Config), &raw)
	}
	if raw == nil {
		raw = map[string]any{}
	}
	state, _ := raw["state"].(map[string]any)
	if state == nil {
		state = map[string]any{}
	}
	state["present"] = false
	raw["state"] = state
	b, err := json.Marshal(raw)
	if err != nil {
		return err
	}
	if err := m.store.PutPartyMember(ctx, chatID, storage.PartyMember{
		ID: pm.Row.ID, Persona: pm.Row.Persona, Config: string(b),
	}); err != nil {
		return err
	}
	m.notify(chatID, scroll.Change{Kind: scroll.ChangeParty})
	return nil
}

// savePartyState records last_spoke_turn without dropping unknown keys.
func (m *Manager) savePartyState(ctx context.Context, chatID int64, pm partyMember, turnID int64) error {
	var raw map[string]any
	if strings.TrimSpace(pm.Row.Config) != "" {
		_ = json.Unmarshal([]byte(pm.Row.Config), &raw)
	}
	if raw == nil {
		raw = map[string]any{}
	}
	state, _ := raw["state"].(map[string]any)
	if state == nil {
		state = map[string]any{}
	}
	state["last_spoke_turn"] = turnID
	raw["state"] = state
	b, err := json.Marshal(raw)
	if err != nil {
		return err
	}
	if err := m.store.PutPartyMember(ctx, chatID, storage.PartyMember{
		ID: pm.Row.ID, Persona: pm.Row.Persona, Config: string(b),
	}); err != nil {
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
//	[system] base + user + card/chat appends
//	[system] character definition / cast
//	[assistant/user] chat history
//	[user] post appends + generation directive
func (m *Manager) partyMessages(ctx context.Context, chatID int64, settings PartySettings, members []partyMember, grouped bool) ([]api.Message, error) {
	history, err := m.buildPartyHistoryMessages(ctx, chatID)
	if err != nil {
		return nil, err
	}

	pre := strings.TrimSpace(settings.PartySingleResponsePre)
	post := strings.TrimSpace(settings.PartySingleResponsePost)
	if grouped {
		pre = strings.TrimSpace(settings.PartyGroupResponsePre)
		post = strings.TrimSpace(settings.PartyGroupResponsePost)
	} else {
		// Character single appends apply only to that character's own
		// individual generation; universe group appends never apply.
		pre = appendText(pre, &members[0].Char.PartySingleResponsePre)
		post = appendText(post, &members[0].Char.PartySingleResponsePost)
	}

	userName := m.profileName(ctx)
	partyCtx := members[0].Char.Name
	names := make([]string, 0, len(members))
	for _, pm := range members {
		names = append(names, pm.Char.Name)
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

	var directive string
	if grouped {
		directive = "Continue the scene. Write one short reaction for each character: " +
			strings.Join(names, ", ") +
			". Wrap every reaction in its own <turn character=\"Name\">...</turn> block, " +
			"using the character's exact name. Put OFFSTAGE inside the block if the character is not present. " +
			"Do not add text outside the turn blocks."
	} else {
		directive = "Continue the scene. Write " + members[0].Char.Name +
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
func (m *Manager) partyMessagesForMember(ctx context.Context, chatID, member int64, grouped bool) ([]api.Message, error) {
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
			return m.partyMessages(ctx, chatID, settings, []partyMember{pm}, grouped)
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

// runUniversePhase reacts to the party results.
func (m *Manager) runUniversePhase(ctx context.Context, chatID int64, settings PartySettings, members []partyMember, results []partyResult, emit func(ReplyEvent) error) error {
	switch settings.UniverseResponse {
	case UniverseResponseUser:
		lines := make([]string, 0, len(results))
		for _, r := range results {
			if r.Name != "" {
				lines = append(lines, r.Name+": "+r.Text)
			} else {
				lines = append(lines, r.Text)
			}
		}
		return m.setPartyPending(ctx, chatID, lines)
	case UniverseResponseGrouped:
		gen, err := m.prepareGenerationFor(ctx, chatID, 0)
		if err != nil {
			_ = emit(ReplyEvent{Kind: ReplyEventPartyError, Err: err})
			return nil
		}
		msgs, err := m.universeMessages(ctx, chatID, results, true)
		if err != nil {
			return nil
		}
		return m.streamUniverse(ctx, chatID, gen, msgs, emit)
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
			msgs, err := m.universeMessages(ctx, chatID, []partyResult{r}, false)
			if err != nil {
				return nil
			}
			if err := m.streamUniverse(ctx, chatID, gen, msgs, emit); err != nil {
				return err
			}
		}
	}
	return nil
}

// universeMessages builds the universe-reaction prompt.
func (m *Manager) universeMessages(ctx context.Context, chatID int64, results []partyResult, grouped bool) ([]api.Message, error) {
	msgs, err := m.buildMessages(ctx, chatID)
	if err != nil {
		return nil, err
	}
	msgs = append(msgs, api.Message{
		Role:    "system",
		Content: "You are the universe narrator. React to the party's latest responses, preserving continuity and keeping the scene moving.",
	})
	var b strings.Builder
	b.WriteString("Party responses:\n")
	for _, r := range results {
		if r.Name != "" {
			b.WriteString(r.Name)
			b.WriteString(": ")
		}
		b.WriteString(r.Text)
		b.WriteString("\n\n")
	}
	if grouped {
		b.WriteString("Write the universe's response to the party.")
	} else {
		b.WriteString("Write the universe's response to this party member.")
	}
	msgs = append(msgs, api.Message{Role: "user", Content: strings.TrimSpace(b.String())})
	return msgs, nil
}

// streamUniverse streams a universe reaction as party events.
func (m *Manager) streamUniverse(ctx context.Context, chatID int64, gen *generation, msgs []api.Message, emit func(ReplyEvent) error) error {
	if err := emit(ReplyEvent{Kind: ReplyEventPartyStart}); err != nil {
		return err
	}
	var raw strings.Builder
	onDelta := func(chunk string) error {
		raw.WriteString(chunk)
		return emit(ReplyEvent{Kind: ReplyEventPartyDelta, Text: chunk})
	}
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
	if final == "" {
		final = raw.String()
	}
	summary, stripped := summarizer.Extract(final)
	text := m.applyOutbound(ctx, chatID, stripped)
	turn, err := m.AppendReplyOrigin(ctx, chatID, nil, text, summary, "universe")
	if err != nil {
		return err
	}
	return emit(ReplyEvent{Kind: ReplyEventPartyDone, Member: 0, Text: text, Turn: &turn})
}

// streamPartyRaw streams a grouped party generation as party events
// (member 0 = the group).
func (m *Manager) streamPartyRaw(ctx context.Context, gen *generation, msgs []api.Message, members []partyMember, emit func(ReplyEvent) error) (string, error) {
	var raw strings.Builder
	onDelta := func(chunk string) error {
		raw.WriteString(chunk)
		return emit(ReplyEvent{Kind: ReplyEventPartyDelta, Text: chunk})
	}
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
	if final == "" {
		final = raw.String()
	}
	return final, nil
}

// setPartyPending stores the next-user-message prefix lines.
func (m *Manager) setPartyPending(ctx context.Context, chatID int64, lines []string) error {
	if len(lines) == 0 {
		return nil
	}
	b, err := json.Marshal(lines)
	if err != nil {
		return err
	}
	return m.store.SetUniverseSetting(ctx, chatID, SettingPartyPending, string(b))
}

// takePartyPending reads and clears the pending prefix.
func (m *Manager) takePartyPending(ctx context.Context, chatID int64) []string {
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return nil
	}
	raw := settings[SettingPartyPending]
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	_ = m.store.SetUniverseSetting(ctx, chatID, SettingPartyPending, "")
	var lines []string
	_ = json.Unmarshal([]byte(raw), &lines)
	return lines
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
