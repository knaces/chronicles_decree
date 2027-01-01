// Package scroll owns prompt order, contributors, profiles, composition, the
// block renderer, budgets/trimming, cache identity and prefix hashing, main
// resolution/grouping, rebuild/append decisions, TTL/invalidation, and the
// read-only preview payloads. It is read-only over PromptSource and never
// writes chat rows or performs provider I/O.
package scroll

import (
	"cmp"
	"context"
	"slices"
	"strings"

	"chronicles-decree/server/internal/cachekeep"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/pictures"
	"chronicles-decree/server/internal/promptscope"
	"chronicles-decree/server/internal/regex"
)

// ProfileKind names one engine-built payload shape.
type ProfileKind string

const (
	ProfileScene          ProfileKind = "scene"
	ProfilePartyPiggyback ProfileKind = "party-piggyback"
	ProfilePartyShort     ProfileKind = "party-short"
	ProfileUniverseParty  ProfileKind = "universe-party"
	ProfileUniverseShort  ProfileKind = "universe-short"
	ProfileImageTextgen   ProfileKind = "image-textgen"
	ProfileDraft          ProfileKind = "draft" // the user's next message
)

// Normalized treats an empty kind as the scene shape. Callers validate explicit
// values with ValidateProfileKind so unknown kinds never silently degrade.
func (k ProfileKind) Normalized() ProfileKind {
	if strings.TrimSpace(string(k)) == "" {
		return ProfileScene
	}
	return ProfileKind(strings.TrimSpace(string(k)))
}

// SurfaceForProfile maps a profile to its audience surface.
func SurfaceForProfile(k ProfileKind) promptscope.Surface {
	switch k.Normalized() {
	case ProfilePartyPiggyback, ProfilePartyShort:
		return promptscope.Party
	case ProfileUniverseParty, ProfileUniverseShort:
		return promptscope.Universe
	default:
		return promptscope.User
	}
}

// Grouping is the history allocator mode.
type Grouping string

const (
	GroupingFullRound Grouping = "full_round"
	GroupingPartyRows Grouping = "party_rows"
	// GroupingMessages makes every message a turn. It comes from the chat type
	// only, never from a profile or a window.
	GroupingMessages Grouping = "messages"
)

// NormalizedGrouping maps empty or unknown stored values to the default
// full_round. Explicit API/window values are validated with ValidateGrouping.
func NormalizedGrouping(g Grouping) Grouping {
	switch g = Grouping(strings.TrimSpace(string(g))); g {
	case GroupingPartyRows, GroupingMessages:
		return g
	default:
		return GroupingFullRound
	}
}

// Section names a payload block group. Static -> scroll -> transient ->
// volatile order in the block array is the prompt order.
type Section string

const (
	SectionStatic    Section = "static"
	SectionScroll    Section = "scroll"
	SectionTransient Section = "transient"
	SectionVolatile  Section = "volatile"
)

// Source names where a block came from.
type Source string

const (
	SourceCardInstruction         Source = "card-instruction"
	SourceCardExample             Source = "card-example"
	SourceScenarioInstruction     Source = "scenario-instruction"
	SourceChatTurn                Source = "chat-turn"
	SourceCardPostInstruction     Source = "card-post-instruction"
	SourceScenarioPostInstruction Source = "scenario-post-instruction"
	SourceChatDefine              Source = "chat-define"
	SourceUserSupplement          Source = "user-supplement"
	SourceUserPostSupplement      Source = "user-post-supplement"
	SourceLorebookBaked           Source = "lorebook-baked"
	SourceLorebookAppend          Source = "lorebook-append"
	SourceLorebookTransient       Source = "lorebook-transient"
	SourceChatRecall              Source = "chat-recall"
	SourcePartyCast               Source = "party-cast"
	SourceSummaryHead             Source = "summary-head"
	SourceCompressedMiddle        Source = "compressed-middle"
	SourceActionWriter            Source = "action-writer"
	SourceExtensionState          Source = "extension-state"
	SourceCOTInstruction          Source = "cot-instruction"
	SourceFinalInstruction        Source = "final-instruction"
	SourcePartyReaction           Source = "party-reaction"
	SourceUniversePrompt          Source = "universe-prompt"
	SourceCharacterInfo           Source = "character-info"
	SourceDeferredParty           Source = "deferred-party"
	SourceTransientTurn           Source = "transient-turn"
	SourcePartyPrompt             Source = "party-prompt"
	SourceImagePrompt             Source = "image-prompt"
)

// Block is one structured payload unit.
type Block struct {
	Section    Section         `json:"section"`
	Source     Source          `json:"source"`
	Name       string          `json:"name,omitempty"`
	Role       string          `json:"role,omitempty"`
	TurnID     string          `json:"turn_id,omitempty"`
	Member     string          `json:"member,omitempty"`
	Speaker    string          `json:"speaker,omitempty"` // the member's name in this message; empty = the current one
	Tokens     int             `json:"tokens"`
	Compressed bool            `json:"compressed,omitempty"`
	Scope      promptscope.Set `json:"scope,omitempty"`
	Text       string          `json:"text"`
	rendered   bool            // already passed macro expansion + request regex
	cacheBreak bool            // a reusable prompt prefix ends with this block
	directive  bool            // a main that is an instruction, not a chat turn
	after      string          // row a living lore append follows
	update     bool            // a living lore append that is an "(Updated)" copy
	answers    string          // row before the message a recall quote was found for
}

