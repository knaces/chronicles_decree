// Universe response prompt assembly.
//
// One builder covers three surfaces:
//
//  1. the normal universe reply to the scene (user, optionally with the
//     previous party replies noted as a deferred notification),
//  2. the universe reply to one party member,
//  3. the universe reply to a consolidated party group.
//
// Party prompts live in party_turns.go.
//
// The cached prefix (static + scroll minus the last four turns + appends
// and transient references) is identical across all three payloads, so
// KV-cache reuse is preserved. Everything the builder adds starts at the
// volatile boundary.
//
// TODO(character-injection): character sheets will eventually carry a
// static block plus a transient block driven by a lorebook-style trigger
// system. Today the tail block is the consolidated # Party rendering of
// the reacting members. Revisit the injected subset and dedupe against
// the static cast.
package chat

import (
	"context"
	"strings"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/chat/prompt"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/macros"
	"chronicles-decree/server/src/scroll"
)

// universeResponseKind selects which universe instruction set applies.
type universeResponseKind string

const (
	universeResponseUser        universeResponseKind = "user"
	universeResponseSingleParty universeResponseKind = "singleparty"
	universeResponseGroupParty  universeResponseKind = "groupparty"
)

func (k universeResponseKind) party() bool { return k != universeResponseUser }

// universeResponseMessages builds the provider messages for one universe
// response. members/results are the reacting party set for party kinds;
// mainReply is the current turn's main reply draft.
func (m *Manager) universeResponseMessages(ctx context.Context, chatID int64,
	kind universeResponseKind, members []partyMember, results []partyResult, mainReply string,
) ([]api.Message, error) {
	settings, err := m.EffectivePartySettings(ctx, chatID)
	if err != nil {
		return nil, err
	}
	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		return nil, err
	}
	var partyGen *generation
	specialized := false
	if kind.party() {
		if connID := settings.UniverseGeneration.Party.ConnectionID; connID > 0 {
			partyGen, err = m.prepareGenerationFor(ctx, chatID, connID)
			if err != nil {
				return nil, err
			}
			chatGen, chatErr := m.prepareGenerationFor(ctx, chatID, 0)
			if chatErr != nil || !m.sameIdentity(ctx, partyGen, chatGen) ||
				partySpecializedEnabled(&partyGen.rc) {
				specialized = true
				payload, err = m.contextWindowPartyFor(ctx, chatID, connID)
				if err != nil {
					return nil, err
				}
			}
		}
	}
	if kind.party() && len(results) > 0 {
		if reacting := m.membersFromResults(ctx, chatID, results); len(reacting) > 0 {
			members = reacting
		}
	}
	blocks, prefixLen, err := m.universeBlocks(ctx, chatID, settings, kind, members, results, mainReply, payload, specialized)
	if err != nil {
		return nil, err
	}
	maxWindow := payload.MaxWindow
	if specialized {
		maxWindow = partySpecializedWindow(partyGen, maxWindow)
	}
	blocks, _ = prompt.Budget(blocks, prefixLen, maxWindow, m.tokenCounter(ctx, chatID))
	return prompt.Messages(blocks, m.promptRules(ctx, chatID)), nil
}

