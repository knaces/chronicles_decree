package scroll

import (
	"fmt"
	"slices"
	"sort"
	"strings"

	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/macros"
	"chronicles-decree/server/internal/promptscope"
)

// instructionEnabled resolves an instruction toggle. Required instructions
// cannot be disabled by a chat toggle; otherwise ID (then Name) overrides
// default_toggle.
func instructionEnabled(ins Instruction, toggles map[string]bool) bool {
	if ins.Required {
		return true
	}
	if toggles != nil {
		if ins.ID != "" {
			if v, ok := toggles[ins.ID]; ok {
				return v
			}
		}
		if ins.Name != "" {
			if v, ok := toggles[ins.Name]; ok {
				return v
			}
		}
	}
	return ins.DefaultToggle
}

func enabledPromptbookEntry(entry PromptbookEntry, toggles map[string]bool) bool {
	if toggles == nil {
		return true
	}
	if entry.ID != "" {
		if v, ok := toggles[entry.ID]; ok {
			return v
		}
	}
	if entry.Name != "" {
		if v, ok := toggles[entry.Name]; ok {
			return v
		}
	}
	return true
}

// resolvePromptbookEntries orders attached promptbook entries: profile refs
// first, then chat refs, deduped in first-occurrence order. When no refs are
// configured the snapshot's resolved entry list is used in order.
func resolvePromptbookEntries(snap Snapshot) []PromptbookEntry {
	byID := make(map[string]PromptbookEntry, len(snap.Promptbook))
	byName := make(map[string]PromptbookEntry, len(snap.Promptbook))
	for _, entry := range snap.Promptbook {
		if entry.ID != "" {
			if _, exists := byID[entry.ID]; !exists {
				byID[entry.ID] = entry
			}
		}
		if entry.Name != "" {
			if _, exists := byName[entry.Name]; !exists {
				byName[entry.Name] = entry
			}
		}
	}
	refs := make([]string, 0, len(snap.Scroll.Promptbook)+len(snap.Settings.PromptbookRefs))
	refs = append(refs, snap.Scroll.Promptbook...)
	refs = append(refs, snap.Settings.PromptbookRefs...)
	if len(refs) == 0 {
		out := make([]PromptbookEntry, 0, len(snap.Promptbook))
		seen := map[string]bool{}
		for _, entry := range snap.Promptbook {
			key := entry.ID
			if key == "" {
				key = entry.Name
			}
			if key != "" && seen[key] {
				continue
			}
			if key != "" {
				seen[key] = true
			}
			out = append(out, entry)
		}
		return out
	}
	seen := map[string]bool{}
	out := make([]PromptbookEntry, 0, len(refs))
	for _, ref := range refs {
		ref = strings.TrimSpace(ref)
		if ref == "" {
			continue
		}
		entry, ok := byID[ref]
		if !ok {
			entry, ok = byName[ref]
		}
		if !ok {
			continue
		}
		key := entry.ID
		if key == "" {
			key = entry.Name
		}
		if key != "" && seen[key] {
			continue
		}
		if key != "" {
			seen[key] = true
		}
		out = append(out, entry)
	}
	return out
}

// cardExampleHeader keeps the example from reading as an established event.
const cardExampleHeader = "# Example of the expected style (not part of the story)\n\n"

func cardSelf(snap Snapshot) string {
	if snap.Card == nil {
		return ""
	}
	return strings.TrimSpace(snap.Card.Name)
}

func addStaticBlock(out []Block, section Section, source Source, name, role, text string, scope promptscope.Set, count func(string) int) []Block {
	if strings.TrimSpace(text) == "" {
		return out
	}
	return append(out, Block{
		Section: section, Source: source, Name: name, Role: role,
		Text: text, Tokens: countText(count, text), Scope: scope,
	})
}

// buildStaticBeforeLore builds the static contributors before baked lore. While
// members may reply, it holds only what everyone gets, so every call of the
// chat starts with the same text; what is meant for one kind of call stands in
// its tail (tailInstructions). Without them the story keeps its instructions in
// the cached prefix, since nobody else would read it.
func buildStaticBeforeLore(snap Snapshot, surface promptscope.Surface, count func(string) int) []Block {
	if membersReply(snap) {
		return slices.DeleteFunc(surfaceStatic(snap, promptscope.User, count), func(b Block) bool { return !forEveryone(b) })
	}
	if startsWithStory(snap, surface) {
		surface = promptscope.User
	}
	return surfaceStatic(snap, surface, count)
}

// membersReply reports whether anyone beside the user and the narrator may
// reply on their own.
func membersReply(snap Snapshot) bool {
	return slices.ContainsFunc(snap.Party.Members, func(m PartyMember) bool { return m.Enabled && !m.IsUser })
}

func forEveryone(b Block) bool {
	return !slices.ContainsFunc(promptscope.All(), func(s promptscope.Surface) bool { return !b.Scope.Includes(s) })
}

