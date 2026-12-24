package generation

// prompt.go owns the reply pipeline's prompt assembly helpers: static snapshot
// sources, render rules, command macro expansion, regex compilation, party
// prompt layering, grouped-output parsing, and small payload decoders.

import (
	"context"
	"encoding/json"
	"regexp"
	"strings"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/macros"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/regex"
	"chronicles-decree/server/internal/scroll"
)

// snapshotSource serves one already-fetched snapshot to scroll.Pull so a call
// never takes two snapshots for the same prompt build.
type snapshotSource struct {
	snap scroll.Snapshot
}

func (s snapshotSource) Snapshot(_ context.Context, _ string) (scroll.Snapshot, error) {
	return s.snap, nil
}

func snapshotUser(snap scroll.Snapshot) string {
	return strings.TrimSpace(snap.Settings.UserDisplayName)
}

func snapshotUniverse(snap scroll.Snapshot) string {
	if name := strings.TrimSpace(snap.Settings.UniverseDisplayName); name != "" {
		return name
	}
	if snap.Card != nil {
		return strings.TrimSpace(snap.Card.Name)
	}
	return ""
}

// universeDisplayName is the row author / prompt universe name for a snapshot.
func universeDisplayName(snap scroll.Snapshot) string {
	if name := strings.TrimSpace(snap.Settings.UniverseDisplayName); name != "" {
		return name
	}
	if snap.Card != nil {
		return strings.TrimSpace(snap.Card.Name)
	}
	return ""
}

// rosterNames returns the ordered display names and whether the first member
// is the user row (positional, never name matched).
func rosterNames(roster scroll.PartyRoster) ([]string, bool) {
	names := make([]string, 0, len(roster.Members))
	hasUser := false
	for i, member := range roster.Members {
		name := strings.TrimSpace(roster.Names[member.ID])
		if name == "" {
			name = strings.TrimSpace(member.Name)
		}
		names = append(names, name)
		if i == 0 && member.IsUser {
			hasUser = true
		}
	}
	return names, hasUser
}

func cloneNames(in map[string]string) map[string]string {
	if len(in) == 0 {
		return nil
	}
	out := make(map[string]string, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}

// compileRules compiles the snapshot's scoped card/profile regex rule sets
// with the chat's user and card/universe self names. Invalid rules are skipped.
func compileRules(snap scroll.Snapshot) *regex.Engine {
	return scroll.CompileRules(snap, snapshotUser(snap), snapshotUniverse(snap))
}

// buildRenderRules builds the single scroll.RenderRules context for one call.
func buildRenderRules(snap scroll.Snapshot, engine *regex.Engine, partyText, target string) scroll.RenderRules {
	roster, hasUser := rosterNames(snap.Party)
	return scroll.RenderRules{
		User:       snapshotUser(snap),
		Universe:   snapshotUniverse(snap),
		Self:       "",
		Party:      partyText,
		ImageModel: snap.ImageModel,
		Roster:     roster,
		HasUser:    hasUser,
		FinalRole:  snap.FinalRole,
		Regex:      engine,
		Target:     target,
		Names:      cloneNames(snap.Party.Names),
	}
}

// commandMacroValues builds the one-pass command macro value map (user,
// universe, self, party, image_model, roster tokens). Blank values are omitted
// so ExpandCommand leaves their tokens literal.
func commandMacroValues(snap scroll.Snapshot, partyText string) map[string]string {
	values := map[string]string{}
	add := func(name, value string) {
		if v := strings.TrimSpace(value); v != "" {
			values[name] = v
		}
	}
	universe := snapshotUniverse(snap)
	add("user", snapshotUser(snap))
	add("universe", universe)
	add("self", universe)
	add("party", partyText)
	add("image_model", snap.ImageModel)

	roster, hasUser := rosterNames(snap.Party)
	if len(roster) > 0 {
		add("allparty", strings.Join(roster, ", "))
		others := roster
		if hasUser {
			others = roster[1:]
		}
		if len(others) > 0 {
			add("allnotuser", strings.Join(others, ", "))
			add("firstnotuser", others[0])
		}
	}
	return values
}

func commandMacroExpander(snap scroll.Snapshot, partyText string) func(string) string {
	values := commandMacroValues(snap, partyText)
	return func(text string) string {
		return macros.ExpandCommand(text, values)
	}
}

// providerMessages renders combined payload blocks/main to provider messages.
func providerMessages(payload scroll.Payload, rules scroll.RenderRules) []api.Message {
	blocks := make([]scroll.Block, 0, len(payload.Blocks)+len(payload.Main))
	blocks = append(blocks, payload.Blocks...)
	blocks = append(blocks, payload.Main...)
	rendered := scroll.RenderMessages(blocks, rules)
	out := make([]api.Message, 0, len(rendered))
	for _, msg := range rendered {
		out = append(out, api.Message{Role: msg.Role, Content: msg.Content, CacheBreaks: msg.CacheBreaks})
	}
	return out
}

// memberDisplayName resolves a selected party member's display name from the
// roster names projection, then the stored member name, then the sheet name.
func memberDisplayName(snap scroll.Snapshot, member party.Member) string {
	if name := strings.TrimSpace(snap.Party.Names[member.ID]); name != "" {
		return name
	}
	if name := strings.TrimSpace(member.Name); name != "" {
		return name
	}
	if sheet, ok := characterSheet(snap, member); ok {
		if name := strings.TrimSpace(sheet.Name); name != "" {
			return name
		}
	}
	return ""
}

func characterSheet(snap scroll.Snapshot, member party.Member) (scroll.CharacterSheet, bool) {
	id := strings.TrimSpace(member.CharacterID)
	if id == "" || snap.Characters == nil {
		return scroll.CharacterSheet{}, false
	}
	sheet, ok := snap.Characters[id]
	return sheet, ok
}

func partyTextForMembers(snap scroll.Snapshot, members []party.Member) string {
	names := make([]string, 0, len(members))
	for _, member := range members {
		if name := memberDisplayName(snap, member); name != "" {
			names = append(names, name)
		}
	}
	return strings.Join(names, ", ")
}

func joinNonEmpty(sep string, parts ...string) string {
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		if s := strings.TrimSpace(part); s != "" {
			out = append(out, s)
		}
	}
	return strings.Join(out, sep)
}