// Row is one committed chat row read through PromptSource.
type Row struct {
	ID              string `json:"id"`
	Position        int    `json:"position"`
	Turn            int    `json:"turn"` // as the chat numbers it
	Role            string `json:"role"` // system | user | assistant
	Text            string `json:"text"`
	Member          string `json:"member,omitempty"`
	Speaker         string `json:"speaker,omitempty"` // the member's name in this message; empty = the current one
	Origin          string `json:"origin,omitempty"`  // normal | party | universe | greeting
	Summary         string `json:"summary,omitempty"`
	CompressedText  string `json:"compressed_text,omitempty"`
	CompressedAt    int64  `json:"compressed_at,omitempty"`
	CompressedModel string `json:"compressed_model,omitempty"`
	// Choices are the answers the reply offered; only {{= reply.choices }} reads them.
	Choices []string `json:"choices,omitempty"`
}

// ChatSettings is the sparse chat-settings view (absent = inherit).
type ChatSettings struct {
	InstructionToggles  map[string]bool `json:"instruction_toggles,omitempty"`
	PromptbookToggles   map[string]bool `json:"promptbook_toggles,omitempty"`
	PromptbookRefs      []string        `json:"promptbook_refs,omitempty"`
	RegexDisabled       []string        `json:"regex_disabled,omitempty"`
	ActionsDBEnabled    bool            `json:"actions_db_enabled,omitempty"`
	Grouping            Grouping        `json:"grouping,omitempty"`
	ConnectionID        string          `json:"connection_id,omitempty"`
	UserDisplayName     string          `json:"user_display_name,omitempty"`
	UniverseDisplayName string          `json:"universe_display_name,omitempty"`
}

// Instruction is one card/scenario instruction or post instruction.
type Instruction struct {
	ID            string          `json:"id"`
	Name          string          `json:"name"`
	Text          string          `json:"text"`
	Scope         promptscope.Set `json:"scope,omitempty"`
	DefaultToggle bool            `json:"default_toggle,omitempty"`
	Required      bool            `json:"required,omitempty"`
}

// Card is the active universe card content read through PromptSource.
type Card struct {
	ID               string        `json:"id"`
	Name             string        `json:"name"`
	Instructions     []Instruction `json:"instructions,omitempty"`
	PostInstructions []Instruction `json:"post_instructions,omitempty"`
	Example          string        `json:"example,omitempty"`
	// WorldTurn is the card's own UniversePrompts.ChatTurn.
	WorldTurn string        `json:"world_turn,omitempty"`
	Regex     regex.RuleSet `json:"regex,omitempty"`
	// Cast is the universe's own characters, for picture prompts only: name and
	// appearance. They reach other prompts by joining the party.
	Cast []CharacterSheet `json:"cast,omitempty"`
}

// Scenario is the active scenario overlay. It applies to every surface of the
// selected chat and carries the layered image style bias.
type Scenario struct {
	ID              string        `json:"id"`
	Name            string        `json:"name"`
	Instruction     string        `json:"instruction,omitempty"`
	PostInstruction string        `json:"post_instruction,omitempty"`
	ImageStyle      string        `json:"image_style,omitempty"`
	Regex           regex.RuleSet `json:"regex,omitempty"`
	Greetings       []string      `json:"greetings,omitempty"`
}

// PromptbookEntry is one resolved promptbook entry.
type PromptbookEntry struct {
	ID        string          `json:"id"`
	Name      string          `json:"name,omitempty"`
	Placement string          `json:"placement"` // instruction | post
	Text      string          `json:"text"`
	Scope     promptscope.Set `json:"scope,omitempty"`
}

// CharacterSheet is one reusable character sheet. Description is the raw
// description text used by party member info and the active-party context;
// DescriptionEntry/ExtraLore are normalized G5 insertion entries built
// through the shared lore variant defaults. DescriptionEntry also carries
// Appearance and Personality, so its triggers count for all three; both go to
// further calls their scope names (ScopedTexts). Example has its own block in
// the history (styleExamples).
type CharacterSheet struct {
	ID               string       `json:"id"`
	Name             string       `json:"name"`
	Description      string       `json:"description,omitempty"`
	Appearance       string       `json:"appearance,omitempty"`
	Personality      string       `json:"personality,omitempty"`
	Example          string       `json:"example,omitempty"`
	DescriptionEntry *lore.Entry  `json:"description_entry,omitempty"`
	ExtraLore        []lore.Entry `json:"extra_lore,omitempty"`
	// Instructions and PostInstructions reach the main story from every
	// attached character, and party and universe calls from those they concern.
	Instructions     []Instruction `json:"instructions,omitempty"`
	PostInstructions []Instruction `json:"post_instructions,omitempty"`
	// Regex is the sheet's own rule set; Snapshot.CardRules has it merged.
	Regex regex.RuleSet `json:"-"`
}