// startsWithStory reports whether a call the user asked for, in a chat whose
// members do not reply on their own, can send the story's static section as it
// is. It cannot while an instruction there is scoped away from it. The
// instructions of characters do not count: each stands under its character's
// name.
func startsWithStory(snap Snapshot, surface promptscope.Surface) bool {
	snap.Characters = nil
	return !slices.ContainsFunc(surfaceStatic(snap, promptscope.User, nil), func(b Block) bool {
		return !b.Scope.Includes(surface)
	})
}

// tailInstructions is what a call adds to the static section it starts with:
// instructions of its surface that are not in there, then those of the
// characters a party or universe call writes for or answers. The latter are
// repeated on purpose where the shared part lists them among everyone's.
func tailInstructions(snap Snapshot, profile ProfileKind, surface promptscope.Surface, count func(string) int) []Block {
	inPrefix := func(b Block) bool { return b.Scope.Includes(promptscope.User) }
	if membersReply(snap) {
		inPrefix = forEveryone
	} else if !startsWithStory(snap, surface) {
		inPrefix = func(Block) bool { return true }
	}
	var out []Block
	if profileIncludesStaticPrefix(profile) {
		for _, b := range surfaceStatic(snap, surface, count) {
			if !inPrefix(b) {
				out = addStaticBlock(out, SectionVolatile, b.Source, b.Name, b.Role, snap.state.fill(b.Text), b.Scope, count)
			}
		}
	}
	if surface == promptscope.User {
		return out
	}
	return append(out, characterInstructions(snap, surface, SectionVolatile, false, count)...)
}

// surfaceStatic lists the static contributors of one surface: card
// instructions -> card example -> characters' instructions (story only) ->
// promptbook instructions -> scenario instruction -> chat define -> party cast.
func surfaceStatic(snap Snapshot, surface promptscope.Surface, count func(string) int) []Block {
	var out []Block
	self := cardSelf(snap)

	if snap.Card != nil {
		for _, ins := range snap.Card.Instructions {
			if !instructionEnabled(ins, snap.Settings.InstructionToggles) {
				continue
			}
			if !ins.Scope.Includes(surface) {
				continue
			}
			text := macros.ExpandSelf(ins.Text, self)
			out = addStaticBlock(out, SectionStatic, SourceCardInstruction, ins.Name, "system", text, ins.Scope, count)
		}
		example := strings.TrimSpace(macros.ExpandSelf(snap.Card.Example, self))
		if example != "" {
			out = addStaticBlock(out, SectionStatic, SourceCardExample, "example", "system", cardExampleHeader+example, nil, count)
		}
	}

	if surface == promptscope.User {
		out = append(out, characterInstructions(snap, surface, SectionStatic, false, count)...)
	}

	for _, entry := range resolvePromptbookEntries(snap) {
		if strings.EqualFold(strings.TrimSpace(entry.Placement), "post") {
			continue
		}
		if !enabledPromptbookEntry(entry, snap.Settings.PromptbookToggles) {
			continue
		}
		if !entry.Scope.Includes(surface) {
			continue
		}
		name := entry.Name
		if name == "" {
			name = entry.ID
		}
		out = addStaticBlock(out, SectionStatic, SourceUserSupplement, name, "system", entry.Text, entry.Scope, count)
	}

	if snap.Scenario != nil {
		if strings.TrimSpace(snap.Scenario.Instruction) != "" {
			text := macros.ExpandSelf(snap.Scenario.Instruction, self)
			out = addStaticBlock(out, SectionStatic, SourceScenarioInstruction, snap.Scenario.Name, "system", text, nil, count)
		}
	}

	if name := chatUserName(snap); name != "" {
		text := "The user is " + name + "."
		out = addStaticBlock(out, SectionStatic, SourceChatDefine, "user", "system", text, nil, count)
	}

	if cast := renderPartyCast(snap); cast != "" {
		out = addStaticBlock(out, SectionStatic, SourcePartyCast, "party", "system", cast, nil, count)
	}
	return out
}

func chatUserName(snap Snapshot) string {
	for _, member := range snap.Party.Members {
		if !member.IsUser {
			continue
		}
		name := strings.TrimSpace(member.Name)
		if name == "" && snap.Party.Names != nil {
			name = strings.TrimSpace(snap.Party.Names[member.ID])
		}
		if name != "" {
			return name
		}
	}
	return strings.TrimSpace(snap.Settings.UserDisplayName)
}

func partyMemberName(snap Snapshot, member PartyMember) string {
	name := strings.TrimSpace(member.Name)
	if name == "" && snap.Party.Names != nil {
		name = strings.TrimSpace(snap.Party.Names[member.ID])
	}
	return name
}

