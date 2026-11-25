package prompt_test

import (
	"strings"
	"testing"

	"chronicles-decree/server/src/chat/prompt"
	"chronicles-decree/server/src/regex"
	"chronicles-decree/server/src/scroll"
)

func member(id int64) *int64 { return &id }
func intPtr(v int) *int      { return &v }

// The action-writer block is an instruction tail, not lore: instruction-scoped
// request rules must be able to patch it.
func TestBlockGroupActionWriterIsInstruction(t *testing.T) {
	t.Parallel()
	if got := prompt.BlockGroup(scroll.SourceActionWriter); got != regex.GroupInstruction {
		t.Fatalf("action writer group = %q, want %q", got, regex.GroupInstruction)
	}
	if got := prompt.BlockGroup(scroll.SourceLorebookAppend); got != regex.GroupLore {
		t.Fatalf("lore append group = %q, want %q", got, regex.GroupLore)
	}
}

func inbound(t *testing.T, rules ...regex.Rule) *regex.Engine {
	t.Helper()
	engine, errs := regex.CompileUser(rules, "User")
	if len(errs) > 0 {
		t.Fatalf("compile: %v", errs)
	}
	return engine
}

// TestMessagesTransforms pins the single block→message contract: macro
// expansion, inbound regex, role clamp, same-role merge, and empty drops.
func TestMessagesTransforms(t *testing.T) {
	blocks := []scroll.Block{
		{Source: scroll.SourceCardInstruction, Role: "system", Text: "alpha {{user}}"},
		{Source: scroll.SourceChatDefine, Role: "system", Text: "beta"},
		{Source: scroll.SourceChatTurn, Role: "user", Text: "hello"},
		{Source: scroll.SourceChatTurn, Role: "user", Text: "   "},
		{Source: scroll.SourceChatTurn, Role: "assistant", Text: "hi"},
		{Source: scroll.SourceActionWriter, Role: "tool", Text: "gamma"},
	}
	msgs := prompt.Messages(blocks, prompt.Rules{
		User:  "Knace",
		Regex: inbound(t, regex.Rule{Name: "a2A", Find: "alpha", Replace: "ALPHA", Targets: []string{regex.TargetUserMessage}, Instruction: true}),
	})
	if len(msgs) != 4 {
		t.Fatalf("messages = %d, want 4: %+v", len(msgs), msgs)
	}
	if msgs[0].Role != "system" || msgs[0].Content != "ALPHA Knace\n\nbeta" {
		t.Fatalf("system merge/macro = %+v", msgs[0])
	}
	if msgs[1].Role != "user" || msgs[1].Content != "hello" {
		t.Fatalf("user = %+v", msgs[1])
	}
	if msgs[2].Role != "assistant" || msgs[2].Content != "hi" {
		t.Fatalf("assistant = %+v", msgs[2])
	}
	if msgs[3].Role != "system" || msgs[3].Content != "gamma" {
		t.Fatalf("role clamp = %+v", msgs[3])
	}
}

// TestMessagesHistoryScope pins card-style history rules: a setup block is
// stripped from the prompt, prompt-scoped rules do not touch history, and
// older_than only affects history older than its window.
func TestMessagesHistoryScope(t *testing.T) {
	t.Parallel()
	engine := inbound(t,
		regex.Rule{Name: "setup", Find: "<setup>[\\s\\S]*?</setup>", Replace: "", Flags: "s", Targets: []string{regex.TargetUserMessage}, History: true},
		regex.Rule{Name: "old", Find: "OLD", Replace: "", Targets: []string{regex.TargetUserMessage}, History: true, OlderThan: intPtr(1)},
	)
	blocks := []scroll.Block{
		{Source: scroll.SourceCardInstruction, Role: "system", Text: "PROMPT <setup>keep</setup>"},
		{Source: scroll.SourceChatTurn, Role: "assistant", Text: "<setup>hidden</setup>"},
		{Source: scroll.SourceChatTurn, Role: "user", Text: "OLD"},
		{Source: scroll.SourceChatTurn, Role: "assistant", Text: "keep"},
		{Source: scroll.SourceChatTurn, Role: "user", Text: "keep newest"},
	}
	msgs := prompt.Messages(blocks, prompt.Rules{User: "User", Regex: engine})
	if len(msgs) != 3 {
		t.Fatalf("messages = %d, want 3: %+v", len(msgs), msgs)
	}
	if msgs[0].Content != "PROMPT <setup>keep</setup>" {
		t.Fatalf("prompt scope leaked into history rules: %q", msgs[0].Content)
	}
	if msgs[1].Content != "keep" || msgs[2].Content != "keep newest" {
		t.Fatalf("older_than window = %+v", msgs)
	}
}