func stringOverride(overrides map[string]any, key string) string {
	if overrides == nil {
		return ""
	}
	s, _ := overrides[key].(string)
	return strings.TrimSpace(s)
}

func memberPersona(snap scroll.Snapshot, memberID string) string {
	for _, member := range snap.Party.Members {
		if member.ID != memberID {
			continue
		}
		if persona := strings.TrimSpace(member.Persona); persona != "" {
			return persona
		}
	}
	return ""
}

// buildMemberInfo layers profile member_info then each selected member's
// roster persona / character sheet facts (Name, Description, Personality).
func buildMemberInfo(snap scroll.Snapshot, members []party.Member, base string) string {
	parts := []string{base}
	for _, member := range members {
		lines := make([]string, 0, 4)
		if sheet, ok := characterSheet(snap, member); ok {
			if name := memberDisplayName(snap, member); name != "" {
				lines = append(lines, "Name: "+name)
			}
			if desc := strings.TrimSpace(sheet.Description); desc != "" {
				lines = append(lines, "Description: "+desc)
			}
			if pers := strings.TrimSpace(sheet.Personality); pers != "" {
				lines = append(lines, "Personality: "+pers)
			}
		}
		if persona := memberPersona(snap, member.ID); persona != "" {
			lines = append(lines, "Persona: "+persona)
		}
		if len(lines) > 0 {
			parts = append(parts, strings.Join(lines, "\n"))
		}
	}
	return joinNonEmpty("\n\n", parts...)
}

// buildExample layers profile example then each selected member's sheet
// example dialogue.
func buildExample(snap scroll.Snapshot, members []party.Member, base string) string {
	parts := []string{base}
	for _, member := range members {
		sheet, ok := characterSheet(snap, member)
		if !ok {
			continue
		}
		example := strings.TrimSpace(sheet.Example)
		if example == "" {
			continue
		}
		if name := memberDisplayName(snap, member); name != "" {
			parts = append(parts, name+":\n"+example)
		} else {
			parts = append(parts, example)
		}
	}
	return joinNonEmpty("\n\n", parts...)
}