// renderPartyCast lists every attached member. Whether one may reply or is in
// the scene is left out, so switching it keeps the sent prefix.
func renderPartyCast(snap Snapshot) string {
	var names []string
	for _, member := range snap.Party.Members {
		if member.IsUser {
			continue
		}
		name := partyMemberName(snap, member)
		if name == "" {
			continue
		}
		names = append(names, "- "+name)
	}
	if len(names) == 0 {
		return ""
	}
	return "# Party\n\n" + strings.Join(names, "\n")
}

func promptbookPostBlocks(snap Snapshot, surface promptscope.Surface, count func(string) int) []Block {
	var out []Block
	for _, entry := range resolvePromptbookEntries(snap) {
		if !strings.EqualFold(strings.TrimSpace(entry.Placement), "post") {
			continue
		}
		if !enabledPromptbookEntry(entry, snap.Settings.PromptbookToggles) {
			continue
		}
		if !entry.Scope.Includes(surface) {
			continue
		}
		name := entry.Name
		if name == "" {
			name = entry.ID
		}
		out = addStaticBlock(out, SectionVolatile, SourceUserPostSupplement, name, "system", snap.state.fill(entry.Text), entry.Scope, count)
	}
	return out
}

// buildPostBlocks returns card post, scenario post, and promptbook post blocks
// in the contract order card -> scenario -> promptbook.
func buildPostBlocks(snap Snapshot, surface promptscope.Surface, count func(string) int) (cardPost, scenarioPost, promptbookPost []Block) {
	self := cardSelf(snap)
	if snap.Card != nil {
		for _, ins := range snap.Card.PostInstructions {
			if !instructionEnabled(ins, snap.Settings.InstructionToggles) {
				continue
			}
			if !ins.Scope.Includes(surface) {
				continue
			}
			text := snap.state.fill(macros.ExpandSelf(ins.Text, self))
			cardPost = addStaticBlock(cardPost, SectionVolatile, SourceCardPostInstruction, ins.Name, "system", text, ins.Scope, count)
		}
	}
	cardPost = append(cardPost, characterInstructions(snap, surface, SectionVolatile, true, count)...)
	if snap.Scenario != nil && strings.TrimSpace(snap.Scenario.PostInstruction) != "" {
		text := snap.state.fill(macros.ExpandSelf(snap.Scenario.PostInstruction, self))
		scenarioPost = addStaticBlock(scenarioPost, SectionVolatile, SourceScenarioPostInstruction,
			snap.Scenario.Name, "system", text, nil, count)
	}
	promptbookPost = promptbookPostBlocks(snap, surface, count)
	return cardPost, scenarioPost, promptbookPost
}

// characterInstructions lists the instructions of characters in party order: of
// every attached one for the main story, else of those the call writes for or
// answers.
func characterInstructions(snap Snapshot, surface promptscope.Surface, section Section, post bool, count func(string) int) []Block {
	speaking := speakingCharacters(snap)
	source := SourceCardInstruction
	if post {
		source = SourceCardPostInstruction
	}
	var out []Block
	seen := map[string]bool{}
	for _, member := range snap.Party.Members {
		sheet, ok := snap.Characters[member.CharacterID]
		if !ok || seen[member.CharacterID] || (surface != promptscope.User && !slices.Contains(speaking, member.CharacterID)) {
			continue
		}
		seen[member.CharacterID] = true
		sets := sheet.Instructions
		if post {
			sets = sheet.PostInstructions
		}
		for _, ins := range sets {
			if !instructionEnabled(ins, snap.Settings.InstructionToggles) || !ins.Scope.Includes(surface) {
				continue
			}
			text := macros.ExpandSelf(ins.Text, sheet.Name)
			if section == SectionVolatile {
				text = snap.state.fillFor(member.CharacterID, text)
			}
			if strings.TrimSpace(text) != "" {
				text = "# " + sheet.Name + "\n\n" + text
			}
			out = addStaticBlock(out, section, source, ins.Name, "system", text, ins.Scope, count)
		}
	}
	return out
}

func buildActionWriter(snap Snapshot, surface promptscope.Surface, count func(string) int) []Block {
	var out []Block
	add := func(name, text string) {
		if text = strings.TrimSpace(text); text != "" {
			out = append(out, Block{
				Section: SectionVolatile, Source: SourceActionWriter, Name: name,
				Role: "system", Text: text, Tokens: countText(count, text),
			})
		}
	}
	add("action-writer", snap.ActionWriter)
	add("expression-writer", expressionWriter(snap, surface))
	return out
}

// expressionWriter lists the feelings of the speakers this call writes for. A
// call whose speakers have no pictures gets no text.
func expressionWriter(snap Snapshot, surface promptscope.Surface) string {
	speakers := []string{""}
	if surface == promptscope.Party {
		speakers = snap.PartyPrompts.Speakers
	}
	var lines []string
	for _, set := range snap.Expressions {
		if len(set.Names) > 0 && slices.Contains(speakers, set.MemberID) {
			lines = append(lines, set.Speaker+": "+strings.Join(set.Names, ", "))
		}
	}
	if len(lines) == 0 {
		return ""
	}
	return strings.ReplaceAll(snap.ExpressionWriter, "{{expressions}}", strings.Join(lines, "\n"))
}