// SheetScope names the calls a scoped sheet text goes to.
type SheetScope string

const (
	// SheetInLore is the lore entry of the description.
	SheetInLore SheetScope = "lore"
	// SheetPlayed is a call that writes the character as a party member, or
	// the universe's reaction to it.
	SheetPlayed SheetScope = "played"
	// SheetInPicture is a prompt for a picture that shows the character.
	SheetInPicture SheetScope = "picture"
)

// SheetText is one labeled sheet text.
type SheetText struct {
	Label string
	Text  string
}

// ScopedTexts returns the filled texts that go to calls of the scope.
func (c CharacterSheet) ScopedTexts(scope SheetScope) []SheetText {
	var out []SheetText
	for _, field := range []struct {
		SheetText
		scopes []SheetScope
	}{
		{SheetText{"Appearance", c.Appearance}, []SheetScope{SheetInLore, SheetPlayed, SheetInPicture}},
		{SheetText{"Personality", c.Personality}, []SheetScope{SheetInLore, SheetPlayed}},
	} {
		if strings.TrimSpace(field.Text) != "" && slices.Contains(field.scopes, scope) {
			out = append(out, field.SheetText)
		}
	}
	return out
}

// LoreText is the text of the description's lore entry: the description, then
// the texts that join with it, so none has to be written twice.
func (c CharacterSheet) LoreText() string {
	var lines []string
	if text := strings.TrimSpace(c.Description); text != "" {
		lines = append(lines, text)
	}
	for _, text := range c.ScopedTexts(SheetInLore) {
		lines = append(lines, text.Label+": "+strings.TrimSpace(text.Text))
	}
	return strings.Join(lines, "\n")
}

// PartyMember is one roster row. ID 0/user row is represented with IsUser.
type PartyMember struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	CharacterID string `json:"character_id,omitempty"`
	Enabled     bool   `json:"enabled"`
	Present     bool   `json:"present"`
	IsUser      bool   `json:"is_user,omitempty"`
	// AskedOnly is a member no trigger can bring in: it replies when asked.
	AskedOnly    bool           `json:"asked_only,omitempty"`
	Persona      string         `json:"persona,omitempty"`
	ConnectionID string         `json:"connection_id,omitempty"`
	Overrides    map[string]any `json:"overrides,omitempty"`
}

// PartyRoster is the ordered chat roster (user row may be first).
type PartyRoster struct {
	Members []PartyMember     `json:"members,omitempty"`
	Names   map[string]string `json:"names,omitempty"`
}

// DisplayNames lists the names in roster order, and whether the first one is
// the user (by place, never matched by name).
func (r PartyRoster) DisplayNames() (names []string, hasUser bool) {
	names = make([]string, 0, len(r.Members))
	for _, member := range r.Members {
		names = append(names, cmp.Or(strings.TrimSpace(r.Names[member.ID]), strings.TrimSpace(member.Name)))
	}
	return names, len(r.Members) > 0 && r.Members[0].IsUser
}

// CharacterIDs lists the characters of the roster in its order, the user's
// first, each once.
func (r PartyRoster) CharacterIDs() []string {
	var out []string
	for _, member := range r.Members {
		if id := strings.TrimSpace(member.CharacterID); id != "" && !slices.Contains(out, id) {
			out = append(out, id)
		}
	}
	return out
}

// ExtensionNamespace describes one card extension namespace for display.
type ExtensionNamespace struct {
	Namespace string   `json:"namespace"`
	Label     string   `json:"label,omitempty"`
	Fields    []string `json:"fields,omitempty"`
}

// ExtensionDefinition is one card extension definition.
type ExtensionDefinition struct {
	ExtUID         string               `json:"ext_uid"`
	Name           string               `json:"name,omitempty"`
	Namespaces     []ExtensionNamespace `json:"namespaces,omitempty"`
	SectionLabels  map[string]string    `json:"section_labels,omitempty"`
	Surfaces       promptscope.Set      `json:"surfaces,omitempty"`
	Scope          string               `json:"scope,omitempty"`
	BudgetPriority int                  `json:"budget_priority,omitempty"`
	Enabled        bool                 `json:"enabled"`
}

// ExtensionRecord is one current extension store record.
type ExtensionRecord struct {
	ExtUID    string `json:"ext_uid"`
	Namespace string `json:"namespace"`
	Entry     string `json:"entry"`
	ValueJSON string `json:"value_json"`
	Revision  int64  `json:"revision"`
	UpdatedAt int64  `json:"updated_at"`
}