// DecoratePartyPrompts is the shared execution/preview party prompt formatter:
// profile -> member instruction layering, single/sticky/group selection, and
// member info/example layering. It never mutates shared slices.
func DecoratePartyPrompts(snap scroll.Snapshot, members []party.Member, grouped bool, sticky bool, piggyback bool) scroll.PartyPrompts {
	return decoratePartyPrompts(snap, members, grouped, sticky, piggyback)
}

// DecorateUniversePrompts is the shared execution/preview universe member
// decoration: layer member info/example without party instruction selection.
func DecorateUniversePrompts(snap scroll.Snapshot, members []party.Member) scroll.PartyPrompts {
	pp := snap.PartyPrompts
	pp.MemberInfo = buildMemberInfo(snap, members, pp.MemberInfo)
	pp.Example = buildExample(snap, members, pp.Example)
	return pp
}

// decoratePartyPrompts applies the profile -> member instruction layering and
// selects single/sticky/group prompt variants for one party call. It never
// mutates shared slices; the returned value is assigned to the call snapshot.
func decoratePartyPrompts(snap scroll.Snapshot, members []party.Member, grouped bool, sticky bool, piggyback bool) scroll.PartyPrompts {
	pp := snap.PartyPrompts
	basePre := pp.Pre
	if grouped {
		if sticky && strings.TrimSpace(pp.GroupSticky) != "" {
			basePre = pp.GroupSticky
		} else if strings.TrimSpace(pp.Group) != "" {
			basePre = pp.Group
		}
	} else {
		if sticky && strings.TrimSpace(pp.SingleSticky) != "" {
			basePre = pp.SingleSticky
		} else if strings.TrimSpace(pp.Single) != "" {
			basePre = pp.Single
		}
	}
	preParts := []string{basePre, pp.InstructionAppend}
	for _, member := range members {
		preParts = append(preParts, stringOverride(member.Overrides, party.OverrideInstructionAppend))
	}
	pp.Pre = joinNonEmpty("\n\n", preParts...)
	if piggyback && strings.TrimSpace(pp.PostPiggyback) != "" {
		pp.Post = pp.PostPiggyback
	}
	pp.MemberInfo = buildMemberInfo(snap, members, pp.MemberInfo)
	pp.Example = buildExample(snap, members, pp.Example)
	return pp
}

// Party wrapper tags (<turn ...>, </turn>, <party_turn>, </party_turn>) are
// hidden while streaming and stripped from universe output.
var wrapperTagRe = regexp.MustCompile(`(?is)</?(?:turn\b[^>]*|party_turn\s*)>`)

// turnSectionRe parses one complete grouped <turn character="Name">...</turn>
// section (case-insensitive tag, dotall body).
var turnSectionRe = regexp.MustCompile(`(?is)<turn\s+character\s*=\s*["']([^"']*)["']\s*>(.*?)</turn\s*>`)

// parseTurnSections parses complete ordered <turn character="Name"> sections
// with trimmed names and bodies plus any trimmed text outside complete
// sections. Incomplete/unclosed markup is not matched and is returned in
// outside for lenient fallback handling.
func parseTurnSections(raw string) (sections []party.GroupSection, outside string) {
	matches := turnSectionRe.FindAllStringSubmatchIndex(raw, -1)
	if len(matches) == 0 {
		return nil, strings.TrimSpace(raw)
	}
	outsideParts := make([]string, 0, len(matches)+1)
	last := 0
	for _, m := range matches {
		if m[0] > last {
			if gap := strings.TrimSpace(raw[last:m[0]]); gap != "" {
				outsideParts = append(outsideParts, gap)
			}
		}
		name := ""
		if m[2] >= 0 && m[3] >= 0 {
			name = strings.TrimSpace(raw[m[2]:m[3]])
		}
		body := ""
		if m[4] >= 0 && m[5] >= 0 {
			body = strings.TrimSpace(raw[m[4]:m[5]])
		}
		sections = append(sections, party.GroupSection{Name: name, Text: body})
		last = m[1]
	}
	if last < len(raw) {
		if tail := strings.TrimSpace(raw[last:]); tail != "" {
			outsideParts = append(outsideParts, tail)
		}
	}
	return sections, strings.Join(outsideParts, "\n\n")
}

