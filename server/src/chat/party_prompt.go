package chat

import (
	"context"
	"fmt"
	"strings"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/chat/prompt"
	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/macros"
	"chronicles-decree/server/src/scroll"
)

// buildPartyHistoryBlocks returns the cached Scroll prefix (static + scroll),
// the volatile state notes, and the volatile chat turns for party generation.
// Reusing the exact same leading blocks as the scene reply is what lets the
// provider reuse its KV cache across the main reply and every party reaction;
// party-specific instructions are appended after that shared prelude.
func (m *Manager) buildPartyHistoryBlocks(ctx context.Context, chatID int64) (prefix, state, turns []scroll.Block, maxWindow int, err error) {
	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		return nil, nil, nil, 0, err
	}
	prefix, state, turns, _ = splitUniversePayload(payload.Blocks)
	return prefix, state, turns, payload.MaxWindow, nil
}

// partyMessages builds the provider messages for one member or a group.
// Piggyback reuses the universe payload when the call runs on the universe
// connection identity and the connection does not force specialization.
// Otherwise the short party format is used.
func (m *Manager) partyMessages(ctx context.Context, chatID int64, settings PartySettings, members []partyMember, grouped bool, mainReply string, connID int64) ([]api.Message, bool, error) {
	pre := strings.TrimSpace(settings.PartyGeneration.Single)
	post := strings.TrimSpace(settings.PartyGeneration.PostInstruct)
	if grouped {
		pre = strings.TrimSpace(settings.PartyGeneration.Group)
	}

	partyCtx := identity.DisplayName(members[0].Char.Name)
	names := make([]string, 0, len(members))
	for _, pm := range members {
		names = append(names, identity.DisplayName(pm.Char.Name))
	}
	if grouped {
		partyCtx = strings.Join(names, ", ")
	}
	// {{party}} is builder context; {{user}} is expanded by prompt.Messages.
	pre = macros.ExpandParty(pre, partyCtx)
	post = macros.ExpandParty(post, partyCtx)

	participants := make([]character.Participant, 0, len(members))
	for _, pm := range members {
		participants = append(participants, character.Participant{Character: pm.Char})
	}

	gen, err := m.prepareGenerationFor(ctx, chatID, connID)
	if err != nil {
		// Preview paths may run without a secret store; fall back to the
		// cache-preserving piggyback shape.
		msgs, err := m.partyPiggybackMessages(ctx, chatID, members, grouped, mainReply, pre, post, names, participants)
		return msgs, false, err
	}
	universeGen, chatErr := m.prepareGenerationFor(ctx, chatID, 0)
	piggyback := chatErr == nil && m.sameIdentity(ctx, gen, universeGen) &&
		!partySpecializedEnabled(&gen.rc)

	if piggyback {
		msgs, err := m.partyPiggybackMessages(ctx, chatID, members, grouped, mainReply, pre, post, names, participants)
		return msgs, false, err
	}
	msgs, err := m.partyShortMessages(ctx, chatID, gen, members, grouped, mainReply, pre, post, names, participants)
	return msgs, true, err
}

