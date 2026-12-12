package chat

import (
	"context"
	"fmt"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/macros"
	"chronicles-decree/server/src/promptscope"
	"chronicles-decree/server/src/scroll"
)

// buildPartyHistoryBlocks returns the cached Scroll prefix (static + scroll),
// the volatile chat turns, and the post promptbook blocks for party
// generation. The party surface reuses the audience blocks scoped to it;
// party-specific instructions are appended after that shared prelude. The
// action-writer instruction is skipped (it targets main replies). main is the
// pull's newest message: a referenced primary row is stripped from the turns.
func (m *Manager) buildPartyHistoryBlocks(ctx context.Context, chatID int64, main scroll.Main) (prefix, turns, posts []scroll.Block, maxWindow int, prefixHash string, err error) {
	payload, err := m.windowFor(ctx, chatID, partyWindow(0, main))
	if err != nil {
		return nil, nil, nil, 0, "", err
	}
	prefix, turns, _, posts = splitUniversePayload(payload.Blocks)
	return prefix, turns, posts, payload.MaxWindow, payload.PrefixHash, nil
}

// partyMessages builds the provider messages for one member or a group.
// Piggyback reuses the party surface payload when the call runs on the
// universe connection identity and the connection does not force
// specialization. Otherwise the short party format is used. main is the pull
// reference (the primary reply is stripped from history); mainText is that
// row's committed text, rendered once through the main seam. The returned
// profile identifies the exact payload the call will send.
func (m *Manager) partyMessages(ctx context.Context, chatID int64, settings PartySettings, members []partyMember, grouped bool, main scroll.Main, mainText string, connID int64) (profilePrompt, error) {
	sticky := settings.TriggerMode == PartyTriggerModeSticky
	pre := strings.TrimSpace(settings.PartyGeneration.Single)
	if sticky {
		pre = strings.TrimSpace(settings.PartyGeneration.SingleSticky)
	}
	if grouped {
		pre = strings.TrimSpace(settings.PartyGeneration.Group)
		if sticky {
			pre = strings.TrimSpace(settings.PartyGeneration.GroupSticky)
		}
	}

	partyCtx := identity.DisplayName(members[0].Char.Name)
	if grouped {
		names := make([]string, 0, len(members))
		for _, pm := range members {
			names = append(names, identity.DisplayName(pm.Char.Name))
		}
		partyCtx = strings.Join(names, ", ")
	}
	// {{party}} is builder context; {{user}} is expanded by prompt.Messages.
	pre = macros.ExpandParty(pre, partyCtx)
	shortPost := macros.ExpandParty(strings.TrimSpace(settings.PartyGeneration.PostInstruct), partyCtx)
	piggybackPost := macros.ExpandParty(strings.TrimSpace(settings.PartyGeneration.PostInstructPiggyback), partyCtx)

	gen, err := m.prepareGenerationFor(ctx, chatID, connID)
	if err != nil {
		// Preview paths may run without a secret store; fall back to the
		// cache-preserving piggyback shape.
		return m.partyPiggybackMessages(ctx, chatID, members, main, mainText, pre, piggybackPost, connID)
	}
	universeGen, chatErr := m.prepareGenerationFor(ctx, chatID, 0)
	piggyback := chatErr == nil && m.sameIdentity(ctx, gen, universeGen) &&
		!partySpecializedEnabled(&gen.rc)

	if piggyback {
		return m.partyPiggybackMessages(ctx, chatID, members, main, mainText, pre, piggybackPost, connID)
	}
	return m.partyShortMessages(ctx, chatID, gen, members, main, mainText, pre, shortPost)
}

// partyPiggybackMessages reuses the universe payload prefix and appends the
// party-specific tail. It keeps its own profile entry; the scene id is never
// touched even when the provider cache key matches.
func (m *Manager) partyPiggybackMessages(ctx context.Context, chatID int64, members []partyMember, main scroll.Main, mainText, pre, post string, connID int64) (profilePrompt, error) {
	prefix, turns, posts, maxWindow, prefixHash, err := m.buildPartyHistoryBlocks(ctx, chatID, main)
	if err != nil {
		return profilePrompt{}, err
	}

	activeInfo := characterInfoBlock(m.activeMembers(ctx, chatID))
	profile := partyProfileBlocks(members)
	memberInfo := characterInfoBlock(members)
	trimPrefix := len(prefix) + len(profile)
	if activeInfo != nil {
		trimPrefix++
	}
	plan := scroll.ProfilePlan{
		Kind: scroll.ProfilePartyPiggyback, Surface: promptscope.Party,
		ConnID: connID,
		Prefix: prefix, Turns: turns,
		ActiveInfo: activeInfo, Profile: profile, MemberInfo: memberInfo,
		Main: assistantMain(mainText), MainRef: main, Pre: pre,
		Example:        m.partyExampleBlock(ctx, chatID),
		Post:           post,
		PromptbookPost: posts,
		BasePrefixHash: prefixHash,
		TrimPrefix:     trimPrefix, MaxWindow: maxWindow,
	}
	return m.renderProfile(ctx, chatID, plan), nil
}