// universeBlocks assembles the ordered synthetic tail around the cached
// Scroll prefix. prefixLen reports how many leading blocks are the cached
// prefix (0 for the specialized layout, which drops it); the budget never
// trims those.
func (m *Manager) universeBlocks(ctx context.Context, chatID int64,
	settings PartySettings, kind universeResponseKind,
	members []partyMember, results []partyResult, mainReply string,
	payload scroll.Payload, specialized bool,
) ([]scroll.Block, int, error) {
	prefix, stateNotes, turns, postInstructions := splitUniversePayload(payload.Blocks)
	includeState := !kind.party() || settings.UniverseResponseStateNotes

	blocks := make([]scroll.Block, 0, len(prefix)+len(turns)+16)
	blocks = append(blocks, prefix...)
	if includeState {
		blocks = append(blocks, stateNotes...)
	}
	prefixLen := len(prefix)

	if kind == universeResponseUser {
		if info := characterInfoBlock(m.activeMembers(ctx, chatID)); info != nil {
			blocks = append(blocks, *info)
		}
		userGen := settings.UniverseGeneration.User
		blocks = append(blocks, wrapUserTurns(turns, userGen.Header, userGen.Footer)...)
		notice := m.deferredPartyNotice(ctx, chatID)
		if notice != "" {
			blocks = append(blocks, universeSystemBlock(scroll.SourceDeferredParty, "deferred-party", notice))
		}
		if notice != "" {
			// In universe_response=user the party post instruction is
			// prepended to the user post-instruction block, and only when
			// committed party turns are actually present.
			if post := strings.TrimSpace(settings.UniverseGeneration.Party.PostInstruct); post != "" {
				blocks = append(blocks, universeUserBlock("party-post", post))
			}
		}
		blocks = append(blocks, postInstructions...)
		if final := strings.TrimSpace(userGen.FinalInstruct); final != "" {
			blocks = append(blocks, universeSystemBlock(scroll.SourceFinalInstruction, "final", final))
		}
		return blocks, prefixLen, nil
	}

	if specialized {
		blocks, prefixLen := m.universeShortBlocks(ctx, chatID, settings, members, results, mainReply, payload)
		return blocks, prefixLen, nil
	}

	partyConfig := settings.UniverseGeneration.Party
	partyName := partyLabel(members)
	// {{party}} is builder context; {{user}} is expanded by prompt.Messages.
	post := macros.ExpandParty(strings.TrimSpace(partyConfig.PostInstruct), partyName)
	final := macros.ExpandParty(strings.TrimSpace(partyConfig.FinalInstruct), partyName)

	if info := characterInfoBlock(members); info != nil {
		blocks = append(blocks, *info)
	}
	blocks = append(blocks, turns...)
	if reply := strings.TrimSpace(mainReply); reply != "" {
		blocks = append(blocks, scroll.Block{
			Section: scroll.SectionVolatile, Source: scroll.SourceTransientTurn,
			Name: "main", Role: "assistant", Text: reply,
		})
	}
	if reactions := partyReactionsText(results, m.defaults.PartyPrefix, m.defaults.PartySuffix); reactions != "" {
		blocks = append(blocks, universeSystemBlock(scroll.SourcePartyReaction, "party",
			wrapText(reactions, partyConfig.Header, partyConfig.Footer)))
	}
	if pacing := partyConfig.Pacing.Directive(); pacing != "" {
		blocks = append(blocks, universeSystemBlock(scroll.SourceUniversePrompt, "party-pacing", pacing))
	}
	if post == "" {
		post = "Respond to the party's reactions."
	}
	blocks = append(blocks, universeUserBlock("party", post))
	if final != "" {
		blocks = append(blocks, universeSystemBlock(scroll.SourceFinalInstruction, "party-final", final))
	}
	return blocks, prefixLen, nil
}

// wrapUserTurns wraps the newest user turn in the configured header/footer.
// The user message is the last committed user turn in the volatile tail.
func wrapUserTurns(turns []scroll.Block, header, footer string) []scroll.Block {
	header = strings.TrimSpace(header)
	footer = strings.TrimSpace(footer)
	if header == "" && footer == "" {
		return turns
	}
	out := make([]scroll.Block, len(turns))
	copy(out, turns)
	for i := len(out) - 1; i >= 0; i-- {
		if out[i].Role == "user" {
			out[i].Text = wrapText(out[i].Text, header, footer)
			break
		}
	}
	return out
}

// wrapText applies paired wrappers around one block of text.
func wrapText(text, header, footer string) string {
	text = strings.TrimSpace(text)
	if text == "" {
		return ""
	}
	header = strings.TrimSpace(header)
	footer = strings.TrimSpace(footer)
	parts := make([]string, 0, 3)
	if header != "" {
		parts = append(parts, header)
	}
	parts = append(parts, text)
	if footer != "" {
		parts = append(parts, footer)
	}
	return strings.Join(parts, "\n")
}