// ---------------------------------------------------------------------------
// Lore integration

func defaultLoreScope() lore.Scope {
	return lore.Scope{
		Chat: true, ActiveParty: true,
		RecursionMax: lore.DefaultRecursionMax,
	}
}

// collectLoreEntries assembles the normalized entry set: Snapshot.ChatLore
// plus character sheet descriptions and lorebooks. Character sheet blocks
// are already normalized by the resolver through the shared lore variant
// defaults; the contributor only fills identity fallbacks and preserves stored
// overrides. Map iteration is made deterministic by sheet id/name order. An entry
// only its character may know is left out of every other call, before anything
// reads it.
func collectLoreEntries(snap Snapshot, surface promptscope.Surface) []lore.Entry {
	out := make([]lore.Entry, 0, len(snap.ChatLore))
	cardName := cardSelf(snap)
	alone := writtenAlone(snap, surface)
	hidden := func(e lore.Entry) bool { return e.Private && (e.Owner == "" || e.Owner != alone) }
	for _, e := range snap.ChatLore {
		if hidden(e) {
			continue
		}
		switch e.Home {
		case lore.HomeUniverse:
			if strings.TrimSpace(e.Self) == "" {
				e.Self = cardName
			}
		case lore.HomeCharacter:
			if strings.TrimSpace(e.Self) == "" && strings.TrimSpace(e.Character) != "" {
				e.Self = strings.TrimSpace(e.Character)
			}
			if strings.TrimSpace(e.Character) == "" && strings.TrimSpace(e.Self) != "" {
				e.Character = strings.TrimSpace(e.Self)
			}
		}
		e.Order = len(out)
		out = append(out, e)
	}
	if len(snap.Characters) == 0 {
		return out
	}
	keys := make([]string, 0, len(snap.Characters))
	for key := range snap.Characters {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		sheet := snap.Characters[key]
		display := strings.TrimSpace(sheet.Name)
		if display == "" {
			display = strings.TrimSpace(key)
		}
		if display == "" {
			continue
		}
		sheetKey := strings.TrimSpace(sheet.ID)
		if sheetKey == "" {
			sheetKey = strings.TrimSpace(key)
		}
		if sheetKey == "" {
			sheetKey = display
		}
		appendCharacterEntry := func(entry lore.Entry, fallbackID string) {
			entry.Owner = sheetKey
			if strings.TrimSpace(entry.Description) == "" || hidden(entry) {
				return
			}
			if entry.Home == "" {
				entry.Home = lore.HomeCharacter
			}
			if strings.TrimSpace(entry.Self) == "" {
				entry.Self = display
			}
			if strings.TrimSpace(entry.Character) == "" {
				entry.Character = display
			}
			if strings.TrimSpace(entry.ID) == "" {
				entry.ID = fallbackID
			}
			entry.Order = len(out)
			out = append(out, entry)
		}
		if sheet.DescriptionEntry != nil {
			appendCharacterEntry(*sheet.DescriptionEntry, sheetKey+":description")
		}
		for i, extra := range sheet.ExtraLore {
			appendCharacterEntry(extra, fmt.Sprintf("%s:extra:%d", sheetKey, i))
		}
	}
	return out
}

// writtenAlone is the character a party call writes for when it writes for no
// one else, empty for every other call.
func writtenAlone(snap Snapshot, surface promptscope.Surface) string {
	if surface != promptscope.Party || len(snap.PartyPrompts.Speakers) != 1 {
		return ""
	}
	for _, member := range snap.Party.Members {
		if member.ID == snap.PartyPrompts.Speakers[0] {
			return strings.TrimSpace(member.CharacterID)
		}
	}
	return ""
}

// renderActiveParty is the party text lore triggers scan: every attached
// member, like renderPartyCast.
func renderActiveParty(snap Snapshot) string {
	var parts []string
	for _, member := range snap.Party.Members {
		if member.IsUser {
			continue
		}
		name := partyMemberName(snap, member)
		if name == "" {
			continue
		}
		var b strings.Builder
		b.WriteString("## ")
		b.WriteString(name)
		if member.CharacterID != "" && snap.Characters != nil {
			if sheet, ok := snap.Characters[member.CharacterID]; ok && strings.TrimSpace(sheet.Description) != "" {
				b.WriteString("\n")
				b.WriteString(macros.ExpandSelf(sheet.Description, name))
			}
		}
		parts = append(parts, strings.TrimRight(b.String(), "\n"))
	}
	if len(parts) == 0 {
		return ""
	}
	return "# Party\n\n" + strings.Join(parts, "\n\n")
}