// partyShortMessages builds the short party format: party instructions,
// triggered lore, history bounded by the connection window, then the post
// instruction. Only the stable leading blocks are hashed.
func (m *Manager) partyShortMessages(ctx context.Context, chatID int64, gen *generation, members []partyMember, main scroll.Main, mainText, pre, post string) (profilePrompt, error) {
	payload, err := m.windowFor(ctx, chatID, partyShortWindow(gen.rc.ID, main))
	if err != nil {
		return profilePrompt{}, err
	}
	lore, history := shortContext(payload.Blocks)
	_, _, _, promptbookPosts := splitUniversePayload(payload.Blocks)
	profile := partyProfileBlocks(members)
	memberInfo := characterInfoBlock(members)
	example := m.partyExampleBlock(ctx, chatID)
	trimPrefix := len(lore) + len(profile)
	if pre != "" {
		trimPrefix++
	}
	if example != nil {
		trimPrefix++
	}
	if memberInfo != nil {
		trimPrefix++
	}
	plan := scroll.ProfilePlan{
		Kind: scroll.ProfilePartyShort, Surface: promptscope.Party,
		Grouping: scroll.GroupPartyRows, ConnID: gen.rc.ID,
		Lore: lore, Turns: history, Profile: profile, MemberInfo: memberInfo,
		Pre: pre, Example: example,
		Main:           assistantMain(mainText),
		MainRef:        main,
		Post:           post,
		PromptbookPost: promptbookPosts,
		TrimPrefix:     trimPrefix, HashPrefix: trimPrefix,
		MaxWindow: partySpecializedWindow(gen, payload.MaxWindow),
	}
	return m.renderProfile(ctx, chatID, plan), nil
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
func (m *Manager) partyMessagesForMember(ctx context.Context, chatID, member int64, grouped bool, main scroll.Main, mainText string) (profilePrompt, error) {
	settings, err := m.EffectivePartySettings(ctx, chatID)
	if err != nil {
		return profilePrompt{}, err
	}
	roster, err := m.partyRoster(ctx, chatID)
	if err != nil {
		return profilePrompt{}, err
	}
	for _, pm := range roster {
		if pm.Row.ID == member {
			gen, err := m.preparePartyMemberGeneration(ctx, chatID, pm)
			if err != nil {
				return profilePrompt{}, err
			}
			return m.partyMessages(ctx, chatID, settings, []partyMember{pm}, grouped, main, mainText, gen.rc.ID)
		}
	}
	return profilePrompt{}, fmt.Errorf("%w: party member %d not found", apperr.ErrValidation, member)
}

// partyConnectionChoice is the single party connection precedence: a member
// card's own connection, else the chat party-response override, else the chat
// connection (0). A nil member selects the grouped-party connection instead.
func partyConnectionChoice(settings PartySettings, pm *partyMember) int64 {
	if pm != nil {
		if pm.Cfg.ConnectionID > 0 {
			return pm.Cfg.ConnectionID
		}
		return settings.PartyResponseConnectionID
	}
	if settings.GroupConnection == PartyConnParty {
		return settings.PartyGenerationConnectionID
	}
	return 0
}

// resolvePartyGeneration prepares the chosen party connection. An inherited
// default may be stale after a connection delete, so a failed positive id
// falls back to the chat connection (0) at generation time.
func (m *Manager) resolvePartyGeneration(ctx context.Context, chatID, connID int64) (*generation, error) {
	gen, err := m.prepareGenerationFor(ctx, chatID, connID)
	if err != nil && connID > 0 {
		if fallback, ferr := m.prepareGenerationFor(ctx, chatID, 0); ferr == nil {
			return fallback, nil
		}
	}
	return gen, err
}

// partyConnectionID resolves the effective connection id without fetching its
// secret, so the debug preview describes the prompt generation will run. It
// applies the same stale-id fallback as resolvePartyGeneration.
func (m *Manager) partyConnectionID(ctx context.Context, connID int64) int64 {
	if connID > 0 {
		if err := m.validateConnection(ctx, connID, useChat); err != nil {
			return 0
		}
	}
	return connID
}

// preparePartyMemberGeneration resolves the single-member connection:
// member card > chat party-response override > user default > chat.
func (m *Manager) preparePartyMemberGeneration(ctx context.Context, chatID int64, pm partyMember) (*generation, error) {
	var settings PartySettings
	if pm.Cfg.ConnectionID < 1 {
		var err error
		settings, err = m.EffectivePartySettings(ctx, chatID)
		if err != nil {
			return nil, err
		}
	}
	return m.resolvePartyGeneration(ctx, chatID, partyConnectionChoice(settings, &pm))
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
	return m.resolvePartyGeneration(ctx, chatID, partyConnectionChoice(settings, nil))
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
