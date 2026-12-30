package space

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"reflect"
	"slices"
	"sort"
	"strconv"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/cardparts"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/extensions"
	"chronicles-decree/server/internal/identity"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/macros"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/music"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/promptbook"
	"chronicles-decree/server/internal/promptscope"
	"chronicles-decree/server/internal/regex"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/universe"
	vals "chronicles-decree/server/internal/values"
)

// promptProfileResolver reads profile-owned prompt inputs for chat.PromptSource
// inside the caller's chat read transaction. It performs only profile reads
// (profile config, universe cards, character sheets, promptbook entries) and
// writes nothing; chat remains the single writer of chat-tier state.
type promptProfileResolver struct {
	profile     *config.ProfileConfig
	defaults    *defaults.Manager
	universes   *universe.Manager
	characters  *character.Manager
	lorebooks   *lorebook.Manager
	promptbooks *promptbook.Manager
	media       *media.Manager
}

func newPromptProfileResolver(
	profile *config.ProfileConfig,
	defs *defaults.Manager,
	universes *universe.Manager,
	characters *character.Manager,
	lorebooks *lorebook.Manager,
	promptbooks *promptbook.Manager,
	mediaMgr *media.Manager,
) *promptProfileResolver {
	return &promptProfileResolver{
		profile: profile, defaults: defs, universes: universes,
		characters: characters, lorebooks: lorebooks, promptbooks: promptbooks, media: mediaMgr,
	}
}

// effectiveRules is the card and profile rule sets a chat actually runs, with
// the chat's disabled ids removed. A character's rules join the card's; its
// general ones run last, behind the profile's, in party order.
func effectiveRules(effective, settings map[string]any, cardRegex regex.RuleSet, roster scroll.PartyRoster, sheets map[string]scroll.CharacterSheet) (card, profile regex.RuleSet, err error) {
	profileRegex, err := decodeProfileRegex(effective)
	if err != nil {
		return regex.RuleSet{}, regex.RuleSet{}, err
	}
	for i := range profileRegex.Response {
		profileRegex.Response[i].Own = true
	}
	for _, id := range roster.CharacterIDs() {
		if sheet, ok := sheets[id]; ok && sheet.Regex.Len() > 0 {
			own, general := sheet.Regex.OwnedBy(id, sheet.Name)
			cardRegex = regex.Merge(cardRegex, own)
			profileRegex = regex.Merge(profileRegex, general)
		}
	}
	disabled := vals.NormalizeRefs(stringSliceValue(settings[chat.SettingRegexDisabled]))
	return cardRegex.WithoutDisabled(disabled), profileRegex.WithoutDisabled(disabled), nil
}

// resolveRules is the rule part of resolve.
func (r *promptProfileResolver) resolveRules(
	ctx context.Context,
	settings map[string]any,
	roster scroll.PartyRoster,
) (chat.PromptProfileData, error) {
	effective, err := effectiveProfileValues(ctx, r.profile, r.defaults)
	if err != nil {
		return chat.PromptProfileData{}, err
	}
	out := chat.PromptProfileData{}
	cardRegex := emptyRuleSet()
	if universeID := strings.TrimSpace(stringValue(settings[chat.SettingUniverseID])); universeID != "" {
		card, err := r.universes.Get(ctx, universeID)
		if err != nil && !apperr.Is(err, apperr.CodeNotFound) {
			return chat.PromptProfileData{}, err
		}
		if err == nil {
			if cardRegex, err = decodeCardRegex(card.Data.Regex); err != nil {
				return chat.PromptProfileData{}, err
			}
			if out.Card, err = mapCard(card, cardRegex, chatStyle(settings)); err != nil {
				return chat.PromptProfileData{}, err
			}
		}
	}
	if out.Characters, err = r.characterSheets(ctx, roster, chatStyle(settings), newChatOverrides(nil, nil)); err != nil {
		return chat.PromptProfileData{}, err
	}
	out.CardRules, out.ProfileRules, err = effectiveRules(effective, settings, cardRegex, roster, out.Characters)
	if err != nil {
		return chat.PromptProfileData{}, err
	}
	return out, nil
}