// ExtensionSnapshot is the current extension state. A nil pointer in Snapshot
// means the extension provider is absent and the contributor is omitted.
type ExtensionSnapshot struct {
	Definitions []ExtensionDefinition `json:"definitions,omitempty"`
	Records     []ExtensionRecord     `json:"records,omitempty"`
	// Values returns the records by the names expressions use. In the text of a
	// character (its id, "" for none) that character's own come first.
	Values func(character string) (map[string]any, error) `json:"-"`
	// Galleries returns the galleries that expressions can search, read when the
	// first one asks. In the text of a character its own come first.
	Galleries func(character string) ([]pictures.Gallery, error) `json:"-"`
	// Music returns the moods the story may choose from and the one that plays,
	// read when an expression asks.
	Music func() (moods []string, now string, err error) `json:"-"`
}

// LoreSettings is the profile-level lore budget configuration. Configured is
// set by the profile resolver when the effective scroll.lore block is present
// so explicit zeros disable their budget instead of being rewritten to shipped
// defaults; zero-value fixtures keep the partial-default behavior.
type LoreSettings struct {
	Tokens           int  `json:"tokens"`
	Percent          int  `json:"percent"`
	TransientPercent int  `json:"transient_percent"`
	AppendTokens     int  `json:"append_tokens"`
	AppendPercent    int  `json:"append_percent"`
	AllowOverage     bool `json:"allow_overage"`
	Configured       bool `json:"-"`
}

// ScrollSettings is the profile-level scroll configuration.
type ScrollSettings struct {
	TurnGrouping      Grouping        `json:"turn_grouping"`
	PartyTurnGrouping Grouping        `json:"party_turn_grouping"`
	Lore              LoreSettings    `json:"lore"`
	RecallTokens      int             `json:"recall_tokens,omitempty"` // cap for recalled old passages; 0 is off
	Examples          ExampleSettings `json:"examples"`
	Promptbook        []string        `json:"promptbook,omitempty"`
}

// SpeakerExpressions are the feelings one speaker has pictures for. MemberID is
// empty for the universe card.
type SpeakerExpressions struct {
	MemberID string   `json:"member_id,omitempty"`
	Speaker  string   `json:"speaker"`
	Names    []string `json:"names"`
}

// PartyPrompts carries profile-supplied party prompt pieces for the party
// profiles. Text is already resolved by the caller/profile.
type PartyPrompts struct {
	// Speakers are the member ids that a party call writes for, or that a call
	// of the universe answers.
	Speakers   []string `json:"-"`
	Pre        string   `json:"pre,omitempty"`
	Example    string   `json:"example,omitempty"`
	Profile    []Block  `json:"profile,omitempty"`
	MemberInfo string   `json:"member_info,omitempty"`
	// Members follow MemberInfo in the same block.
	Members      []MemberFacts `json:"members,omitempty"`
	COT          string        `json:"cot,omitempty"`
	Post         string        `json:"post,omitempty"`
	Single       string        `json:"single,omitempty"`
	SingleSticky string        `json:"single_sticky,omitempty"`
	SingleAsked  string        `json:"single_asked,omitempty"`
	SingleChat   string        `json:"single_chat,omitempty"`
	// ChatAnswer or ChatPass follows SingleChat: whether silence is allowed.
	ChatAnswer string `json:"chat_answer,omitempty"`
	ChatPass   string `json:"chat_pass,omitempty"`
	// ChatLeave joins ChatPass for a member who stays on stage once there.
	ChatLeave string `json:"chat_leave,omitempty"`
	// Narrator goes to the scene call only, with the names already filled in.
	Narrator          string `json:"narrator,omitempty"`
	Group             string `json:"group,omitempty"`
	GroupSticky       string `json:"group_sticky,omitempty"`
	PostPiggyback     string `json:"post_piggyback,omitempty"`
	InstructionAppend string `json:"instruction_append,omitempty"`
}

// MemberFacts is what one party call says about a member it writes, or a
// universe reaction about the one it reacts to.
type MemberFacts struct {
	Name string `json:"name,omitempty"`
	// Description is sent only while the prompt does not have it as lore.
	Description    string `json:"description,omitempty"`
	DescriptionRef string `json:"description_ref,omitempty"`
	// More is the rest, one labeled line each. Appearance and personality are
	// here even when the description's lore entry already gave them: the repeat
	// close to the end is on purpose and keeps the AI in character.
	More []string `json:"more,omitempty"`
}

func (pp PartyPrompts) memberInfoText(entry *entryState) string {
	parts := []string{strings.TrimSpace(pp.MemberInfo)}
	for _, member := range pp.Members {
		var lines []string
		if member.Name != "" {
			lines = append(lines, "Name: "+member.Name)
		}
		if member.Description != "" && !entry.holdsLore(member.DescriptionRef) {
			lines = append(lines, "Description: "+member.Description)
		}
		parts = append(parts, strings.Join(append(lines, member.More...), "\n"))
	}
	parts = slices.DeleteFunc(parts, func(part string) bool { return part == "" })
	return strings.Join(parts, "\n\n")
}