// loreRows returns the rows lore triggers scan: the committed rows plus the
// message being sent, which is not a row until the provider call opens. A
// later regenerate scans the same turns.
func loreRows(rows []Row, main Main) []Row {
	if normalizeMainKind(main.Kind) != MainText || strings.TrimSpace(main.Text) == "" {
		return rows
	}
	out := make([]Row, 0, len(rows)+1)
	return append(append(out, rows...), Row{Role: "user", Text: main.Text})
}

// loreTurns maps rows to lore turns; a nil count skips token counting.
func loreTurns(rows []Row, count func(string) int) []lore.Turn {
	turns := make([]lore.Turn, len(rows))
	for i, row := range rows {
		turns[i] = lore.Turn{
			ID: row.ID, Text: row.Text, Role: row.Role, Member: row.Member, Origin: row.Origin,
		}
		if count != nil {
			turns[i].Tokens = countText(count, row.Text)
		}
	}
	return turns
}

func buildLoreContext(snap Snapshot, surface promptscope.Surface, rows []Row, count func(string) int) lore.Context {
	turns := loreTurns(rows, count)
	out := lore.Context{
		Chat:        turns,
		CurrentTurn: lore.UniverseTurnIndex(turns),
		ReplyCount:  lore.UniverseReplyCount(turns),
		LastPlaced:  snap.loreLastPlaced,
		ActiveParty: renderActiveParty(snap),
		Meaning:     snap.meaning,
	}
	self := cardSelf(snap)
	var inst strings.Builder
	if snap.Card != nil {
		for _, ins := range snap.Card.Instructions {
			if !instructionEnabled(ins, snap.Settings.InstructionToggles) {
				continue
			}
			if !ins.Scope.Includes(surface) {
				continue
			}
			inst.WriteString(macros.ExpandSelf(ins.Text, self))
			inst.WriteString("\n")
		}
	}
	for _, block := range characterInstructions(snap, surface, SectionStatic, false, count) {
		inst.WriteString(block.Text)
		inst.WriteString("\n")
	}
	if snap.Scenario != nil {
		if strings.TrimSpace(snap.Scenario.Instruction) != "" {
			inst.WriteString(macros.ExpandSelf(snap.Scenario.Instruction, self))
			inst.WriteString("\n")
		}
	}
	out.Instructions = strings.TrimSpace(inst.String())

	return out
}

func loreBudgetConfig(mcw int, settings LoreSettings) lore.BudgetConfig {
	l := ResolveLoreSettings(settings)
	return lore.BudgetConfig{
		MCW:              mcw,
		Tokens:           l.Tokens,
		Percent:          l.Percent,
		TransientPercent: l.TransientPercent,
		AppendTokens:     l.AppendTokens,
		AppendPercent:    l.AppendPercent,
		AllowOverage:     l.AllowOverage,
	}
}

// budgetConfigForCeiling is a lore.BudgetConfig with exactly available tokens of
// room. Without room the ceiling is 1, so all regular entries are trimmed while
// ignore_budget entries stay.
func budgetConfigForCeiling(mcw, available int) lore.BudgetConfig {
	return lore.BudgetConfig{MCW: mcw, Ceiling: max(1, available)}
}

type loreEvaluation struct {
	entries             []lore.Entry
	context             lore.Context
	settings            LoreSettings
	bakedCandidates     []lore.Entry
	transientCandidates []lore.Entry
	selection           lore.Selection
}

func evaluateLoreRebuild(snap Snapshot, surface promptscope.Surface, rows []Row, count func(string) int, rand func() float64, mcw int) loreEvaluation {
	entries := collectLoreEntries(snap, surface)
	ctx := buildLoreContext(snap, surface, rows, count)
	matches := lore.EvaluateSurface(entries, surface, ctx, rand)
	var baked, transient []lore.Entry
	for _, match := range matches {
		switch match.Placement {
		case lore.PlacementTransient:
			transient = append(transient, match.Entry.Filled(snap.state.fill))
		default:
			baked = append(baked, match.Entry)
		}
	}
	settings := ResolveLoreSettings(snap.Scroll.Lore)
	cfg := loreBudgetConfig(mcw, settings)
	countFn := func(s string) int { return countText(count, s) }
	sel := lore.Select(lore.SelectionInput{
		Budget: cfg, Baked: baked, Transient: transient, Count: countFn,
	})
	return loreEvaluation{
		entries: entries, context: ctx, settings: settings,
		bakedCandidates: baked, transientCandidates: transient, selection: sel,
	}
}

func reselectLore(eval loreEvaluation, count func(string) int, mcw, available int) lore.Selection {
	// ignore_budget entries are exempt from the lore pool, so the regular pool
	// ceiling is reduced by their rendered usage; available <= ignore trims all
	// regular entries while keeping ignore_budget entries.
	regularAvailable := available - eval.selection.IgnoreTokens
	cfg := budgetConfigForCeiling(mcw, regularAvailable)
	cfg.TransientPercent = eval.settings.TransientPercent
	cfg.AllowOverage = false
	return lore.Select(lore.SelectionInput{
		Budget: cfg, Baked: eval.bakedCandidates, Transient: eval.transientCandidates,
		Count: func(s string) int { return countText(count, s) },
	})
}