// partyPiggybackMessages reuses the universe payload prefix and appends the
// party-specific tail.
func (m *Manager) partyPiggybackMessages(ctx context.Context, chatID int64, members []partyMember, grouped bool, mainReply, pre, post string, names []string, participants []character.Participant) ([]api.Message, error) {
	prefix, state, turns, maxWindow, err := m.buildPartyHistoryBlocks(ctx, chatID)
	if err != nil {
		return nil, err
	}

	blocks := make([]scroll.Block, 0, len(prefix)+len(state)+len(turns)+4)
	blocks = append(blocks, prefix...)
	blocks = append(blocks, state...)
	// Mirror the scene reply's prelude exactly: the active-member sheet and
	// the volatile turns are the last shared blocks before the party tail.
	if info := characterInfoBlock(m.activeMembers(ctx, chatID)); info != nil {
		blocks = append(blocks, *info)
	}
	blocks = append(blocks, partyProfileBlocks(members)...)
	prefixLen := len(blocks)
	blocks = append(blocks, turns...)
	// The main reply is still a transient draft while party generation
	// runs; inject it so the member reacts to the current scene reply.
	if reply := strings.TrimSpace(mainReply); reply != "" {
		blocks = append(blocks, scroll.Block{
			Section: scroll.SectionVolatile, Source: scroll.SourceTransientTurn,
			Name: "main", Role: "assistant", Text: reply,
		})
	}
	if pre != "" {
		blocks = append(blocks, partyPromptBlock("party-pre", "system", pre))
	}
	if example := m.partyExampleBlock(ctx, chatID); example != nil {
		blocks = append(blocks, *example)
	}
	if definition := strings.TrimSpace(character.RenderParty(participants)); definition != "" {
		blocks = append(blocks, scroll.Block{
			Section: scroll.SectionVolatile, Source: scroll.SourceCharacterInfo,
			Name: "party", Role: "system", Text: definition,
		})
	}

	blocks = append(blocks, partyPromptBlock("party-post", "user", partyTail(post, grouped, names, members)))

	// The shared prelude is protected; only volatile history is droppable,
	// and instructions/tail are never trimmed.
	blocks, _ = prompt.Budget(blocks, prefixLen, maxWindow, m.tokenCounter(ctx, chatID))
	return prompt.Messages(blocks, m.promptRules(ctx, chatID)), nil
}

// partyShortMessages builds the short party format: party instructions,
// triggered lore, history bounded by the connection window, then the post
// instruction.
func (m *Manager) partyShortMessages(ctx context.Context, chatID int64, gen *generation, members []partyMember, grouped bool, mainReply, pre, post string, names []string, participants []character.Participant) ([]api.Message, error) {
	payload, err := m.contextWindowPartyFor(ctx, chatID, gen.rc.ID)
	if err != nil {
		return nil, err
	}
	lore, history := shortContext(payload.Blocks)

	blocks := make([]scroll.Block, 0, len(lore)+len(history)+6)
	if pre != "" {
		blocks = append(blocks, partyPromptBlock("party-pre", "system", pre))
	}
	if example := m.partyExampleBlock(ctx, chatID); example != nil {
		blocks = append(blocks, *example)
	}
	blocks = append(blocks, lore...)
	blocks = append(blocks, partyProfileBlocks(members)...)
	if definition := strings.TrimSpace(character.RenderParty(participants)); definition != "" {
		blocks = append(blocks, scroll.Block{
			Section: scroll.SectionVolatile, Source: scroll.SourceCharacterInfo,
			Name: "party", Role: "system", Text: definition,
		})
	}
	prefixLen := len(blocks)
	blocks = append(blocks, history...)
	if reply := strings.TrimSpace(mainReply); reply != "" {
		blocks = append(blocks, scroll.Block{
			Section: scroll.SectionVolatile, Source: scroll.SourceTransientTurn,
			Name: "main", Role: "assistant", Text: reply,
		})
	}
	blocks = append(blocks, partyPromptBlock("party-post", "user", partyTail(post, grouped, names, members)))

	maxWindow := partySpecializedWindow(gen, payload.MaxWindow)
	blocks, _ = prompt.Budget(blocks, prefixLen, maxWindow, m.tokenCounter(ctx, chatID))
	return prompt.Messages(blocks, m.promptRules(ctx, chatID)), nil
}

// partyTail joins the configured post instruction with the structural
// response directive.
func partyTail(post string, grouped bool, names []string, members []partyMember) string {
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
	return tail + directive
}