// promptSourceDeps builds the chat.PromptSource cross-domain dependencies for
// one open space. PartyRoster and ExtensionSnapshot run inside the chat read
// transaction; ExtensionSnapshot always returns a snapshot when the extension
// manager is wired (space always wires it).
func promptSourceDeps(
	resolver *promptProfileResolver,
	partyMgr *party.Manager,
	extMgr *extensions.Manager,
	cards chatCards,
	musicMgr *music.Manager,
) chat.PromptSourceDeps {
	deps := chat.PromptSourceDeps{ResolveProfile: resolver.resolve, ResolveRules: resolver.resolveRules}
	if partyMgr != nil {
		deps.PartyRoster = partyMgr.PromptRoster
		deps.TurnOrder = partyMgr.TurnOrder
	}
	if musicMgr != nil {
		deps.Music = musicMgr.Moods
	}
	if extMgr != nil {
		deps.Galleries = extMgr.Galleries
	}
	deps.ExtensionSnapshot = func(ctx context.Context, tx storage.Tx, _ map[string]any) (*scroll.ExtensionSnapshot, error) {
		if extMgr == nil {
			return nil, nil
		}
		defs, err := cards.definitionsTx(ctx, tx)
		if err != nil {
			return nil, err
		}
		return extMgr.ReadSnapshot(ctx, tx, defs)
	}
	return deps
}

// resolve maps the chat settings snapshot, roster, effective profile config,
// active card/scenario, roster character sheets, resolved promptbook entries,
// and effective regex rule revision into chat.PromptProfileData.
func (r *promptProfileResolver) resolve(
	ctx context.Context,
	settings map[string]any,
	roster scroll.PartyRoster,
) (chat.PromptProfileData, error) {
	if r == nil || r.profile == nil || r.defaults == nil ||
		r.universes == nil || r.characters == nil || r.lorebooks == nil || r.promptbooks == nil {
		return chat.PromptProfileData{}, apperr.Internal(errors.New("space: prompt profile resolver is not fully wired"))
	}
	effective, err := effectiveProfileValues(ctx, r.profile, r.defaults)
	if err != nil {
		return chat.PromptProfileData{}, err
	}

	out := chat.PromptProfileData{}
	out.Scroll = scrollSettingsFromEffective(effective, settings)
	// Profile promptbook refs are materialized into the chat creation snapshot
	// (promptbook.refs); resolution uses only chat snapshot refs so later
	// profile edits never rewrite existing chats.

	cardRegex := emptyRuleSet()
	var card *universe.Card
	cardName := ""
	universeID := strings.TrimSpace(stringValue(settings[chat.SettingUniverseID]))
	scenarioName := strings.TrimSpace(stringValue(settings[chat.SettingScenario]))
	if universeID != "" {
		fetched, gerr := r.universes.Get(ctx, universeID)
		if gerr != nil {
			if !apperr.Is(gerr, apperr.CodeNotFound) {
				return chat.PromptProfileData{}, gerr
			}
		} else {
			card = &fetched
			cardName = strings.TrimSpace(card.DisplayName)
			if cardName == "" {
				cardName = strings.TrimSpace(card.Name)
			}
			cardRegex, err = decodeCardRegex(card.Data.Regex)
			if err != nil {
				return chat.PromptProfileData{}, err
			}
			mappedCard, merr := mapCard(fetched, cardRegex, chatStyle(settings))
			if merr != nil {
				return chat.PromptProfileData{}, merr
			}
			out.Card = mappedCard
			if scenarioName != "" {
				out.Scenario, merr = mapScenario(card.Data.Scenarios, scenarioName)
				if merr != nil {
					return chat.PromptProfileData{}, merr
				}
			}
		}
	}

	changes := chat.LoreChanges(settings)
	own := newChatOverrides(chat.LoreEntryToggles(settings), changes)
	out.Characters, err = r.characterSheets(ctx, roster, chatStyle(settings), own)
	if err != nil {
		return chat.PromptProfileData{}, err
	}

	if err := r.expressions(ctx, effective, settings, card, cardName, roster, &out); err != nil {
		return chat.PromptProfileData{}, err
	}

	chatLoreRefs := vals.NormalizeRefs(stringSliceValue(settings[chat.SettingLorebookRefs]))
	loreCard := card
	if chat.LorebookOff(settings, chat.LorebookToggleUniverse) {
		loreCard = nil
		maps.DeleteFunc(changes, func(_ string, change chat.LoreEntryChange) bool { return change.Book == chat.LorebookToggleUniverse })
	}
	out.ProfileLore, err = r.profileLore(ctx, loreCard, cardName, chatLoreRefs, own)
	if err != nil {
		return chat.PromptProfileData{}, err
	}

	chatRefs := vals.NormalizeRefs(stringSliceValue(settings[chat.SettingPromptbookRefs]))
	resolved, err := r.promptbooks.Resolve(ctx, chatRefs)
	if err != nil {
		return chat.PromptProfileData{}, err
	}
	entries := make([]scroll.PromptbookEntry, 0, len(resolved))
	for _, entry := range resolved {
		scope, meant, serr := promptscope.ForStyle(entry.Scope, chatStyle(settings))
		if serr != nil {
			return chat.PromptProfileData{}, serr
		}
		if !meant {
			continue
		}
		entries = append(entries, scroll.PromptbookEntry{
			ID: entry.ID, Name: entry.Name, Placement: entry.Placement,
			Text: entry.Text, Scope: scope,
		})
	}
	out.Promptbook = entries

	out.CardRules, out.ProfileRules, err = effectiveRules(effective, settings, cardRegex, roster, out.Characters)
	if err != nil {
		return chat.PromptProfileData{}, err
	}
	out.RequestRuleRevision, err = requestRuleRevisionRules(out.CardRules, out.ProfileRules)
	if err != nil {
		return chat.PromptProfileData{}, err
	}
	applyPromptProfilePieces(effective, settings, &out)
	out.PartyPrompts.Narrator = narratorInstruction(effective, settings, roster, out.Characters)
	return out, nil
}

