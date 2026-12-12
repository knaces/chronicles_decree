package scroll

import (
	"strings"

	"chronicles-decree/server/src/promptscope"
)

// Section names the payload block group. Static → scroll → volatile
// order in the block array IS the prompt order (spec §3, KV-cache
// sensitive: do not reorder).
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
	// SourceUserPostSupplement is a promptbook entry placed at the volatile
	// tail; Scope selects the generation surfaces it applies to.
	SourceUserPostSupplement Source = "user-post-supplement"
	SourceLorebookBaked      Source = "lorebook-baked"
	SourceLorebookAppend     Source = "lorebook-append"
	SourceLorebookTransient  Source = "lorebook-transient"
	SourcePartyCast          Source = "party-cast"
	SourceSummaryHead        Source = "summary-head"
	SourceDynamicNote        Source = "dynamic-note"
	// SourceActionWriter is the model-facing instruction for an enabled
	// action block (the <db> command block today).
	SourceActionWriter Source = "action-writer"
	// SourceFinalInstruction is the configurable final system instruction
	// of the main scene reply (default: the <preplan> COT anchor).
	SourceFinalInstruction Source = "final-instruction"
	// SourceGrouping is a paired-delimiter block wrapping a core prompt
	// group (see instruct_grouping in defaults). Name is the group.
	SourceGrouping Source = "grouping"

	// Synthetic tail blocks assembled by the universe response builder.
	SourcePartyReaction  Source = "party-reaction"
	SourceUniversePrompt Source = "universe-prompt"
	SourceCharacterInfo  Source = "character-info"
	SourceDeferredParty  Source = "deferred-party"
	SourceTransientTurn  Source = "transient-turn"
	// SourcePartyPrompt is a party reaction prompt block (pre, post, or the
	// generation directive). It never appears in the Scroll itself; the
	// party builder uses the block shape so party prompts share the one
	// block→message pipeline.
	SourcePartyPrompt Source = "party-prompt"
	// SourceImagePrompt is a block of the image-textgen profile (pre, style,
	// scenario, or focus). It never appears in the chat Scroll.
	SourceImagePrompt Source = "image-prompt"
)

// Block is one structured payload unit. Metadata (turn id, tokens,
// attribution) rides alongside the text so callers can render,
// debug, or invalidate precisely. Flattening is cheap: see Flatten().
type Block struct {
	Section Section `json:"section"`
	Source  Source  `json:"source"`
	// Name is the instruction set / scenario name; empty for turns.
	Name string `json:"name,omitempty"`
	// Role is the chatlog role for turns ("system" for text blocks).
	Role string `json:"role,omitempty"`
	// TurnID is 0 for non-turn blocks.
	TurnID int64 `json:"turn_id,omitempty"`
	// Member is the party attribution passthrough (nil = internal).
	Member *int64 `json:"member,omitempty"`
	// Tokens is the block's token count (session tokenizer).
	Tokens int `json:"tokens"`
	// Compressed reports that this turn block used chatlog.compressed_text
	// instead of the raw text (middle buffer only).
	Compressed bool `json:"compressed,omitempty"`
	// Scope records the source instruction's generation surfaces
	// (user/party/universe) for diagnostics. Contributions are already
	// filtered by the engine; empty means every surface.
	Scope promptscope.Set `json:"scope,omitempty"`
	// Text is the block payload.
	Text string `json:"text"`
}

// Payload is the stitched context window: blocks in prompt order plus
// the window budget metadata the UI uses for the context meter.
type Payload struct {
	// Kind names the request shape. Empty normalizes to scene; a specialized
	// shape always names its profile kind.
	Kind   ProfileKind `json:"kind,omitempty"`
	Blocks []Block     `json:"blocks"`
	// Main holds the resolved main block(s) (the newest message) that the
	// request carries after history. The engine keeps them out of Blocks so a
	// profile builder can place its own seam exactly once; they are never part
	// of the prefix hash.
	Main []Block `json:"main,omitempty"`
	// PrefixHash is the exact stable prefix the provider cache key and any
	// response-id reuse are gated on. Empty disables response-id reuse.
	PrefixHash  string `json:"prefix_hash,omitempty"`
	TotalTokens int    `json:"total_tokens"`
	// MaxWindow is the effective envelope (MCW: chat context max or
	// connection context_size, default 48k).
	MaxWindow int `json:"max_window"`
	// Budget is the planner snapshot (hard blocks, AT, targets, used,
	// warnings). The UI must read this instead of recomputing.
	Budget *BudgetReport `json:"budget,omitempty"`
	// Warnings are the non-fatal budget notices (also copied into
	// Budget.Warnings for convenience).
	Warnings []string `json:"warnings,omitempty"`
	// LoreBakedTokens / LoreBudget / LoreDropped / LoreWarning describe the
	// consolidated baked-reference block. LoreBudget is the ceiling; the
	// actual usage is Budget.Hard.Lore.
	LoreBakedTokens int      `json:"lore_baked_tokens,omitempty"`
	LoreBudget      int      `json:"lore_budget,omitempty"`
	LoreDropped     []string `json:"lore_dropped,omitempty"`
	LoreWarning     string   `json:"lore_warning,omitempty"`
	// RebuildTurns is RB; TurnsSinceRebuild counts logical turns since
	// the last checkpoint.
	RebuildTurns      int `json:"rebuild_turns"`
	TurnsSinceRebuild int `json:"turns_since_rebuild"`
	// PromptCacheKey / PreviousResponseID are the provider cache hints
	// derived for this chat+identity entry (empty when disabled).
	PromptCacheKey     string `json:"prompt_cache_key,omitempty"`
	PreviousResponseID string `json:"previous_response_id,omitempty"`
	// MainKey is the newest-message identity that gates PreviousResponseID.
	// It is never part of PrefixHash.
	MainKey string `json:"main_key,omitempty"`
}

// Flatten joins every block's text with blank lines. Convenience for
// transports that take one string; the structured form is canonical.
func (p Payload) Flatten() string {
	var b strings.Builder
	for i, blk := range p.Blocks {
		if blk.Text == "" {
			continue
		}
		if i > 0 && b.Len() > 0 {
			b.WriteString("\n\n")
		}
		b.WriteString(blk.Text)
	}
	return b.String()
}