// partyExampleBlock renders the active universe's party-generation example
// (a card field, never connection data).
func (m *Manager) partyExampleBlock(ctx context.Context, chatID int64) *scroll.Block {
	if m.universes == nil {
		return nil
	}
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return nil
	}
	card, ok := m.universes.Get(settings[chatsettings.Universe])
	if !ok {
		return nil
	}
	text := strings.TrimSpace(card.PartyExample)
	if text == "" {
		return nil
	}
	text = macros.ExpandSelf(text, identity.DisplayName(card.Name))
	block := partyPromptBlock("party-example", "system", "[party_example]\n"+text)
	return &block
}

// partyProfileBlocks renders the selected members' plain personality and
// example text. These are generation-specific fields, separate from the G5
// description/notes/entries data.
func partyProfileBlocks(members []partyMember) []scroll.Block {
	out := make([]scroll.Block, 0, len(members)*2)
	for _, pm := range members {
		name := identity.DisplayName(pm.Char.Name)
		if text := strings.TrimSpace(macros.ExpandSelf(pm.Char.Personality, name)); text != "" {
			out = append(out, partyPromptBlock("party-personality", "system",
				"[party_personality]\n"+name+":\n"+text))
		}
		if text := strings.TrimSpace(macros.ExpandSelf(pm.Char.Example, name)); text != "" {
			out = append(out, partyPromptBlock("party-example", "system",
				"[party_example]\n"+name+":\n"+text))
		}
	}
	return out
}

// partyPromptBlock builds one synthetic party instruction block.
func partyPromptBlock(name, role, text string) scroll.Block {
	return scroll.Block{
		Section: scroll.SectionVolatile, Source: scroll.SourcePartyPrompt,
		Name: name, Role: role, Text: strings.TrimSpace(text),
	}
}

// partyMessagesForMember is used by per-member regeneration.
func (m *Manager) partyMessagesForMember(ctx context.Context, chatID, member int64, grouped bool, mainReply string) ([]api.Message, bool, error) {
	settings, err := m.EffectivePartySettings(ctx, chatID)
	if err != nil {
		return nil, false, err
	}
	roster, err := m.partyRoster(ctx, chatID)
	if err != nil {
		return nil, false, err
	}
	for _, pm := range roster {
		if pm.Row.ID == member {
			gen, err := m.preparePartyMemberGeneration(ctx, chatID, pm)
			if err != nil {
				return nil, false, err
			}
			return m.partyMessages(ctx, chatID, settings, []partyMember{pm}, grouped, mainReply, gen.rc.ID)
		}
	}
	return nil, false, fmt.Errorf("%w: party member %d not found", apperr.ErrValidation, member)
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
	rest := decodeXMLEntities(text)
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
// decodeXMLEntities makes providers that escape angle brackets/basic quotes
// in text output parseable without altering ordinary prose.
func decodeXMLEntities(text string) string {
	if !strings.Contains(text, "&") {
		return text
	}
	return strings.NewReplacer(
		"&lt;", "<",
		"&gt;", ">",
		"&quot;", "\"",
		"&apos;", "'",
		"&#39;", "'",
	).Replace(text)
}

// turnName extracts the speaker name from a turn tag. It accepts the
// canonical character="Name", the common speaker/name/who aliases, single or
// double quotes, and unquoted values (character=Mira).
func turnName(tag string) string {
	lower := strings.ToLower(tag)
	for _, key := range []string{"character", "speaker", "name", "who"} {
		idx := strings.Index(lower, key)
		if idx < 0 {
			continue
		}
		rest := tag[idx+len(key):]
		eq := strings.Index(rest, "=")
		if eq < 0 {
			continue
		}
		rest = strings.TrimSpace(rest[eq+1:])
		if rest == "" {
			continue
		}
		if quote := rest[0]; quote == '"' || quote == '\'' {
			end := strings.IndexByte(rest[1:], quote)
			if end < 0 {
				continue
			}
			return strings.TrimSpace(rest[1 : 1+end])
		}
		end := strings.IndexAny(rest, " \t\r\n/>")
		if end < 0 {
			end = len(rest)
		}
		return strings.TrimSpace(rest[:end])
	}
	return ""
}