// narratorInstruction tells the narrator whose lines are not theirs: the members
// who reply by themselves. A muted member, one without a trigger, one whose character is gone, and
// everyone while the party is off stay with the narrator. A free-form party has
// no narrator.
func narratorInstruction(
	effective, settings map[string]any, roster scroll.PartyRoster, characters map[string]scroll.CharacterSheet,
) string {
	if chat.IsPartyChat(settings) || !party.PartyEnabled(settings) {
		return ""
	}
	var names []string
	for _, member := range roster.Members {
		id := strings.TrimSpace(member.CharacterID)
		_, known := characters[id]
		if name := strings.TrimSpace(roster.Names[member.ID]); name != "" && member.Enabled && !member.AskedOnly && !member.IsUser && (id == "" || known) {
			names = append(names, name)
		}
	}
	if len(names) == 0 {
		return ""
	}
	return macros.ExpandParty(promptStringPath(effective, "prompting.party.narrator"), strings.Join(names, ", "))
}

// applyPromptProfilePieces maps the effective prompting.* profile config keys
// into the scroll snapshot prompt pieces. Stored config is schema-validated;
// the typed lookups still fail safe to empty/default values on missing or
// unexpected shapes.
func applyPromptProfilePieces(effective, own map[string]any, out *chat.PromptProfileData) {
	if raw, _ := config.GetPath(effective, "prompting.scene.action_writer_enabled"); raw == true {
		out.ActionWriter = promptStringPath(effective, "prompting.scene.action_writer")
	}
	out.ImageModel = promptStringPath(effective, "prompting.scene.image_model")
	out.COTInstruction = promptStringPath(effective, "prompting.scene.cot_instruction")
	out.FinalInstruction = promptStringPath(effective, "prompting.scene.final_instruction")
	out.FinalRole = promptStringPath(effective, "prompting.scene.final_role")
	out.ContinueInstruction = promptStringPath(effective, "prompting.scene.continue_instruction")
	out.DraftInstruction = promptStringPath(effective, "prompting.scene.draft_instruction")

	single := promptStringPath(effective, "prompting.party.single")
	out.PartyPrompts = scroll.PartyPrompts{
		Pre:               single,
		Example:           promptStringPath(effective, "prompting.party.example"),
		MemberInfo:        promptStringPath(effective, "prompting.party.member_info"),
		COT:               promptStringPath(effective, "prompting.party.cot"),
		Post:              promptStringPath(effective, "prompting.party.post"),
		Single:            single,
		SingleSticky:      promptStringPath(effective, "prompting.party.single_sticky"),
		SingleAsked:       promptStringPath(effective, "prompting.party.single_asked"),
		SingleChat:        promptStringPath(effective, "prompting.party.single_chat"),
		ChatAnswer:        promptStringPath(effective, "prompting.party.chat_answer"),
		ChatPass:          promptStringPath(effective, "prompting.party.chat_pass"),
		ChatLeave:         promptStringPath(effective, "prompting.party.chat_leave"),
		Group:             promptStringPath(effective, "prompting.party.group"),
		GroupSticky:       promptStringPath(effective, "prompting.party.group_sticky"),
		PostPiggyback:     promptStringPath(effective, "prompting.party.post_piggyback"),
		InstructionAppend: promptStringPath(effective, "prompting.party.instruction_append"),
	}

	out.UniversePrompts = scroll.UniversePrompts{
		Reactions:      promptStringPath(effective, "prompting.universe.reactions"),
		ReactionHeader: promptStringPath(effective, "prompting.universe.party_header"),
		ReactionFooter: promptStringPath(effective, "prompting.universe.party_footer"),
		Pacing:         advanceInstruction(effective, own, party.SettingWorldAdvance),
		Post:           promptStringPath(effective, "prompting.universe.party_post"),
		PostName:       promptStringPath(effective, "prompting.universe.party_post_name"),
		ChatTurn:       promptStringPath(effective, "prompting.universe.chat_turn"),
		COT:            promptStringPath(effective, "prompting.universe.party_cot"),
		Final:          promptStringPath(effective, "prompting.universe.party_final"),
		FinalName:      promptStringPath(effective, "prompting.universe.party_final_name"),
	}

	focus := promptStringPath(effective, "prompting.image.focus")
	focusInstructions := promptStringMapPath(effective, "prompting.image.focus_instructions")
	scenarioInstruction := ""
	if out.Scenario != nil {
		scenarioInstruction = out.Scenario.Instruction
	}
	out.ImagePrompts = scroll.ImagePrompts{
		Pre:      promptStringPath(effective, "prompting.image.textgen_pre"),
		Style:    promptStringPath(effective, "prompting.image.style"),
		Scenario: scenarioInstruction,
		Focus:    focusInstructions[focus],
		Post:     promptStringPath(effective, "prompting.image.textgen_post"),
	}
}