// partialWrapperTag reports whether suffix (starting at a '<') could still
// become a turn/party_turn wrapper tag once more text arrives.
func partialWrapperTag(suffix string) bool {
	lower := strings.ToLower(suffix)
	closed := false
	trimmed := lower
	if strings.HasPrefix(lower, "</") {
		closed = true
		trimmed = lower[2:]
	} else if strings.HasPrefix(lower, "<") {
		trimmed = lower[1:]
	} else {
		return false
	}
	if trimmed == "" {
		return true
	}
	for _, name := range []string{"turn", "party_turn"} {
		if strings.HasPrefix(name, trimmed) {
			return true
		}
		if strings.HasPrefix(trimmed, name) {
			rest := trimmed[len(name):]
			if rest == "" {
				return true
			}
			if strings.ContainsAny(rest[:1], " \t\r\n>") {
				return true
			}
			if closed && strings.ContainsAny(rest[:1], " \t\r\n") {
				return true
			}
		}
	}
	return false
}

func trailingPartialWrapperIndex(text string) (int, bool) {
	idx := strings.LastIndex(text, "<")
	if idx < 0 || idx < strings.LastIndex(text, ">") {
		return 0, false
	}
	if partialWrapperTag(text[idx:]) {
		return idx, true
	}
	return 0, false
}

// stripPartyWrappersPartial removes complete wrapper tags and withholds a
// trailing incomplete wrapper tag candidate while streaming.
func stripPartyWrappersPartial(text string) string {
	out := wrapperTagRe.ReplaceAllString(text, "")
	if idx, ok := trailingPartialWrapperIndex(out); ok {
		out = out[:idx]
	}
	return out
}

// stripPartyWrapperTags removes complete wrapper tags and any trailing
// incomplete wrapper tag markup from final output.
func stripPartyWrapperTags(text string) string {
	out := wrapperTagRe.ReplaceAllString(text, "")
	if idx, ok := trailingPartialWrapperIndex(out); ok {
		out = out[:idx]
	}
	return out
}

func decodePayloadMap(m map[string]any, out any) error {
	raw, err := json.Marshal(m)
	if err != nil {
		return apperr.Validation("invalid action payload", err.Error())
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return apperr.Validation("invalid action payload", err.Error())
	}
	return nil
}

func stagePlanFromPayload(sp stagePlanPayload) chat.StagePlan {
	plan := chat.StagePlan{
		Stage:    strings.TrimSpace(sp.Stage),
		Kind:     sp.Kind,
		Role:     sp.Role,
		Author:   sp.Author,
		MemberID: sp.MemberID,
		Origin:   sp.Origin,
	}
	if plan.Role == "" {
		plan.Role = "assistant"
	}
	if sp.Meta != nil {
		plan.Meta.Phase = sp.Meta.Phase
		plan.Meta.JobID = sp.Meta.JobID
	}
	return plan
}

// isPrimaryReplyRow reports whether a row is a committed primary scene reply
// (assistant, normal origin, no member, reply/continue phase); greetings and
// party/universe rows are excluded.
func isPrimaryReplyRow(row chat.Row) bool {
	if row.Role != "assistant" || row.Origin != "" || row.MemberID != "" {
		return false
	}
	return row.Meta.Phase == "reply" || row.Meta.Phase == "continue" || row.Meta.Phase == ""
}

func newestPrimaryReplyText(rows []chat.Row) string {
	for i := len(rows) - 1; i >= 0; i-- {
		if isPrimaryReplyRow(rows[i]) {
			return rows[i].Text
		}
	}
	return ""
}

func fallbackPhaseProfile(kind CallKind) scroll.ProfileKind {
	switch kind {
	case CallUniverseGrouped, CallUniverseIndividual, CallUniverseUser:
		return scroll.ProfileUniverseParty
	default:
		return scroll.ProfilePartyPiggyback
	}
}

// phaseWrapperTarget returns the response regex target for a phase stage.
func phaseWrapperTarget(kind string) string {
	if kind == "universe" {
		return regex.TargetToPartyGeneration
	}
	return regex.TargetToPartyResponse
}