// universeShortBlocks builds the short universe->party payload: triggered
// lore, the reacting sheets, history bounded by the connection window, the
// wrapped party message(s), pacing, post instruction, and the party final.
func (m *Manager) universeShortBlocks(ctx context.Context, chatID int64, settings PartySettings,
	members []partyMember, results []partyResult, mainReply string, payload scroll.Payload,
) ([]scroll.Block, int) {
	partyGen := settings.UniverseGeneration.Party
	lore, history := shortContext(payload.Blocks)

	blocks := make([]scroll.Block, 0, len(lore)+len(history)+8)
	blocks = append(blocks, lore...)
	if info := characterInfoBlock(members); info != nil {
		blocks = append(blocks, *info)
	}
	if settings.UniverseResponseStateNotes {
		_, state, _, _ := splitUniversePayload(payload.Blocks)
		blocks = append(blocks, state...)
	}
	prefixLen := len(blocks)
	blocks = append(blocks, history...)
	if reply := strings.TrimSpace(mainReply); reply != "" {
		blocks = append(blocks, scroll.Block{
			Section: scroll.SectionVolatile, Source: scroll.SourceTransientTurn,
			Name: "main", Role: "assistant", Text: reply,
		})
	}
	partyName := partyLabel(members)
	post := macros.ExpandParty(strings.TrimSpace(partyGen.PostInstruct), partyName)
	final := macros.ExpandParty(strings.TrimSpace(partyGen.FinalInstruct), partyName)
	if reactions := partyReactionsText(results, m.defaults.PartyPrefix, m.defaults.PartySuffix); reactions != "" {
		blocks = append(blocks, universeSystemBlock(scroll.SourcePartyReaction, "party",
			wrapText(reactions, partyGen.Header, partyGen.Footer)))
	}
	if pacing := partyGen.Pacing.Directive(); pacing != "" {
		blocks = append(blocks, universeSystemBlock(scroll.SourceUniversePrompt, "party-pacing", pacing))
	}
	if post == "" {
		post = "Respond to the party's reactions."
	}
	blocks = append(blocks, universeUserBlock("party", post))
	if final != "" {
		blocks = append(blocks, universeSystemBlock(scroll.SourceFinalInstruction, "party-final", final))
	}
	return blocks, prefixLen
}

// splitUniversePayload partitions Scroll blocks into the cached prefix
// and the three volatile pieces: state notes, last turns, and
// card/scenario post instructions.
func splitUniversePayload(blocks []scroll.Block) (prefix, state, turns, posts []scroll.Block) {
	for _, b := range blocks {
		if b.Section != scroll.SectionVolatile {
			prefix = append(prefix, b)
			continue
		}
		switch b.Source {
		case scroll.SourceChatTurn:
			turns = append(turns, b)
		case scroll.SourceCardPostInstruction, scroll.SourceScenarioPostInstruction:
			posts = append(posts, b)
		case scroll.SourceStateWriter:
			// The writer instruction is for the main scene reply only;
			// reactions must not be told to emit a <state> block.
		default:
			state = append(state, b)
		}
	}
	return prefix, state, turns, posts
}

// characterInfoBlock renders the reacting members' sheets.
func characterInfoBlock(members []partyMember) *scroll.Block {
	participants := make([]character.Participant, 0, len(members))
	for _, pm := range members {
		participants = append(participants, character.Participant{Character: pm.Char})
	}
	text := strings.TrimSpace(character.RenderParty(participants))
	if text == "" {
		return nil
	}
	return &scroll.Block{
		Section: scroll.SectionVolatile, Source: scroll.SourceCharacterInfo,
		Name: "party", Role: "system", Text: text,
	}
}

// activeMembers loads the enabled, present roster for the user payload.
func (m *Manager) activeMembers(ctx context.Context, chatID int64) []partyMember {
	roster, err := m.partyRoster(ctx, chatID)
	if err != nil {
		return nil
	}
	return roster
}

// membersFromResults resolves party results back to roster members for
// regeneration paths that only have draft results.
func (m *Manager) membersFromResults(ctx context.Context, chatID int64, results []partyResult) []partyMember {
	if len(results) == 0 {
		return nil
	}
	want := make(map[int64]bool, len(results))
	for _, r := range results {
		if r.Member > 0 {
			want[r.Member] = true
		}
	}
	roster, err := m.partyRoster(ctx, chatID)
	if err != nil {
		return nil
	}
	out := make([]partyMember, 0, len(results))
	for _, pm := range roster {
		if want[pm.Row.ID] {
			out = append(out, pm)
		}
	}
	return out
}