func promptStringPath(values map[string]any, path string) string {
	raw, ok := config.GetPath(values, path)
	if !ok {
		return ""
	}
	s, _ := raw.(string)
	return s
}

func promptStringMapPath(values map[string]any, path string) map[string]string {
	raw, ok := config.GetPath(values, path)
	if !ok {
		return nil
	}
	switch m := raw.(type) {
	case map[string]any:
		out := make(map[string]string, len(m))
		for k, v := range m {
			if s, ok := v.(string); ok {
				out[k] = s
			}
		}
		return out
	case map[string]string:
		return m
	default:
		return nil
	}
}

// chatOverrides are what a chat has of its own for entries that live in the
// library. toggles are the entries it switched and changes those it has values
// of its own for or removed, both by ref.
type chatOverrides struct {
	toggles map[string]bool
	changes map[string]chat.LoreEntryChange
	found   map[string]bool
}

func newChatOverrides(toggles map[string]bool, changes map[string]chat.LoreEntryChange) *chatOverrides {
	return &chatOverrides{toggles: toggles, changes: changes, found: map[string]bool{}}
}

// apply gives an entry the chat's own values and switch; false when the chat
// removed it.
func (o *chatOverrides) apply(entry lore.Entry, ref string, raw json.RawMessage) (lore.Entry, bool) {
	o.found[ref] = true
	change, changed := o.changes[ref]
	if change.Removed {
		return lore.Entry{}, false
	}
	if changed {
		if own, err := change.Entry(entry.Name, raw); err == nil {
			entry = own
		}
	}
	if on, switched := o.toggles[ref]; switched {
		entry.Enabled = on
	}
	entry.Ref = ref
	return entry, true
}

// lost returns the changed entries of a lorebook that no longer has them.
func (o *chatOverrides) lost(book string) []lore.Entry {
	var out []lore.Entry
	for _, ref := range slices.Sorted(maps.Keys(o.changes)) {
		if o.changes[ref].Book != book || o.found[ref] {
			continue
		}
		if entry, kept := o.apply(lore.Entry{}, ref, nil); kept {
			out = append(out, entry)
		}
	}
	return out
}