// UniversePrompts carries universe reaction prompt pieces.
type UniversePrompts struct {
	Reactions      string `json:"reactions,omitempty"`
	ReactionHeader string `json:"reaction_header,omitempty"`
	ReactionFooter string `json:"reaction_footer,omitempty"`
	Pacing         string `json:"pacing,omitempty"`
	Post           string `json:"post,omitempty"`
	PostName       string `json:"post_name,omitempty"`
	// ChatTurn takes the place of Post and Pacing in a party chat.
	ChatTurn  string `json:"chat_turn,omitempty"`
	COT       string `json:"cot,omitempty"`
	Final     string `json:"final,omitempty"`
	FinalName string `json:"final_name,omitempty"`
}

// ImagePrompts carries image-textgen profile pieces.
type ImagePrompts struct {
	Pre      string `json:"pre,omitempty"`
	Style    string `json:"style,omitempty"`
	Scenario string `json:"scenario,omitempty"`
	Focus    string `json:"focus,omitempty"`
	// Characters is how the characters of the story look.
	Characters string `json:"characters,omitempty"`
	Post       string `json:"post,omitempty"`
}

// Snapshot is the read-only chat/entity input for one prompt build. Space
// implements PromptSource over chat DB + settings; scroll tests use fixtures.
type Snapshot struct {
	Rows       []Row                     `json:"rows,omitempty"`
	Settings   ChatSettings              `json:"settings"`
	ChatLore   []lore.Entry              `json:"chat_lore,omitempty"`
	Party      PartyRoster               `json:"party,omitempty"`
	Card       *Card                     `json:"card,omitempty"`
	Scenario   *Scenario                 `json:"scenario,omitempty"`
	Characters map[string]CharacterSheet `json:"characters,omitempty"`
	Promptbook []PromptbookEntry         `json:"promptbook,omitempty"`
	Extensions *ExtensionSnapshot        `json:"extensions,omitempty"`
	Scroll     ScrollSettings            `json:"scroll"`
	// ActionWriter is the profile-controlled db-writer instruction; empty
	// omits the block.
	ActionWriter string `json:"action_writer,omitempty"`
	// ExpressionWriter tells the model how to choose a feeling, with
	// {{expressions}} for the list; Expressions are what each speaker can show.
	ExpressionWriter string               `json:"expression_writer,omitempty"`
	Expressions      []SpeakerExpressions `json:"expressions,omitempty"`
	// ImageModel expands {{image_model}} in image-textgen.
	ImageModel string `json:"image_model,omitempty"`
	// COTInstruction asks for the short plan that is kept as a reply's COT. It is
	// sent only while the context split gives COT room.
	COTInstruction string `json:"cot_instruction,omitempty"`
	// FinalInstruction/FinalRole are the profile final anchor (scene profile).
	FinalInstruction string `json:"final_instruction,omitempty"`
	FinalRole        string `json:"final_role,omitempty"`
	// ContinueInstruction is the user message that asks for more when the
	// newest message is already a reply.
	ContinueInstruction string `json:"continue_instruction,omitempty"`
	// DraftInstruction is the user message that asks for a draft of the user's
	// next message.
	DraftInstruction string `json:"draft_instruction,omitempty"`
	// PartyPrompts/UniversePrompts/ImagePrompts supply profile surface pieces.
	PartyPrompts    PartyPrompts    `json:"party_prompts,omitempty"`
	UniversePrompts UniversePrompts `json:"universe_prompts,omitempty"`
	ImagePrompts    ImagePrompts    `json:"image_prompts,omitempty"`
	// PartyText is the selected party member display-name text expanded for
	// {{party}} during block preparation (empty leaves the macro literal).
	PartyText string `json:"party_text,omitempty"`
	// CardRules and ProfileRules are the effective active-card and profile
	// regex rule sets after chat disabled ids are removed. Compilation expands
	// {{self}} in card rules (card display name) and leaves profile rules
	// literal; Merge(CardRules, ProfileRules) is the effective rule set.
	CardRules    regex.RuleSet `json:"card_rules,omitempty"`
	ProfileRules regex.RuleSet `json:"profile_rules,omitempty"`
	// RequestRuleRevision changes whenever the effective request rule set
	// changes; it is part of the prefix hash input.
	RequestRuleRevision string `json:"request_rule_revision,omitempty"`
	// Commit metadata: newest committed row id for pending detection.
	LastCommittedRowID string `json:"last_committed_row_id,omitempty"`

	// loreLastPlaced is the engine's cooldown state for the pulled surface.
	loreLastPlaced map[string]int
	// rolls are the chances drawn for this pull.
	rolls *rollTape
	// state fills the expressions of one pull's tail text.
	state *promptState
	// meaning compares lore with the chat by meaning; nil without a model.
	meaning lore.Meaning
}

// PromptSource provides a read-only snapshot for one chat.
type PromptSource interface {
	Snapshot(ctx context.Context, chatID string) (Snapshot, error)
}

// Tokenizer is the connection text counter seam.
type Tokenizer interface {
	Count(text string) int
	Encoding() string
}