func selectTransientCandidates(candidates []lore.Entry, count func(string) int, mcw int, targetCap int, unbounded bool) lore.Selection {
	var cfg lore.BudgetConfig
	cfg.MCW = mcw
	if unbounded {
		cfg.AllowOverage = true
	} else {
		cfg = budgetConfigForCeiling(mcw, targetCap)
	}
	return lore.Select(lore.SelectionInput{
		Budget: cfg, Transient: candidates,
		Count: func(s string) int { return countText(count, s) },
	})
}

func bakedLoreBlock(text string, count func(string) int) *Block {
	if strings.TrimSpace(text) == "" {
		return nil
	}
	return &Block{
		Section: SectionStatic, Source: SourceLorebookBaked, Name: "references",
		Role: "system", Text: text, Tokens: countText(count, text),
	}
}

func transientLoreBlock(text string, count func(string) int) *Block {
	if strings.TrimSpace(text) == "" {
		return nil
	}
	return &Block{
		Section: SectionTransient, Source: SourceLorebookTransient, Name: "transient",
		Role: "system", Text: text, Tokens: countText(count, text),
	}
}

// ---------------------------------------------------------------------------
// Extension contributor

type extensionContribution struct {
	Blocks     []Block
	Priorities []int
}

// buildExtensionBlocks renders current extension records in the volatile tail.
// Definitions absent or disabled are not injected; definitions are rendered in
// snapshot order.
func buildExtensionBlocks(snap Snapshot, surface promptscope.Surface, count func(string) int) extensionContribution {
	if snap.Extensions == nil || len(snap.Extensions.Definitions) == 0 {
		return extensionContribution{}
	}
	byExt := make(map[string][]ExtensionRecord)
	for _, rec := range snap.Extensions.Records {
		byExt[rec.ExtUID] = append(byExt[rec.ExtUID], rec)
	}
	var out extensionContribution
	for _, def := range snap.Extensions.Definitions {
		if !def.Enabled {
			continue
		}
		if !def.Surfaces.Includes(surface) {
			continue
		}
		records := byExt[def.ExtUID]
		if len(records) == 0 {
			continue
		}
		text := renderExtensionState(def, records)
		if strings.TrimSpace(text) == "" {
			continue
		}
		out.Blocks = append(out.Blocks, Block{
			Section: SectionVolatile, Source: SourceExtensionState,
			Name: def.ExtUID, Role: "system",
			Text: text, Tokens: countText(count, text),
		})
		out.Priorities = append(out.Priorities, def.BudgetPriority)
	}
	return out
}

func renderExtensionState(def ExtensionDefinition, records []ExtensionRecord) string {
	byNS := make(map[string][]ExtensionRecord)
	for _, rec := range records {
		byNS[rec.Namespace] = append(byNS[rec.Namespace], rec)
	}
	nsOrder := make([]string, 0, len(byNS))
	seen := map[string]bool{}
	for _, ns := range def.Namespaces {
		if _, ok := byNS[ns.Namespace]; ok && !seen[ns.Namespace] {
			nsOrder = append(nsOrder, ns.Namespace)
			seen[ns.Namespace] = true
		}
	}
	var extras []string
	for ns := range byNS {
		if !seen[ns] {
			extras = append(extras, ns)
		}
	}
	sort.Strings(extras)
	nsOrder = append(nsOrder, extras...)

	labels := map[string]string{}
	for _, ns := range def.Namespaces {
		label := strings.TrimSpace(ns.Label)
		if label == "" && def.SectionLabels != nil {
			label = strings.TrimSpace(def.SectionLabels[ns.Namespace])
		}
		if label != "" {
			labels[ns.Namespace] = label
		}
	}
	name := strings.TrimSpace(def.Name)
	if name == "" {
		name = def.ExtUID
	}
	var b strings.Builder
	b.WriteString("# ")
	b.WriteString(name)
	for _, ns := range nsOrder {
		label := labels[ns]
		if label == "" {
			label = strings.TrimSpace(ns)
		}
		if label == "" {
			label = "records"
		}
		b.WriteString("\n\n## ")
		b.WriteString(label)
		list := append([]ExtensionRecord(nil), byNS[ns]...)
		sort.SliceStable(list, func(i, j int) bool {
			if list[i].Entry != list[j].Entry {
				return list[i].Entry < list[j].Entry
			}
			return list[i].UpdatedAt < list[j].UpdatedAt
		})
		for _, rec := range list {
			b.WriteString("\n")
			b.WriteString(rec.Entry)
			if value := strings.TrimSpace(rec.ValueJSON); value != "" {
				b.WriteString(": ")
				b.WriteString(value)
			}
		}
	}
	return strings.TrimSpace(b.String())
}