// profileLore resolves profile-owned lore in G2 -> G4 order: active universe
// card lore (home universe, self = card display name, sequential ids matching
// card lore views) followed by the user lorebooks attached to the chat
// (creation snapshot lorebook.refs, in attachment order, literal {{self}}).
// An attached entry that repeats a card entry (same key and content) is left
// out: the card's lorebook has no book id, so a copy of it has refs of its own.
// A card entry that the chat switched off or removed leaves the place to its
// copy. An entry the chat changed and its lorebook lost stays in the chat while
// that lorebook is part of it. Malformed stored entries are skipped, never
// break prompts.
func (r *promptProfileResolver) profileLore(ctx context.Context, card *universe.Card, cardName string, attachedBooks []string, own *chatOverrides) ([]lore.Entry, error) {
	out := []lore.Entry{}
	// keep adds the changed entries of a lorebook that no longer has them.
	keep := func(book, home, self string, id int64) {
		for _, entry := range own.lost(book) {
			id++
			entry.Home, entry.ID, entry.Self = home, strconv.FormatInt(id, 10), self
			out = append(out, entry)
		}
	}
	fromCard := map[string]lore.Entry{}
	cardRows := int64(0)
	if card != nil && len(card.Data.Lorebook) > 0 {
		cardRows = int64(len(card.Data.Lorebook))
		rows := append([]universe.LoreEntry(nil), card.Data.Lorebook...)
		sort.SliceStable(rows, func(i, j int) bool {
			if rows[i].Position != rows[j].Position {
				return rows[i].Position < rows[j].Position
			}
			return rows[i].Key < rows[j].Key
		})
		for i, row := range rows {
			key := strings.TrimSpace(row.Key)
			if key == "" {
				continue
			}
			var spec lore.Spec
			if err := json.Unmarshal(row.Spec, &spec); err != nil {
				continue
			}
			entry, err := lore.Normalize(key, spec)
			if err != nil {
				continue
			}
			ref := "card:" + row.Ident()
			original := entry
			entry, kept := own.apply(entry, ref, row.Spec)
			if !kept {
				continue
			}
			if on, switched := own.toggles[ref]; on || !switched {
				fromCard[key] = original
			}
			entry.Home = lore.HomeUniverse
			entry.ID = strconv.FormatInt(int64(i+1), 10)
			entry.Self = cardName
			out = append(out, entry)
		}
	}
	keep(chat.LorebookToggleUniverse, lore.HomeUniverse, cardName, cardRows)
	views, err := r.lorebooks.BookLoreEntriesByIds(ctx, attachedBooks)
	if err != nil {
		return nil, err
	}
	for _, view := range views {
		key := strings.TrimSpace(view.Key)
		if key == "" {
			continue
		}
		var spec lore.Spec
		if err := json.Unmarshal(view.Spec, &spec); err != nil {
			continue
		}
		entry, err := lore.Normalize(key, spec)
		if err != nil {
			continue
		}
		_, changed := own.changes[view.Ref]
		if same, ok := fromCard[key]; ok && !changed && reflect.DeepEqual(same, entry) {
			continue
		}
		entry, kept := own.apply(entry, view.Ref, view.Spec)
		if !kept {
			continue
		}
		entry.Home = lore.HomeUser
		entry.ID = strconv.FormatInt(view.ID, 10)
		entry.Self = ""
		out = append(out, entry)
	}
	next := int64(len(views))
	for _, book := range attachedBooks {
		before := len(out)
		keep(book, lore.HomeUser, "", next)
		next += int64(len(out) - before)
	}
	return out, nil
}

func (r *promptProfileResolver) characterSheets(ctx context.Context, roster scroll.PartyRoster, style promptscope.Style, own *chatOverrides) (map[string]scroll.CharacterSheet, error) {
	out := map[string]scroll.CharacterSheet{}
	seen := map[string]bool{}
	for _, member := range roster.Members {
		id := strings.TrimSpace(member.CharacterID)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		sheet, err := r.characters.Get(ctx, id)
		if err != nil {
			if apperr.Is(err, apperr.CodeNotFound) {
				continue
			}
			return nil, err
		}
		mapped, merr := mapCharacterSheet(sheet, id, style, own)
		if merr != nil {
			return nil, merr
		}
		out[id] = mapped
	}
	return out, nil
}

func mapCharacterSheet(sheet character.Sheet, fallbackID string, style promptscope.Style, own *chatOverrides) (scroll.CharacterSheet, error) {
	id := strings.TrimSpace(sheet.ID)
	if id == "" {
		id = fallbackID
	}
	name := strings.TrimSpace(sheet.DisplayName)
	if name == "" {
		name = strings.TrimSpace(sheet.Name)
	}
	if name == "" {
		name = id
	}
	descriptionText := strings.TrimSpace(sheet.Data.Description.Description)
	out := scroll.CharacterSheet{
		ID:          id,
		Name:        name,
		Description: descriptionText,
		Appearance:  sheet.Data.Appearance,
		Personality: sheet.Data.Personality,
		Example:     sheet.Data.Example,
	}
	description := sheet.Data.Description.Spec
	description.Description = out.LoreText()
	if entry, ok := normalizeCharacterBlock(lore.VariantCharacterDescription, name, "description", description); ok {
		entry.Home = lore.HomeCharacter
		entry.ID = id + ":description"
		entry.Name = ""
		entry.Self = name
		entry.Character = name
		out.DescriptionEntry = &entry
	}
	var err error
	if out.Instructions, err = mapSheetInstructions(sheet.Data.Instructions, id, name, style); err != nil {
		return out, err
	}
	if out.PostInstructions, err = mapSheetInstructions(sheet.Data.PostInstructions, id, name, style); err != nil {
		return out, err
	}
	if out.Regex, err = decodeCardRegex(sheet.Data.Regex); err != nil {
		return out, err
	}
	add := func(entry lore.Entry) {
		entry.Home, entry.ID = lore.HomeCharacter, id+":entry:"+entry.Name
		entry.Self, entry.Character = name, name
		out.ExtraLore = append(out.ExtraLore, entry)
	}
	for _, row := range sheet.Data.Entries {
		var spec lore.Spec
		if err := json.Unmarshal(row.Spec, &spec); err != nil {
			// Malformed stored entries are skipped, never break prompts.
			continue
		}
		entry, err := lore.Normalize(strings.TrimSpace(row.Key), spec)
		if err != nil {
			continue
		}
		if entry, kept := own.apply(entry, chat.CharacterLoreRef(id, row.Ident()), row.Spec); kept {
			add(entry)
		}
	}
	for _, entry := range own.lost(id) {
		add(entry)
	}
	return out, nil
}