// BudgetShares are Advanced explicit allocation shares (percent of AT).
// A nil pointer means the share was not configured; an explicit 0 disables
// the bucket.
type BudgetShares struct {
	Reserved    *float64 `json:"reserved,omitempty"`
	Verbatim    *float64 `json:"verbatim,omitempty"`
	Compression *float64 `json:"compression,omitempty"`
}

// ScrollBudgetConfig is the connection-scroll budget block (shipped fallback
// scroll.connection.budget when the connection carries no override).
type ScrollBudgetConfig struct {
	Mode         string       `json:"mode,omitempty"`        // simple | advanced
	Preset       string       `json:"preset,omitempty"`      // balanced | traditional
	Compression  string       `json:"compression,omitempty"` // off | light | balanced | strong | custom
	COT          *bool        `json:"cot,omitempty"`         // nil follows the preset
	RebuildTurns int          `json:"rebuild_turns,omitempty"`
	RecentRounds *int         `json:"recent_rounds,omitempty"`
	Shares       BudgetShares `json:"shares,omitempty"`
}

// ScrollCacheConfig is the connection-scroll lifecycle/cache block. Scroll
// owns the strict config shape only: billing_mode/keepalive/override are
// carried through unchanged for the cachekeep policy layer, which interprets
// them; scroll never branches on these fields.
type ScrollCacheConfig struct {
	TTLSeconds         int                   `json:"ttl_secs,omitempty"`
	DeathSeconds       int                   `json:"death_secs,omitempty"`
	PreviousResponseID string                `json:"previous_response_id,omitempty"` // auto|on|off
	PromptCacheKey     string                `json:"prompt_cache_key,omitempty"`     // auto|on|off
	Breakpoints        string                `json:"breakpoints,omitempty"`          // auto|on|off
	BreakpointTTL      string                `json:"breakpoint_ttl,omitempty"`       // 5m|1h
	BillingMode        cachekeep.BillingMode `json:"billing_mode,omitempty"`         // payg|subscription
	Keepalive          cachekeep.Keepalive   `json:"keepalive,omitempty"`            // auto|off
	Override           *cachekeep.Override   `json:"override,omitempty"`
}

// BreakpointPolicy is the resolved explicit cache breakpoint setting carried
// to the provider layer, which alone knows whether auto applies to the model.
// The zero value sends nothing.
type BreakpointPolicy struct {
	Mode string // auto | on | off
	TTL  string // 5m | 1h
}

// ConnectionSnapshot is the resolved connection snapshot consumed by scroll.
type ConnectionSnapshot struct {
	ID               string
	ProviderIdentity string // base URL + secret account + model + cache-affecting option variant
	IdentityResolved bool
	ContextSize      int
	InputLimit       int // the model's window less the reply buffer (0 = not known)
	Tokenizer        Tokenizer
	Scroll           *ConnectionScroll
	// CacheGoneSecs is the idle time after which the provider has dropped a
	// cached prompt for certain (0 = not known). The next prompt of a party or
	// universe call is then built anew, which costs nothing extra.
	CacheGoneSecs int
}

// Breakpoints is the connection's resolved cache marker setting.
func (c ConnectionSnapshot) Breakpoints() BreakpointPolicy { return resolveCacheConfig(c).Breakpoints }

// ConnectionScroll is the connection's scroll override block (nil = shipped
// fallback from the scroll catalog).
type ConnectionScroll struct {
	Budget ScrollBudgetConfig
	Cache  ScrollCacheConfig
}

// MainKind selects how a pull treats the newest message.
type MainKind string

const (
	MainContinue MainKind = "continue"
	MainText     MainKind = "text"
	MainTurnRefs MainKind = "turn_refs"
)

// Main is a pull's newest message: text that is not a row yet, a reference to
// committed rows, or a continuation directive.
type Main struct {
	Kind    MainKind `json:"kind,omitempty"`
	Text    string   `json:"text,omitempty"`
	TurnIDs []string `json:"turn_ids,omitempty"`
}

// Window selects one Scroll payload.
type Window struct {
	ChatID   string              `json:"chat_id"`
	ConnID   string              `json:"conn_id,omitempty"`
	Surface  promptscope.Surface `json:"surface,omitempty"`
	Grouping Grouping            `json:"grouping,omitempty"`
	Profile  ProfileKind         `json:"profile,omitempty"`
	ScopeID  string              `json:"scope_id,omitempty"`
	Main     Main                `json:"main,omitempty"`
}

// EntryKey is the cache entry identity. Provider identity replaces the
// connection row id; connection scroll config is not part of identity.
type EntryKey struct {
	ChatID           string
	ProviderIdentity string
	Surface          promptscope.Surface
	Grouping         Grouping
	Profile          ProfileKind
	ScopeID          string
}

// ResponseChain is one entry's stored response-id gate state.
type ResponseChain struct {
	ResponseID string
	PrefixHash string
	MainKey    string
}