// trimExtensionForBudget drops lowest-priority definition blocks until the
// supplied hard-block sum fits MCW. Lower BudgetPriority is higher priority;
// ties drop later definitions first. Returns kept blocks and dropped names.
func trimExtensionForBudget(ext extensionContribution, hardWithoutExt, ct, recent, lore, mcw int) (extensionContribution, []string) {
	if len(ext.Blocks) == 0 {
		return ext, nil
	}
	totalWith := func(blocks []Block) int {
		return hardWithoutExt + tokensOfBlocks(blocks) + ct + recent + lore
	}
	if totalWith(ext.Blocks) <= mcw {
		return ext, nil
	}
	dropOrder := make([]int, len(ext.Blocks))
	for i := range dropOrder {
		dropOrder[i] = i
	}
	sort.SliceStable(dropOrder, func(i, j int) bool {
		a, b := dropOrder[i], dropOrder[j]
		pa, pb := 0, 0
		if a < len(ext.Priorities) {
			pa = ext.Priorities[a]
		}
		if b < len(ext.Priorities) {
			pb = ext.Priorities[b]
		}
		if pa != pb {
			return pa > pb // lower number = higher priority; drop higher numbers first
		}
		return a > b // later definition dropped first on ties
	})
	drop := make([]bool, len(ext.Blocks))
	var dropped []string
	for _, idx := range dropOrder {
		if totalWith(keptExtensionBlocks(ext, drop)) <= mcw {
			break
		}
		drop[idx] = true
		dropped = append(dropped, ext.Blocks[idx].Name)
	}
	kept := keptExtension(ext, drop)
	return kept, dropped
}

func keptExtensionBlocks(ext extensionContribution, drop []bool) []Block {
	out := make([]Block, 0, len(ext.Blocks))
	for i, b := range ext.Blocks {
		if i < len(drop) && drop[i] {
			continue
		}
		out = append(out, b)
	}
	return out
}

func keptExtension(ext extensionContribution, drop []bool) extensionContribution {
	out := extensionContribution{}
	for i, b := range ext.Blocks {
		if i < len(drop) && drop[i] {
			continue
		}
		out.Blocks = append(out.Blocks, b)
		if i < len(ext.Priorities) {
			out.Priorities = append(out.Priorities, ext.Priorities[i])
		}
	}
	return out
}

// ---------------------------------------------------------------------------
// Profile prompt blocks from Snapshot pieces (used by engine profile builds)

// partyPromptBlocks builds the party pieces; entry tells which member
// descriptions the prompt already has as lore (nil: none).
func partyPromptBlocks(snap Snapshot, entry *entryState, count func(string) int) (pre *Block, example *Block, profile []Block, memberInfo *Block, post string) {
	pp := snap.PartyPrompts
	if strings.TrimSpace(pp.Pre) != "" {
		b := profilePartyBlock("party-pre", "system", pp.Pre)
		b.Tokens = countText(count, b.Text)
		pre = &b
	}
	if strings.TrimSpace(pp.Example) != "" {
		b := profilePartyBlock("example", "system", pp.Example)
		b.Tokens = countText(count, b.Text)
		example = &b
	}
	for _, blk := range pp.Profile {
		blk = normalizeProfilePiece(blk, count)
		if strings.TrimSpace(blk.Text) == "" {
			continue
		}
		profile = append(profile, blk)
	}
	if info := pp.memberInfoText(entry); info != "" {
		b := Block{
			Section: SectionVolatile, Source: SourceCharacterInfo,
			Name: "party", Role: "system", Text: info,
		}
		b.Tokens = countText(count, b.Text)
		memberInfo = &b
	}
	post = pp.Post
	return
}

func normalizeProfilePiece(blk Block, count func(string) int) Block {
	if blk.Section == "" {
		blk.Section = SectionVolatile
	}
	if blk.Source == "" {
		blk.Source = SourcePartyPrompt
	}
	if blk.Role == "" {
		blk.Role = "system"
	}
	if blk.Tokens <= 0 && strings.TrimSpace(blk.Text) != "" {
		blk.Tokens = countText(count, blk.Text)
	}
	return blk
}

func universeProfileBlocks(snap Snapshot, surface promptscope.Surface, count func(string) int) (reactions, header, footer, pacing, post, postName, final, finalName string) {
	up := snap.UniversePrompts
	return up.Reactions, up.ReactionHeader, up.ReactionFooter, up.Pacing, up.Post, up.PostName, up.Final, up.FinalName
}

// profileIncludesStaticPrefix reports whether the profile places the static
// prefix (card instructions/example/promptbook/scenario/chat define/cast).
func profileIncludesStaticPrefix(profile ProfileKind) bool {
	switch profile.Normalized() {
	case ProfileScene, ProfilePartyPiggyback, ProfileUniverseParty, ProfileDraft:
		return true
	default:
		return false
	}
}