// TestMessagesRequestTarget pins target selection: a party-generation rule
// stays out of the user request and applies only when that target is used.
func TestMessagesRequestTarget(t *testing.T) {
	t.Parallel()
	engine := inbound(t, regex.Rule{
		Name: "party", Find: "PARTY", Replace: "party",
		Targets: []string{regex.TargetPartyGenerationRequest}, History: true,
	})
	blocks := []scroll.Block{
		{Source: scroll.SourceChatTurn, Role: "user", Text: "PARTY"},
	}
	msgs := prompt.Messages(blocks, prompt.Rules{User: "User", Regex: engine})
	if len(msgs) != 1 || msgs[0].Content != "PARTY" {
		t.Fatalf("user target = %+v", msgs)
	}
	msgs = prompt.Messages(blocks, prompt.Rules{
		User: "User", Regex: engine, Target: regex.TargetPartyGenerationRequest,
	})
	if len(msgs) != 1 || msgs[0].Content != "party" {
		t.Fatalf("party target = %+v", msgs)
	}
}

// TestMessagesPartyWrap pins the configurable message wrap: {{self}} names
// the post owner, and an empty wrap keeps the historical speaker tag.
func TestMessagesPartyWrap(t *testing.T) {
	t.Parallel()
	blocks := []scroll.Block{
		{Source: scroll.SourceChatTurn, Role: "assistant", Member: member(2), Text: "old line"},
	}
	msgs := prompt.Messages(blocks, prompt.Rules{
		Names:       map[int64]string{1: "Knace", 2: "Mira"},
		PartyPrefix: "### {{self}}",
		PartySuffix: "--- {{self}}",
	})
	if len(msgs) != 1 || msgs[0].Content != "### Mira\nold line\n--- Mira" {
		t.Fatalf("wrapped = %+v", msgs)
	}

	msgs = prompt.Messages(blocks, prompt.Rules{
		Names: map[int64]string{1: "Knace", 2: "Mira"},
	})
	if len(msgs) != 1 || msgs[0].Content != "Mira: old line" {
		t.Fatalf("speaker tag = %+v", msgs)
	}
}

// TestMessagesRosterMacros pins {{allparty}}/{{allnotuser}}: both expand
// when a roster is supplied, and {{party}} is not a global macro.
func TestMessagesRosterMacros(t *testing.T) {
	blocks := []scroll.Block{
		{Source: scroll.SourceCardInstruction, Role: "system", Text: "with {{allparty}} except {{allnotuser}}; {{party}}"},
	}
	msgs := prompt.Messages(blocks, prompt.Rules{
		User:          "Knace",
		Roster:        []string{"Knace", "Mira", "Jax"},
		RosterHasUser: true,
	})
	if len(msgs) != 1 || msgs[0].Content != "with Knace, Mira, Jax except Mira, Jax; {{party}}" {
		t.Fatalf("roster macros = %+v", msgs)
	}
	// No roster: tokens stay literal.
	msgs = prompt.Messages(blocks, prompt.Rules{User: "Knace"})
	if len(msgs) != 1 || !strings.Contains(msgs[0].Content, "{{allparty}}") ||
		!strings.Contains(msgs[0].Content, "{{allnotuser}}") {
		t.Fatalf("literal without roster = %+v", msgs)
	}
}