// BudgetTargets are the planned allocation targets in tokens.
type BudgetTargets struct {
	Reserved    int `json:"reserved"`
	Verbatim    int `json:"verbatim"`
	Compression int `json:"compression"`
	Summary     int `json:"summary"`
}

// BudgetHard are the fixed subtractive components.
type BudgetHard struct {
	Instructions int `json:"instructions"`
	CurrentTurn  int `json:"current_turn"`
	RecentRounds int `json:"recent_rounds"`
	Lore         int `json:"lore"`
}

// BudgetUsed are the actual tokens used per bucket.
type BudgetUsed struct {
	Verbatim    int `json:"verbatim"`
	Compression int `json:"compression"`
	Summary     int `json:"summary"`
	Lore        int `json:"lore"`
}

// BudgetReport is the planner snapshot shown in previews and payload metadata.
type BudgetReport struct {
	MCW       int           `json:"mcw"`
	Mode      string        `json:"mode"`
	Preset    string        `json:"preset"`
	Hard      BudgetHard    `json:"hard"`
	Available int           `json:"available"`
	Targets   BudgetTargets `json:"targets"`
	Used      BudgetUsed    `json:"used"`
	// History counts the turns of this prompt by the form they were sent in.
	History  *HistoryReport `json:"history,omitempty"`
	Warnings []string       `json:"warnings,omitempty"`
	// Hints say why a working prompt is tight; their messages are in Warnings.
	Hints       []BudgetHint `json:"hints,omitempty"`
	LoreCeiling int          `json:"lore_ceiling,omitempty"`
	LoreDropped []string     `json:"lore_dropped,omitempty"`
	// Additional planner metadata.
	Scale       float64 `json:"scale,omitempty"`
	Compression string  `json:"compression,omitempty"`
	SummaryOn   bool    `json:"summary_on,omitempty"`
	AT          int     `json:"at,omitempty"`
	HardError   string  `json:"hard_error,omitempty"`
}

// LoreActivation summarizes which lore entries were baked, transient,
// appended, deferred, or dropped during one payload pull, with the effective
// lore budget, used tokens, and lore warnings. It is read-only diagnostics
// derived from the entry state used to build the payload.
type LoreActivation struct {
	Baked     []string `json:"baked"`
	Transient []string `json:"transient"`
	Appends   []string `json:"appends"`
	Deferred  []string `json:"deferred"`
	Dropped   []string `json:"dropped"`
	Budget    int      `json:"budget"`
	Used      int      `json:"used"`
	Warnings  []string `json:"warnings"`
}

// Payload is one stitched prompt payload plus cache/budget metadata.
type Payload struct {
	ChatID             string              `json:"chat_id,omitempty"`
	Profile            ProfileKind         `json:"profile,omitempty"`
	Surface            promptscope.Surface `json:"surface,omitempty"`
	Grouping           Grouping            `json:"grouping,omitempty"`
	ScopeID            string              `json:"scope_id,omitempty"`
	Blocks             []Block             `json:"blocks"`
	Main               []Block             `json:"main,omitempty"`
	PrefixHash         string              `json:"prefix_hash,omitempty"`
	PromptCacheKey     string              `json:"prompt_cache_key,omitempty"`
	PreviousResponseID string              `json:"previous_response_id,omitempty"`
	MainKey            string              `json:"main_key,omitempty"`
	TotalTokens        int                 `json:"total_tokens"`
	MaxWindow          int                 `json:"context_size"`
	Budget             *BudgetReport       `json:"budget,omitempty"`
	LoreActivation     *LoreActivation     `json:"lore_activation,omitempty"`
	Warnings           []string            `json:"warnings,omitempty"`
	RebuildTurns       int                 `json:"rebuild_turns"`
	TurnsSinceRebuild  int                 `json:"turns_since_rebuild"`
	Cached             bool                `json:"cached,omitempty"`
	Rebuilt            bool                `json:"rebuilt,omitempty"`
	Breakpoints        BreakpointPolicy    `json:"-"`
	Build              *PromptBuild        `json:"-"` // for the usage record
	trimOver           bool
	trimmed            int // blocks the final window trim dropped
	trimmedTokens      int // and their size
}

// OverWindow reports whether final block trimming left the payload over its
// configured window. It is preserved from TrimInfo.Over instead of discarded.
func (p Payload) OverWindow() bool { return p.trimOver }

// ChangeKind describes a committed mutation that may affect scroll entries.
type ChangeKind string

const (
	ChangeAppended    ChangeKind = "appended"
	ChangeEdited      ChangeKind = "edited"
	ChangeDeleted     ChangeKind = "deleted"
	ChangeReordered   ChangeKind = "reordered"
	ChangeLorebook    ChangeKind = "lorebook"
	ChangeSettings    ChangeKind = "settings"
	ChangeParty       ChangeKind = "party"
	ChangePromptbook  ChangeKind = "promptbook"
	ChangeCharacter   ChangeKind = "character"
	ChangeProfile     ChangeKind = "profile"
	ChangeCard        ChangeKind = "card"
	ChangeScenario    ChangeKind = "scenario"
	ChangeConnection  ChangeKind = "connection"
	ChangeCompression ChangeKind = "compression"
	ChangeSummary     ChangeKind = "summary"
	// ChangePartyFlow is party flow state (presence, last spoke, toggles) that
	// no prompt block renders.
	ChangePartyFlow ChangeKind = "party_flow"
	ChangeExtension ChangeKind = "extension"
	// ChangeRowMarks: a reply shows another feeling or offers other choices; no
	// cached prompt text reads them.
	ChangeRowMarks ChangeKind = "row_marks"
)

