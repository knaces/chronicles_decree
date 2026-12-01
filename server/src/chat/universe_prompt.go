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
// Character sheets contribute G5 lorebook references through the Scroll;
// this tail block is the consolidated # Party rendering of the reacting
// members.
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
// mainReply is the current turn's committed main reply text.
func (m *Manager) universeResponseMessages(ctx context.Context, chatID int64,
	kind universeResponseKind, members []partyMember, results []partyResult, mainReply string,
) ([]api.Message, bool, error) {
	settings, err := m.EffectivePartySettings(ctx, chatID)
	if err != nil {
		return nil, false, err
	}
	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		return nil, false, err
	}
	var partyGen *generation
	specialized := false
	if kind.party() {
		// The reaction runs on its configured connection, else the chat
		// connection (connID 0). It is specialized when that identity differs
		// from the chat's or the connection asks for the short format; then
		// the party payload is the one that will be sent, not the main one.
		connID := settings.UniverseGeneration.Party.ConnectionID
		partyGen, err = m.prepareGenerationFor(ctx, chatID, connID)
		if err != nil {
			return nil, false, err
		}
		chatGen, chatErr := m.prepareGenerationFor(ctx, chatID, 0)
		if chatErr != nil || !m.sameIdentity(ctx, partyGen, chatGen) ||
			partySpecializedEnabled(&partyGen.rc) {
			specialized = true
			payload, err = m.contextWindowPartyFor(ctx, chatID, connID)
			if err != nil {
				return nil, false, err
			}
		}
	}
	if kind.party() && len(results) > 0 {
		if reacting := m.membersFromResults(ctx, chatID, results); len(reacting) > 0 {
			members = reacting
		}
	}
	plan := m.universePlan(ctx, chatID, settings, kind, members, results, mainReply, payload, specialized, partyGen)
	return m.reactionMessages(ctx, chatID, plan), specialized, nil
}

// universePlan describes one universe reaction prompt. The layout decides
// which shared pieces exist; blocks() owns their order.
func (m *Manager) universePlan(ctx context.Context, chatID int64,
	settings PartySettings, kind universeResponseKind,
	members []partyMember, results []partyResult, mainReply string,
	payload scroll.Payload, specialized bool, partyGen *generation,
) reactionPlan {
	prefix, turns, postInstructions := splitUniversePayload(payload.Blocks)
	userPost := promptbookPostsFor(payload.Blocks, "user")
	universePost := promptbookPostsFor(payload.Blocks, "universe")
	partyConfig := settings.UniverseGeneration.Party
	partyName := partyLabel(members)
	// {{party}} is builder context; {{user}} is expanded by prompt.Messages.
	post := macros.ExpandParty(strings.TrimSpace(partyConfig.PostInstruct), partyName)
	final := macros.ExpandParty(strings.TrimSpace(partyConfig.FinalInstruct), partyName)
	reactions := partyReactionsText(results, m.defaults.PartyPrefix, m.defaults.PartySuffix)

	if kind == universeResponseUser {
		userGen := settings.UniverseGeneration.User
		notice := m.deferredPartyNotice(ctx, chatID)
		plan := reactionPlan{
			layout:           layoutUniverseUser,
			prefix:           prefix,
			activeInfo:       characterInfoBlock(m.activeMembers(ctx, chatID)),
			wrappedTurns:     wrapUserTurns(turns, userGen.Header, userGen.Footer),
			notice:           notice,
			postInstructions: postInstructions,
			promptbookPost:   userPost,
			final:            strings.TrimSpace(userGen.FinalInstruct), finalName: "final",
			prefixLen: len(prefix), maxWindow: payload.MaxWindow,
		}
		if notice != "" {
			plan.partyPost = strings.TrimSpace(partyConfig.PostInstruct)
		}
		return plan
	}

	maxWindow := payload.MaxWindow
	if specialized {
		maxWindow = partySpecializedWindow(partyGen, maxWindow)
	}
	if specialized {
		lore, history := shortContext(payload.Blocks)
		memberInfo := characterInfoBlock(members)
		prefixLen := len(lore)
		if memberInfo != nil {
			prefixLen++
		}
		return reactionPlan{
			layout:         layoutUniverseShort,
			lore:           lore,
			turns:          history,
			memberInfo:     memberInfo,
			mainReply:      mainReply,
			reactions:      reactions,
			reactionHeader: partyConfig.Header, reactionFooter: partyConfig.Footer,
			pacing: partyConfig.Pacing.Directive(), post: fallbackReactionPost(post),
			postName: "party", final: final, finalName: "party-final",
			promptbookPost: universePost,
			prefixLen:      prefixLen, maxWindow: maxWindow,
		}
	}

	return reactionPlan{
		layout:         layoutUniverseParty,
		prefix:         prefix,
		turns:          turns,
		memberInfo:     characterInfoBlock(members),
		mainReply:      mainReply,
		reactions:      reactions,
		reactionHeader: partyConfig.Header, reactionFooter: partyConfig.Footer,
		pacing: partyConfig.Pacing.Directive(), post: fallbackReactionPost(post),
		postName: "party", final: final, finalName: "party-final",
		promptbookPost: universePost,
		prefixLen:      len(prefix), maxWindow: maxWindow,
	}
}

// fallbackReactionPost keeps the historical default when the configured party
// post instruction is empty.
func fallbackReactionPost(post string) string {
	if strings.TrimSpace(post) == "" {
		return "Respond to the party's reactions."
	}
	return post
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

// splitUniversePayload partitions Scroll blocks into the cached prefix,
// the last turns, and card/scenario post instructions. The action-writer
// instruction is for the main scene reply only; reactions never see it.
func splitUniversePayload(blocks []scroll.Block) (prefix, turns, posts []scroll.Block) {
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
		case scroll.SourceUserPostSupplement:
			// Post promptbook blocks are filtered per generation surface by
			// promptbookPostsFor; they never belong in the cached prefix.
		case scroll.SourceActionWriter:
			// Main scene replies only.
		default:
			prefix = append(prefix, b)
		}
	}
	return prefix, turns, posts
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

// activeMembers loads the roster used by party prompt context. Sticky mode
// limits it to members currently onstage; normal mode has no offstage state.
func (m *Manager) activeMembers(ctx context.Context, chatID int64) []partyMember {
	roster, err := m.partyRoster(ctx, chatID)
	if err != nil {
		return nil
	}
	settings, err := m.EffectivePartySettings(ctx, chatID)
	if err != nil || settings.TriggerMode != PartyTriggerModeSticky {
		return roster
	}
	out := make([]partyMember, 0, len(roster))
	for _, pm := range roster {
		if partyPresent(pm.Cfg) {
			out = append(out, pm)
		}
	}
	return out
}

// membersFromResults resolves party results back to roster members for
// regeneration paths that only have committed results.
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
// just before the latest user message. Rows are committed by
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
