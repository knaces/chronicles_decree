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
//
// TODO(final-role): the final instruction message is hard-coded to the
// user role for provider compatibility; make it configurable later.
package chat

import (
	"context"
	"strings"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/character"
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
	if kind.party() && len(members) == 0 {
		members = m.membersFromResults(ctx, chatID, results)
	}
	blocks, err := m.universeBlocks(ctx, chatID, settings, kind, members, results, mainReply, payload.Blocks)
	if err != nil {
		return nil, err
	}
	names, err := m.partyNames(ctx, chatID)
	if err != nil {
		return nil, err
	}
	return messagesFromPayload(
		scroll.Payload{Blocks: blocks},
		names,
		m.regexEngine(ctx, chatID),
		m.profileName(ctx),
	), nil
}

// universeBlocks assembles the ordered synthetic tail around the cached
// Scroll prefix.
func (m *Manager) universeBlocks(ctx context.Context, chatID int64,
	settings PartySettings, kind universeResponseKind,
	members []partyMember, results []partyResult, mainReply string,
	payload []scroll.Block,
) ([]scroll.Block, error) {
	prefix, stateNotes, turns, postInstructions := splitUniversePayload(payload)

	blocks := make([]scroll.Block, 0, len(prefix)+len(turns)+16)
	blocks = append(blocks, prefix...)
	blocks = append(blocks, stateNotes...)

	if kind == universeResponseUser {
		if info := characterInfoBlock(m.activeMembers(ctx, chatID)); info != nil {
			blocks = append(blocks, *info)
		}
		blocks = append(blocks, turns...)
		if pre := strings.TrimSpace(settings.UniverseUserResponsePre); pre != "" {
			blocks = append(blocks, universeSystemBlock(scroll.SourceUniversePrompt, "user", pre))
		}
		if notice := m.deferredPartyNotice(ctx, chatID); notice != "" {
			blocks = append(blocks, universeSystemBlock(scroll.SourceDeferredParty, "deferred-party", notice))
		}
		blocks = append(blocks, postInstructions...)
		if post := strings.TrimSpace(settings.UniverseUserResponsePost); post != "" {
			blocks = append(blocks, universeUserBlock("user", post))
		}
		return blocks, nil
	}

	pre := strings.TrimSpace(settings.UniverseSinglePartyPre)
	post := strings.TrimSpace(settings.UniverseSinglePartyPost)
	if kind == universeResponseGroupParty {
		pre = strings.TrimSpace(settings.UniverseGroupPartyPre)
		post = strings.TrimSpace(settings.UniverseGroupPartyPost)
	}
	partyName := partyLabel(members)
	pre = macros.ExpandUser(macros.ExpandParty(pre, partyName), m.profileName(ctx))
	post = macros.ExpandUser(macros.ExpandParty(post, partyName), m.profileName(ctx))

	specialized := settings.UniversePartyResponseMethod.Specialized
	if specialized {
		blocks = blocks[:0]
		if pre != "" {
			blocks = append(blocks, universeSystemBlock(scroll.SourceUniversePrompt, "party-pre", pre))
		}
		if info := characterInfoBlock(members); info != nil {
			blocks = append(blocks, *info)
		}
		blocks = append(blocks, stateNotes...)
		blocks = append(blocks, specializedContext(payload, settings.UniversePartyResponseMethod.MaxHistoryContext)...)
	} else {
		if info := characterInfoBlock(members); info != nil {
			blocks = append(blocks, *info)
		}
		blocks = append(blocks, turns...)
	}
	if reply := strings.TrimSpace(mainReply); reply != "" {
		blocks = append(blocks, scroll.Block{
			Section: scroll.SectionVolatile, Source: scroll.SourceTransientTurn,
			Name: "main", Role: "assistant", Text: reply,
		})
	}
	if !specialized && pre != "" {
		blocks = append(blocks, universeSystemBlock(scroll.SourceUniversePrompt, "party-pre", pre))
	}
	if reactions := partyReactionsText(results); reactions != "" {
		blocks = append(blocks, universeSystemBlock(scroll.SourcePartyReaction, "party", reactions))
	}
	if pacing := settings.UniverseResponsePartyPacing.Directive(); pacing != "" {
		blocks = append(blocks, universeSystemBlock(scroll.SourceUniversePrompt, "party-pacing", pacing))
	}
	if post == "" {
		post = "Respond to the party's reactions."
	}
	blocks = append(blocks, universeUserBlock("party", post))
	return blocks, nil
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
		default:
			state = append(state, b)
		}
	}
	return prefix, state, turns, posts
}

// specializedContext keeps the triggered lore blocks and trims history
// newest-first to the configured token budget.
func specializedContext(blocks []scroll.Block, maxTokens int) []scroll.Block {
	if maxTokens <= 0 {
		maxTokens = 16000
	}
	var lore []scroll.Block
	var history []scroll.Block
	for _, b := range blocks {
		switch b.Source {
		case scroll.SourceLorebookBaked, scroll.SourceLorebookAppend, scroll.SourceLorebookTransient:
			lore = append(lore, b)
		case scroll.SourceSummaryHead, scroll.SourceChatTurn:
			history = append(history, b)
		}
	}
	loreTokens := 0
	for _, b := range lore {
		loreTokens += b.Tokens
	}
	budget := maxTokens - loreTokens
	if budget < 0 {
		budget = 0
	}
	kept := make([]scroll.Block, 0, len(history))
	total := 0
	for i := len(history) - 1; i >= 0; i-- {
		if history[i].Tokens > 0 && total+history[i].Tokens > budget {
			break
		}
		total += history[i].Tokens
		kept = append(kept, history[i])
	}
	reverseBlocks(kept)
	return append(lore, kept...)
}

func reverseBlocks(blocks []scroll.Block) {
	for i, j := 0, len(blocks)-1; i < j; i, j = i+1, j-1 {
		blocks[i], blocks[j] = blocks[j], blocks[i]
	}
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
func partyReactionsText(results []partyResult) string {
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
			text = identity.DisplayName(r.Name) + ": " + text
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