// ChangeAction describes a lorebook mutation (ChangeLorebook only).
type ChangeAction string

const (
	LorebookAdded    ChangeAction = "added"
	LorebookUpdated  ChangeAction = "updated"
	LorebookDeleted  ChangeAction = "deleted"
	LorebookReplaced ChangeAction = "replaced"
)

// Change is a post-commit update notification mapped to scroll invalidation.
type Change struct {
	ChatID        string       `json:"chat_id,omitempty"`
	OldestTouched string       `json:"oldest_touched,omitempty"`
	Kind          ChangeKind   `json:"kind"`
	RefID         string       `json:"ref_id,omitempty"`
	Action        ChangeAction `json:"action,omitempty"`
	// KeepsPrompt is set on a ChangeSettings that touched no text or size of
	// the prompt, or only the connection, whose sizes every pull compares.
	KeepsPrompt bool `json:"-"`
	// AtRebuild is set on a ChangeCompression by an engine: a prompt that placed
	// an older compressed text keeps it until its next rebuild.
	AtRebuild bool `json:"-"`
	// Tail is set on a ChangeDeleted that removed the end of the chat.
	Tail *TailCut `json:"-"`
}

// TailCut names what a chat lost at its end.
type TailCut struct {
	LastKept string // "" when no row is left
	Removed  []string
}

// PullRequest is one pull against the scroll engine.
type PullRequest struct {
	Window     Window
	Connection ConnectionSnapshot
	// Preview marks a read-only preview pull that never mutates the entry's
	// response-id chain or rebuild metadata.
	Preview bool
}

// WarmSnapshot is a read-only view of one entry's cache state plus the prefix
// the next pull would emit. It never mutates entries, clocks, chains, or
// rebuild state. PrefixMatched reports that the predicted prefix hash equals
// the entry's stored prefix hash (the provider cache still aligns with it).
type WarmSnapshot struct {
	EntryKey            EntryKey
	Exists              bool
	Built               bool
	Dirty               bool
	Expired             bool
	PrefixMatched       bool
	Cold                bool
	UnstableReason      string
	LastCacheActivityAt int64
	StoredPrefixHash    string
	PrefixHash          string
	PromptCacheKey      string
	Breakpoints         BreakpointPolicy
	BaseBlocks          []Block
	PrefixBlocks        []Block
	BaseTokens          int
	PrefixTokens        int
	ProfileKind         ProfileKind
	Surface             string
	ScopeID             string
	Rules               RenderRules
}

// Engine is the per-space scroll engine contract consumed by replies and previews.
type Engine interface {
	Pull(ctx context.Context, source PromptSource, req PullRequest) (Payload, error)
	Preview(ctx context.Context, source PromptSource, req PullRequest) (Payload, error)
	// WarmSnapshot reports one entry's cache state and predicted prefix
	// without mutating the engine.
	WarmSnapshot(ctx context.Context, source PromptSource, req PullRequest) (WarmSnapshot, error)
	// TouchCacheWarm refreshes the cache activity clocks of an entry whose
	// prefix hash still matches.
	TouchCacheWarm(key EntryKey, expectedPrefixHash string, now int64) bool
	// MarkCacheCold clears the response chain and marks an entry for the next
	// pull's normal rebuild.
	MarkCacheCold(key EntryKey, expectedPrefixHash string, now int64) bool
	ApplyChange(ctx context.Context, change Change)
	ForgetChat(chatID string)
	EntryCount() int
	RecordResponse(key EntryKey, responseID string)
}

// ShareDraftRequest is POST /scroll/shares.
type ShareDraftRequest struct {
	MCW                int          `json:"mcw"`
	Mode               string       `json:"mode,omitempty"`
	Preset             string       `json:"preset,omitempty"`
	Shares             BudgetShares `json:"shares,omitempty"`
	CompressionProfile string       `json:"compression_profile,omitempty"`
	COT                *bool        `json:"cot,omitempty"`
}

// ShareDraftResponse is the stateless share calculation result.
type ShareDraftResponse struct {
	MCW      int           `json:"mcw"`
	Mode     string        `json:"mode"`
	Preset   string        `json:"preset"`
	Targets  BudgetTargets `json:"targets"`
	Warnings []string      `json:"warnings,omitempty"`
}

// PlanBudget computes the token budget targets from MCW and scroll config.
// It is the single budget-planning entry point shared by engine and previews.
// The implementation lives in budget.go (P2).