// TestMessagesUniverseMacro pins {{universe}} expansion and the literal
// fallback when no universe is active.
func TestMessagesUniverseMacro(t *testing.T) {
	blocks := []scroll.Block{{Role: "system", Text: "in {{universe}}"}}
	msgs := prompt.Messages(blocks, prompt.Rules{Universe: "LIES"})
	if len(msgs) != 1 || msgs[0].Content != "in LIES" {
		t.Fatalf("universe = %+v", msgs)
	}
	msgs = prompt.Messages(blocks, prompt.Rules{})
	if len(msgs) != 1 || msgs[0].Content != "in {{universe}}" {
		t.Fatalf("literal = %+v", msgs)
	}
}

// TestMessagesSkipsResponseRules pins section handling: from-provider rules
// never touch request text.
func TestMessagesSkipsResponseRules(t *testing.T) {
	blocks := []scroll.Block{{Role: "system", Text: "keep"}}
	msgs := prompt.Messages(blocks, prompt.Rules{
		Regex: inbound(t, regex.Rule{Name: "out", Find: "keep", Replace: "changed", Targets: []string{regex.TargetToUserResponse}}),
	})
	if msgs[0].Content != "keep" {
		t.Fatalf("response rule leaked into request: %+v", msgs[0])
	}
}

// TestMessagesSpeakerTags pins the tag threshold (>1 named member) and
// historical-speaker attribution.
func TestMessagesSpeakerTags(t *testing.T) {
	blocks := []scroll.Block{
		{Source: scroll.SourceChatTurn, Role: "assistant", Member: member(2), Text: "old line"},
	}
	two := prompt.Messages(blocks, prompt.Rules{Names: map[int64]string{1: "Mira", 2: "Jax"}})
	if two[0].Content != "Jax: old line" {
		t.Fatalf("tag = %q", two[0].Content)
	}
	one := prompt.Messages(blocks, prompt.Rules{Names: map[int64]string{2: "Jax"}})
	if one[0].Content != "old line" {
		t.Fatalf("single-member chat should not tag: %q", one[0].Content)
	}
	missing := prompt.Messages(blocks, prompt.Rules{Names: map[int64]string{1: "Mira", 9: "Nyx"}})
	if missing[0].Content != "old line" {
		t.Fatalf("unknown member id should not tag: %q", missing[0].Content)
	}
}

// TestMessagesFinalRole pins the configurable final-message role, including
// the merge when the rewrite makes two messages adjacent.
func TestMessagesFinalRole(t *testing.T) {
	blocks := []scroll.Block{
		{Source: scroll.SourceChatTurn, Role: "user", Text: "prompt"},
		{Source: scroll.SourceActionWriter, Role: "system", Text: "rule"},
		{Source: scroll.SourceUniversePrompt, Role: "user", Text: "instruct"},
	}
	msgs := prompt.Messages(blocks, prompt.Rules{FinalRole: "system"})
	if len(msgs) != 2 {
		t.Fatalf("messages = %d, want merged 2: %+v", len(msgs), msgs)
	}
	if msgs[1].Role != "system" || !strings.HasSuffix(msgs[1].Content, "rule\n\ninstruct") {
		t.Fatalf("final role/merge = %+v", msgs[1])
	}
	// Default keeps the block's own role.
	def := prompt.Messages(blocks, prompt.Rules{})
	if def[len(def)-1].Role != "user" {
		t.Fatalf("default final role = %+v", def[len(def)-1])
	}
}

// TestMessagesFinalRoleLeavesChatTurn pins that the user's current prompt is
// never converted: only trailing instruction blocks move.
func TestMessagesFinalRoleLeavesChatTurn(t *testing.T) {
	blocks := []scroll.Block{
		{Source: scroll.SourceChatTurn, Role: "user", Text: "current prompt"},
	}
	msgs := prompt.Messages(blocks, prompt.Rules{FinalRole: "system"})
	if len(msgs) != 1 || msgs[0].Role != "user" {
		t.Fatalf("chat turn was rewritten: %+v", msgs)
	}
}

func block(tokens int, source scroll.Source, text string) scroll.Block {
	return scroll.Block{Section: scroll.SectionVolatile, Source: source, Role: "user", Tokens: tokens, Text: text}
}