// normalizeCharacterBlock normalizes one stored character sheet block through
// the shared lore variant defaults; blank descriptions and malformed stored
// blocks are skipped without breaking prompt assembly.
func normalizeCharacterBlock(variant lore.Variant, sheetName, role string, spec lore.Spec) (lore.Entry, bool) {
	if strings.TrimSpace(spec.Description) == "" {
		return lore.Entry{}, false
	}
	_, entry, err := lore.NormalizeVariant(variant, sheetName+" "+role, spec)
	if err != nil {
		return lore.Entry{}, false
	}
	return entry, true
}

func mapCard(card universe.Card, cardRegex regex.RuleSet, style promptscope.Style) (*scroll.Card, error) {
	name := strings.TrimSpace(card.DisplayName)
	if name == "" {
		name = strings.TrimSpace(card.Name)
	}
	instructions, err := mapInstructionSets(card.Data.Instructions, style)
	if err != nil {
		return nil, err
	}
	postInstructions, err := mapInstructionSets(card.Data.PostInstructions, style)
	if err != nil {
		return nil, err
	}
	return &scroll.Card{
		Cast:             mapCast(card.Data.Characters),
		ID:               card.ID,
		Name:             name,
		Instructions:     instructions,
		PostInstructions: postInstructions,
		Example:          card.Data.Example,
		WorldTurn:        card.Data.WorldTurn,
		Regex:            cardRegex,
	}, nil
}

// mapCast maps the characters that come with a universe for picture prompts.
func mapCast(rows []universe.Character) []scroll.CharacterSheet {
	out := make([]scroll.CharacterSheet, 0, len(rows))
	for _, row := range rows {
		out = append(out, scroll.CharacterSheet{ID: row.Key, Name: identity.DisplayName(row.Name), Appearance: row.Data.Appearance})
	}
	return out
}

// mapInstructionSets leaves out the sets that are for the other chat style, so
// everything behind it only asks who a set is for.
func mapInstructionSets(sets []universe.InstructionSet, style promptscope.Style) ([]scroll.Instruction, error) {
	out := make([]scroll.Instruction, 0, len(sets))
	for _, set := range sets {
		scope, meant, err := promptscope.ForStyle(set.Scope, style)
		if err != nil {
			return nil, err
		}
		if !meant {
			continue
		}
		// Card instruction sets carry one identity (name); mirror it into ID so
		// scroll's toggle lookup (ID then Name) matches either spelling.
		name := strings.TrimSpace(set.Name)
		out = append(out, scroll.Instruction{
			ID:            name,
			Name:          name,
			Text:          set.Instructions,
			Scope:         scope,
			DefaultToggle: set.DefaultToggle,
			Required:      set.Required,
		})
	}
	return out, nil
}

// mapSheetInstructions is mapInstructionSets with names that no other card of
// the chat has, for the chat's switches.
func mapSheetInstructions(sets []cardparts.InstructionSet, id, name string, style promptscope.Style) ([]scroll.Instruction, error) {
	out, err := mapInstructionSets(sets, style)
	for i := range out {
		out[i].ID = regex.OwnedID(id, out[i].ID)
		out[i].Name = name + ": " + out[i].Name
	}
	return out, err
}

func mapScenario(scenarios []universe.Scenario, name string) (*scroll.Scenario, error) {
	// Scenarios apply to every surface of the selected chat; no scope filter.
	for _, sc := range scenarios {
		if strings.TrimSpace(sc.Name) != name {
			continue
		}
		return &scroll.Scenario{
			Name:            sc.Name,
			Instruction:     sc.Instruction,
			PostInstruction: sc.PostInstruction,
			ImageStyle:      sc.ImageStyle,
			Greetings:       append([]string{}, sc.Greetings...),
		}, nil
	}
	return nil, nil
}

// chatStyle names the style of a chat in the words of an instruction's scope.
func chatStyle(settings map[string]any) promptscope.Style {
	if chat.IsPartyChat(settings) {
		return promptscope.FreeForm
	}
	return promptscope.Narrative
}