// partyLabel is the {{party}} expansion: the member name or a list.
func partyLabel(members []partyMember) string {
	names := make([]string, 0, len(members))
	for _, pm := range members {
		if name := strings.TrimSpace(identity.DisplayName(pm.Char.Name)); name != "" {
			names = append(names, name)
		}
	}
	return strings.Join(names, ", ")
}

// partyReactionsText renders the transient party replies injected into a
// universe reaction.
func partyReactionsText(results []partyResult, prefix, suffix string) string {
	if len(results) == 0 {
		return ""
	}
	lines := make([]string, 0, len(results))
	for _, r := range results {
		text := strings.TrimSpace(r.Text)
		if text == "" {
			continue
		}
		if r.Name != "" {
			text = prompt.WrapMemberPost(text, identity.DisplayName(r.Name), prefix, suffix)
		}
		lines = append(lines, text)
	}
	if len(lines) == 0 {
		return ""
	}
	return "Party responses:\n" + strings.Join(lines, "\n")
}

// deferredPartyNotice names the party members whose committed turns sit
// just before the latest user message. Drafts are committed by
// AppendTurn before the new user turn, so the notice never duplicates
// the reaction text.
func (m *Manager) deferredPartyNotice(ctx context.Context, chatID int64) string {
	turns, err := m.store.ListChatTurns(ctx, chatID)
	if err != nil {
		return ""
	}
	lastUser := -1
	for i := len(turns) - 1; i >= 0; i-- {
		if turns[i].Role == "user" {
			lastUser = i
			break
		}
	}
	if lastUser < 0 {
		return ""
	}
	var ids []int64
	seen := map[int64]bool{}
	for i := lastUser - 1; i >= 0; i-- {
		t := turns[i]
		if t.Role == "user" {
			break
		}
		if t.Member == nil || *t.Member <= 0 || seen[*t.Member] {
			continue
		}
		seen[*t.Member] = true
		ids = append(ids, *t.Member)
	}
	if len(ids) == 0 {
		return ""
	}
	for i, j := 0, len(ids)-1; i < j; i, j = i+1, j-1 {
		ids[i], ids[j] = ids[j], ids[i]
	}
	names := m.memberNames(ctx, chatID, ids)
	if len(names) == 0 {
		return ""
	}
	return "The party (" + strings.Join(names, ", ") +
		") responded just before the user's latest message. Address their reactions together with the user; do not ignore them."
}

// memberNameMap resolves every roster id to its character name,
// including members that have since been disabled or gone offstage.
func (m *Manager) memberNameMap(ctx context.Context, chatID int64) map[int64]string {
	if m.characters == nil {
		return nil
	}
	rows, err := m.store.ListPartyMembers(ctx, chatID)
	if err != nil {
		return nil
	}
	out := make(map[int64]string, len(rows))
	for _, row := range rows {
		if row.ID == 0 || row.Persona < 1 {
			continue
		}
		ch, err := m.characters.Get(ctx, row.Persona)
		if err != nil {
			continue
		}
		out[row.ID] = identity.DisplayName(ch.Name)
	}
	return out
}

// memberNames resolves party ids to character names in order.
func (m *Manager) memberNames(ctx context.Context, chatID int64, ids []int64) []string {
	byID := m.memberNameMap(ctx, chatID)
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		if name := byID[id]; name != "" {
			out = append(out, name)
		}
	}
	return out
}

func universeSystemBlock(source scroll.Source, name, text string) scroll.Block {
	return scroll.Block{
		Section: scroll.SectionVolatile, Source: source,
		Name: name, Role: "system", Text: strings.TrimSpace(text),
	}
}

func universeUserBlock(name, text string) scroll.Block {
	return scroll.Block{
		Section: scroll.SectionVolatile, Source: scroll.SourceUniversePrompt,
		Name: name, Role: "user", Text: strings.TrimSpace(text),
	}
}