// TestBudgetUnderWindow pins that a fitting prompt is untouched.
func TestBudgetUnderWindow(t *testing.T) {
	blocks := []scroll.Block{
		block(10, scroll.SourceCardInstruction, "prefix"),
		block(10, scroll.SourceChatTurn, "turn"),
		block(5, scroll.SourceUniversePrompt, "tail"),
	}
	kept, info := prompt.Budget(blocks, 1, 100, nil)
	if len(kept) != 3 || info.Total != 25 || info.TailTokens != 15 || info.Trimmed != 0 || info.Over {
		t.Fatalf("kept=%d info=%+v", len(kept), info)
	}
}

// TestBudgetTrimsOldestHistory pins the trim policy: old volatile turns go
// first, the cached prefix and instruction tail are protected.
func TestBudgetTrimsOldestHistory(t *testing.T) {
	blocks := []scroll.Block{
		block(10, scroll.SourceCardInstruction, "prefix"),
		block(40, scroll.SourceSummaryHead, "summary"),
		block(40, scroll.SourceChatTurn, "turn-1"),
		block(40, scroll.SourceChatTurn, "turn-2"),
		block(10, scroll.SourceUniversePrompt, "tail"),
	}
	kept, info := prompt.Budget(blocks, 1, 100, nil)
	if info.Trimmed != 1 {
		t.Fatalf("trimmed = %d, want 1 (info=%+v)", info.Trimmed, info)
	}
	if kept[0].Source != scroll.SourceCardInstruction || kept[len(kept)-1].Source != scroll.SourceUniversePrompt {
		t.Fatalf("prefix or tail dropped: %+v", kept)
	}
	for _, b := range kept {
		if b.Text == "turn-1" {
			t.Fatalf("oldest turn survived: %+v", kept)
		}
	}
	if info.Total != 100 || info.TailTokens != 90 {
		t.Fatalf("info = %+v", info)
	}
}

// TestBudgetNeverTrimsInstructions pins Over when only protected blocks
// remain: the caller learns about it instead of losing a directive.
func TestBudgetNeverTrimsInstructions(t *testing.T) {
	blocks := []scroll.Block{
		block(10, scroll.SourceCardInstruction, "prefix"),
		block(200, scroll.SourcePartyPrompt, "directive"),
	}
	kept, info := prompt.Budget(blocks, 1, 100, nil)
	if len(kept) != 2 || !info.Over || info.Trimmed != 0 {
		t.Fatalf("kept=%d info=%+v", len(kept), info)
	}
}

// TestBudgetKeepsNewestTurn pins the one hard rule: the current user prompt
// is never trimmed, so the model cannot receive an empty scene.
func TestBudgetKeepsNewestTurn(t *testing.T) {
	blocks := []scroll.Block{
		block(10, scroll.SourceCardInstruction, "prefix"),
		block(80, scroll.SourceChatTurn, "old"),
		block(80, scroll.SourceChatTurn, "current prompt"),
	}
	kept, info := prompt.Budget(blocks, 1, 50, nil)
	if info.Trimmed != 1 || len(kept) != 2 {
		t.Fatalf("kept=%d info=%+v", len(kept), info)
	}
	if kept[len(kept)-1].Text != "current prompt" {
		t.Fatalf("newest turn dropped: %+v", kept)
	}
	if !info.Over {
		t.Fatalf("over should be reported: %+v", info)
	}
}

// TestBudgetUsesCounterForSyntheticBlocks pins the token fallback: blocks
// without Tokens are estimated with the connection counter.
func TestBudgetUsesCounterForSyntheticBlocks(t *testing.T) {
	blocks := []scroll.Block{
		block(0, scroll.SourceUniversePrompt, "abcdef"),
		block(0, scroll.SourceChatTurn, "abcdef"),
		block(0, scroll.SourceChatTurn, "ghijkl"),
	}
	count := func(string) int { return 3 }
	_, info := prompt.Budget(blocks, 1, 5, count)
	if info.Total != 6 || info.Trimmed != 1 || !info.Over {
		t.Fatalf("info = %+v", info)
	}
}