// Lore room, recall and the example messages belong to the chat; the profile only starts new chats.
const (
	scrollSettingLorePercent  = "scroll.lore.percent"
	scrollSettingLoreTokens   = "scroll.lore.tokens"
	scrollSettingRecallTokens = "scroll.recall.max_tokens"
	scrollSettingExampleMode  = "scroll.examples.mode"
	scrollSettingExampleTurns = "scroll.examples.turns"
)

func scrollSettingKeys() []chat.SettingKey {
	max := func(limit int, message string) chat.SettingParser {
		parse := chat.ParseIntSetting(0, "must be 0 or more")
		return func(raw json.RawMessage) (any, error) {
			value, err := parse(raw)
			if n, ok := value.(int); err == nil && ok && n > limit {
				return nil, errors.New(message)
			}
			return value, err
		}
	}
	return []chat.SettingKey{
		{Key: scrollSettingLorePercent, Parse: max(80, "must be at most 80")},
		{Key: scrollSettingLoreTokens, Parse: max(64000, "must be at most 64000")},
		{Key: scrollSettingRecallTokens, Parse: max(64000, "must be at most 64000")},
		{Key: scrollSettingExampleMode, Parse: func(raw json.RawMessage) (any, error) {
			value, err := chat.ParseStringSetting(raw)
			if mode, _ := value.(string); err == nil && !scroll.ValidExampleMode(mode) {
				err = errors.New("must be once, always, or periodic")
			}
			return value, err
		}},
		{Key: scrollSettingExampleTurns, Parse: chat.ParseIntSetting(0, "must be 0 or more")},
	}
}

// scrollSettingsFromEffective reads the profile scroll values with those the
// chat holds itself in their place.
func scrollSettingsFromEffective(values, own map[string]any) scroll.ScrollSettings {
	out := scroll.ScrollSettings{
		TurnGrouping:      groupingFromPath(values, "scroll.turn_grouping"),
		PartyTurnGrouping: groupingFromPath(values, "scroll.party_turn_grouping"),
	}
	configured := false
	if v, ok := scrollInt(values, own, scrollSettingLoreTokens); ok {
		out.Lore.Tokens = v
		configured = true
	}
	if v, ok := scrollInt(values, own, scrollSettingLorePercent); ok {
		out.Lore.Percent = v
		configured = true
	}
	if v, ok := pathInt(values, "scroll.lore.transient_percent"); ok {
		out.Lore.TransientPercent = v
		configured = true
	}
	if v, ok := pathInt(values, "scroll.lore.append_tokens"); ok {
		out.Lore.AppendTokens = v
		configured = true
	}
	if v, ok := pathInt(values, "scroll.lore.append_percent"); ok {
		out.Lore.AppendPercent = v
		configured = true
	}
	if v, ok := pathBool(values, "scroll.lore.allow_overage"); ok {
		out.Lore.AllowOverage = v
		configured = true
	}
	out.Lore.Configured = configured
	if v, ok := scrollInt(values, own, scrollSettingRecallTokens); ok {
		out.RecallTokens = v
	}
	mode, ok := own[scrollSettingExampleMode].(string)
	if !ok {
		raw, _ := config.GetPath(values, scrollSettingExampleMode)
		mode, _ = raw.(string)
	}
	out.Examples.Mode = scroll.ExampleMode(mode)
	if v, ok := scrollInt(values, own, scrollSettingExampleTurns); ok {
		out.Examples.Turns = v
	}
	return out
}

func scrollInt(values, own map[string]any, key string) (int, bool) {
	if n, ok := vals.IntValue(own[key]); ok {
		return n, true
	}
	return pathInt(values, key)
}

func groupingFromPath(values map[string]any, path string) scroll.Grouping {
	raw, ok := config.GetPath(values, path)
	if !ok {
		return ""
	}
	s, ok := raw.(string)
	if !ok {
		return ""
	}
	switch strings.TrimSpace(s) {
	case string(scroll.GroupingFullRound):
		return scroll.GroupingFullRound
	case string(scroll.GroupingPartyRows):
		return scroll.GroupingPartyRows
	default:
		return ""
	}
}

// stringSliceValue reads a config string slice. Invalid or unexpected shapes
// yield an empty slice (strict all-string conversion via values.StringSliceValue).
func stringSliceValue(v any) []string {
	if list := vals.StringSliceValue(v); list != nil {
		return list
	}
	return []string{}
}

func stringSlicePath(values map[string]any, path string) []string {
	raw, ok := config.GetPath(values, path)
	if !ok {
		return []string{}
	}
	return stringSliceValue(raw)
}

func stringValue(v any) string {
	s, _ := v.(string)
	return s
}

func pathInt(values map[string]any, path string) (int, bool) {
	raw, ok := config.GetPath(values, path)
	if !ok || raw == nil {
		return 0, false
	}
	return vals.IntValue(raw)
}