// profileMainInHistory reports whether the main message closes the history
// (party and reaction calls answer a committed reply) instead of the request.
func profileMainInHistory(profile ProfileKind) bool {
	switch profile.Normalized() {
	case ProfilePartyPiggyback, ProfilePartyShort, ProfileUniverseParty, ProfileUniverseShort:
		return true
	default:
		return false
	}
}

// profileIncludesLore reports whether the profile places baked and transient
// lore blocks (the image-textgen shape omits lore).
func profileIncludesLore(profile ProfileKind) bool {
	return profile.Normalized() != ProfileImageTextgen
}

// profileTailBlocks returns the profile's non-history, non-lore, non-main
// hard blocks (post instructions, action writer, profile prompt pieces,
// party/universe/image tail pieces, final instruction) built with the same
// helpers as buildPayload so token accounting matches the final payload.
func profileTailBlocks(snap Snapshot, entry *entryState, profile ProfileKind, surface promptscope.Surface, count func(string) int) []Block {
	_, ppExample, ppProfile, ppMember, ppPost := partyPromptBlocks(snap, entry, count)
	reactions, rHeader, rFooter, pacing, upPost, upPostName, final, finalName :=
		universeProfileBlocks(snap, surface, count)
	cardPost, scenarioPost, pbPost := buildPostBlocks(snap, surface, count)
	postInstructions := append(append([]Block(nil), cardPost...), scenarioPost...)
	action := buildActionWriter(snap, surface, count)

	var plan ProfilePlan
	switch profile.Normalized() {
	case ProfileScene:
		plan = ProfilePlan{
			Kind: ProfileScene, Surface: surface,
			PostInstructions: postInstructions, PromptbookPost: pbPost,
			ActionWriter: action, Narrator: snap.PartyPrompts.Narrator, COT: snap.COTInstruction, Final: snap.FinalInstruction,
		}
	case ProfilePartyPiggyback:
		plan = ProfilePlan{
			Kind: ProfilePartyPiggyback, Surface: promptscope.Party,
			Profile: ppProfile, ActionWriter: action, Pre: snap.PartyPrompts.Pre,
			Example: ppExample, MemberInfo: ppMember,
			PostInstructions: postInstructions, PromptbookPost: pbPost, COT: snap.PartyPrompts.COT, Post: ppPost,
		}
	case ProfilePartyShort:
		plan = ProfilePlan{
			Kind: ProfilePartyShort, Surface: promptscope.Party,
			Pre: snap.PartyPrompts.Pre, Example: ppExample, Profile: ppProfile,
			MemberInfo: ppMember, ActionWriter: action,
			PostInstructions: postInstructions, PromptbookPost: pbPost, COT: snap.PartyPrompts.COT, Post: ppPost,
		}
	case ProfileUniverseParty:
		plan = ProfilePlan{
			Kind: ProfileUniverseParty, Surface: promptscope.Universe,
			MemberInfo: ppMember, ActionWriter: action,
			Reactions: reactions, ReactionHeader: rHeader, ReactionFooter: rFooter,
			Pacing: pacing, Post: upPost, PostName: upPostName,
			PostInstructions: postInstructions, PromptbookPost: pbPost,
			COT: snap.UniversePrompts.COT, Final: final, FinalName: finalName,
		}
	case ProfileUniverseShort:
		plan = ProfilePlan{
			Kind: ProfileUniverseShort, Surface: promptscope.Universe,
			MemberInfo: ppMember, ActionWriter: action,
			Reactions: reactions, ReactionHeader: rHeader, ReactionFooter: rFooter,
			Pacing: pacing, Post: upPost, PostName: upPostName,
			PostInstructions: postInstructions, PromptbookPost: pbPost,
			COT: snap.UniversePrompts.COT, Final: final, FinalName: finalName,
		}
	case ProfileImageTextgen:
		plan = ProfilePlan{
			Kind: ProfileImageTextgen, Surface: promptscope.User,
			Pre:        expandImageModel(snap.ImagePrompts.Pre, snap.ImageModel),
			Style:      expandImageModel(snap.ImagePrompts.Style, snap.ImageModel),
			Scenario:   expandImageModel(snap.ImagePrompts.Scenario, snap.ImageModel),
			Characters: snap.ImagePrompts.Characters,
			Focus:      expandImageModel(snap.ImagePrompts.Focus, snap.ImageModel),
			ImagePost:  expandImageModel(snap.ImagePrompts.Post, snap.ImageModel),
		}
	case ProfileDraft:
		plan = ProfilePlan{Kind: ProfileDraft, Surface: surface}
	default:
		plan = ProfilePlan{Kind: profile, Surface: surface, PostInstructions: postInstructions, PromptbookPost: pbPost, ActionWriter: action}
	}
	plan.Instructions = tailInstructions(snap, profile, surface, count)
	blocks := plan.Blocks()
	for i := range blocks {
		if blocks[i].Tokens <= 0 && strings.TrimSpace(blocks[i].Text) != "" {
			blocks[i].Tokens = countText(count, blocks[i].Text)
		}
	}
	return blocks
}
