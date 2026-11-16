package scroll

import "strings"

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
	SourceScenarioInstruction     Source = "scenario-instruction"
	SourceChatTurn                Source = "chat-turn"
	SourceCardPostInstruction     Source = "card-post-instruction"
	SourceScenarioPostInstruction Source = "scenario-post-instruction"
	SourceChatDefine              Source = "chat-define"
	SourceUserSupplement          Source = "user-supplement"
	SourceLorebookBaked           Source = "lorebook-baked"
	SourceLorebookAppend          Source = "lorebook-append"
	SourceLorebookTransient       Source = "lorebook-transient"
	SourcePartyCast               Source = "party-cast"
	SourceSummaryHead             Source = "summary-head"
	SourceDynamicNote             Source = "dynamic-note"
	SourceState                   Source = "state"

	// Synthetic tail blocks assembled by the universe response builder.
	SourcePartyReaction  Source = "party-reaction"
	SourceUniversePrompt Source = "universe-prompt"
	SourceCharacterInfo  Source = "character-info"
	SourceDeferredParty  Source = "deferred-party"
	SourceTransientTurn  Source = "transient-turn"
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
	// Text is the block payload.
	Text string `json:"text"`
}

// Payload is the stitched context window: blocks in prompt order plus
// the window budget metadata the UI uses for the context meter.
type Payload struct {
	Blocks      []Block `json:"blocks"`
	TotalTokens int     `json:"total_tokens"`
	// MaxWindow is the effective envelope (connection context_size or
	// the default 40k).
	MaxWindow int `json:"max_window"`
	// RebuildTurns is RB; TurnsSinceRebuild counts logical turns since
	// the last checkpoint.
	RebuildTurns      int `json:"rebuild_turns"`
	TurnsSinceRebuild int `json:"turns_since_rebuild"`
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