func pathBool(values map[string]any, path string) (bool, bool) {
	raw, ok := config.GetPath(values, path)
	if !ok {
		return false, false
	}
	b, ok := raw.(bool)
	return b, ok
}

func emptyRuleSet() regex.RuleSet {
	return regex.RuleSet{Request: []regex.Rule{}, Response: []regex.Rule{}, Display: []regex.Rule{}}
}

func decodeCardRegex(raw json.RawMessage) (regex.RuleSet, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return emptyRuleSet(), nil
	}
	return decodeRuleSetJSON(trimmed, "card")
}

func decodeProfileRegex(values map[string]any) (regex.RuleSet, error) {
	raw, ok := config.GetPath(values, "prompting.regex")
	if !ok || raw == nil {
		return emptyRuleSet(), nil
	}
	data, err := json.Marshal(raw)
	if err != nil {
		return regex.RuleSet{}, apperr.Internal(fmt.Errorf("space: encode profile regex: %w", err))
	}
	return decodeRuleSetJSON(data, "profile")
}

func decodeRuleSetJSON(data []byte, source string) (regex.RuleSet, error) {
	var set regex.RuleSet
	if err := json.Unmarshal(data, &set); err != nil {
		return regex.RuleSet{}, apperr.Internal(fmt.Errorf("space: decode %s regex: %w", source, err))
	}
	if set.Request == nil {
		set.Request = []regex.Rule{}
	}
	if set.Response == nil {
		set.Response = []regex.Rule{}
	}
	if set.Display == nil {
		set.Display = []regex.Rule{}
	}
	return set, nil
}

// requestRuleRevision returns a stable sha256 hex digest of the canonical JSON
// of the effective request rules: card rules and profile rules kept in separate
// source buckets (so moving an identical rule between card and profile changes
// the revision because {{self}} expansion differs) with chat disabled ids
// removed. Response rules do not affect the prompt prefix and are excluded.
func requestRuleRevision(cardSet, profileSet regex.RuleSet, disabled []string) (string, error) {
	return requestRuleRevisionRules(cardSet.WithoutDisabled(disabled), profileSet.WithoutDisabled(disabled))
}

// requestRuleRevisionRules hashes an already-disabled pair of request rule sets
// so the prompt resolver computes the split once (CardRules/ProfileRules +
// RequestRuleRevision).
func requestRuleRevisionRules(cardRules, profileRules regex.RuleSet) (string, error) {
	cardRequest := cardRules.Request
	if cardRequest == nil {
		cardRequest = []regex.Rule{}
	}
	profileRequest := profileRules.Request
	if profileRequest == nil {
		profileRequest = []regex.Rule{}
	}
	canonical, err := json.Marshal(struct {
		Card    []regex.Rule `json:"card"`
		Profile []regex.Rule `json:"profile"`
	}{Card: cardRequest, Profile: profileRequest})
	if err != nil {
		return "", apperr.Internal(fmt.Errorf("space: encode effective request rules: %w", err))
	}
	sum := sha256.Sum256(canonical)
	return hex.EncodeToString(sum[:]), nil
}

// decodeScrollFallback decodes the shipped scroll.connection.budget/cache
// catalog values into the scroll connection fallback block via a JSON
// roundtrip with strict decode (unknown fields and wrong types fail; the
// same idiom as the provider connection decode). A missing block yields nil.
func decodeScrollFallback(values map[string]any) (*scroll.ConnectionScroll, error) {
	payload := map[string]any{}
	if v, ok := config.GetPath(values, "scroll.connection.budget"); ok && v != nil {
		if budget, isMap := v.(map[string]any); isMap {
			v = scroll.WithoutRetiredBudgetKeys(budget)
		}
		payload["budget"] = v
	}
	if v, ok := config.GetPath(values, "scroll.connection.cache"); ok && v != nil {
		payload["cache"] = v
	}
	if len(payload) == 0 {
		return nil, nil
	}
	data, err := json.Marshal(payload)
	if err != nil {
		return nil, apperr.Internal(fmt.Errorf("space: encode shipped scroll fallback: %w", err))
	}
	var out scroll.ConnectionScroll
	if err := decodeStrictJSON(data, &out); err != nil {
		return nil, apperr.Internal(fmt.Errorf("space: decode shipped scroll fallback: %w", err))
	}
	return &out, nil
}

// decodeStrictJSON strictly decodes an object payload: unknown fields and
// trailing data are errors (repo strict-decode idiom).
func decodeStrictJSON(data []byte, dest any) error {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dest); err != nil {
		return err
	}
	var trailing any
	if err := dec.Decode(&trailing); err != io.EOF {
		return errors.New("unexpected trailing data")
	}
	return nil
}
