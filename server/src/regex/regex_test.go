package regex_test

import (
	"testing"

	"chronicles-decree/server/src/regex"
)

func boolPtr(v bool) *bool { return &v }

// TestCompileApplyOrder pins ordering, both-direction rules and
// disabled rules.
func TestCompileApplyOrder(t *testing.T) {
	t.Parallel()
	engine, errs := regex.Compile([]regex.Rule{
		{Name: "first", Find: "a", Replace: "b", Direction: "both"},
		{Name: "second", Find: "b", Replace: "c", Direction: "inbound"},
		{Name: "off", Find: "c", Replace: "x", Enabled: boolPtr(false)},
		{Name: "out", Find: "c", Replace: "d", Direction: "outbound"},
	})
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	if engine.Len() != 3 {
		t.Fatalf("len = %d, want 3", engine.Len())
	}
	// Inbound: a -> b (first), then b -> c (second); disabled/outbound skipped.
	if got := engine.Apply("abc", regex.InboundUniverseToUser); got != "ccc" {
		t.Fatalf("inbound = %q, want ccc", got)
	}
	// Outbound: a -> b (first runs), inbound second skipped, c -> d.
	if got := engine.Apply("abc", regex.OutboundUser); got != "bbd" {
		t.Fatalf("outbound = %q, want bbd", got)
	}
}

// TestDirectionsSelectChannels pins explicit per-flow direction sets and the
// legacy inbound/outbound expansion.
func TestDirectionsSelectChannels(t *testing.T) {
	t.Parallel()
	engine, errs := regex.Compile([]regex.Rule{
		{Name: "party", Find: "x", Replace: "y", Directions: []string{regex.OutboundParty}},
		{Name: "legacy", Find: "z", Replace: "w", Direction: regex.DirectionInbound},
	})
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	if got := engine.Apply("x", regex.OutboundUser); got != "x" {
		t.Fatalf("outbound user = %q", got)
	}
	if got := engine.Apply("x", regex.OutboundParty); got != "y" {
		t.Fatalf("outbound party = %q", got)
	}
	if got := engine.Apply("z", regex.InboundParty); got != "w" {
		t.Fatalf("legacy inbound on party = %q", got)
	}
	if got := engine.Apply("z", regex.OutboundUniverseToParty); got != "z" {
		t.Fatalf("legacy inbound on outbound = %q", got)
	}
}

// TestFlagsAndCaptures pins inline flags and $1 replacement.
func TestFlagsAndCaptures(t *testing.T) {
	t.Parallel()
	engine, errs := regex.Compile([]regex.Rule{{
		Name: "caps", Find: "(hello) (world)", Replace: "$2 $1", Flags: "i",
	}})
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	if got := engine.Apply("HELLO World", regex.InboundUniverseToUser); got != "World HELLO" {
		t.Fatalf("apply = %q", got)
	}
}

// TestUserMacroExpansion pins {{user}} in find/replace.
func TestUserMacroExpansion(t *testing.T) {
	t.Parallel()
	engine, errs := regex.CompileUser([]regex.Rule{{
		Name: "user", Find: "{{user}}", Replace: "{{user}}_hero",
	}}, "Knace")
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	if got := engine.Apply("hi Knace", regex.OutboundUser); got != "hi Knace_hero" {
		t.Fatalf("apply = %q", got)
	}
}

// TestSelfMacroExpansion pins {{self}} in card rules.
func TestSelfMacroExpansion(t *testing.T) {
	t.Parallel()
	engine, errs := regex.CompileMacros([]regex.Rule{{
		Name: "self", Find: "The Lantern Room", Replace: "{{self}}",
	}}, "User", "Tavern")
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	if got := engine.Apply("Welcome to The Lantern Room", regex.OutboundUser); got != "Welcome to Tavern" {
		t.Fatalf("apply = %q", got)
	}
}

// TestScopeAndHistoryAge pins prompt/history scope and the older_than window.
func TestScopeAndHistoryAge(t *testing.T) {
	t.Parallel()
	engine, errs := regex.Compile([]regex.Rule{
		{Name: "history", Find: "<setup>.*?</setup>", Replace: "", Flags: "s", Direction: "inbound", Scope: regex.ScopeHistory},
		{Name: "old", Find: "OLD", Replace: "", Direction: "inbound", Scope: regex.ScopeHistory, OlderThan: 2},
		{Name: "prompt", Find: "PROMPT", Replace: "instructions", Direction: "inbound", Scope: regex.ScopePrompt},
	})
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	if got := engine.ApplyBlock("<setup>hidden</setup>hello", regex.InboundUniverseToUser, "history", 0); got != "hello" {
		t.Fatalf("history = %q", got)
	}
	if got := engine.ApplyBlock("<setup>hidden</setup>hello", regex.InboundUniverseToUser, "prompt", 0); got != "<setup>hidden</setup>hello" {
		t.Fatalf("prompt scope leaked = %q", got)
	}
	if got := engine.ApplyBlock("PROMPT", regex.InboundUniverseToUser, "prompt", 0); got != "instructions" {
		t.Fatalf("prompt rule = %q", got)
	}
	if got := engine.ApplyBlock("OLD", regex.InboundUniverseToUser, "history", 1); got != "OLD" {
		t.Fatalf("young history changed = %q", got)
	}
	if got := engine.ApplyBlock("OLD", regex.InboundUniverseToUser, "history", 2); got != "" {
		t.Fatalf("old history = %q", got)
	}
	// Outbound only sees unscoped rules.
	if got := engine.Apply("<setup>hidden</setup>", regex.OutboundUser); got != "<setup>hidden</setup>" {
		t.Fatalf("outbound scope leak = %q", got)
	}
}

// TestCommandExpansion pins the command half of a rule: each match expands
// $1..$n, the replace still applies, and inbound scans do not change text.
func TestCommandExpansion(t *testing.T) {
	t.Parallel()
	engine, errs := regex.Compile([]regex.Rule{
		{
			Name: "image_tag", Find: `<image>(.*?)</image>`, Replace: "",
			Flags: "s", Directions: []string{regex.OutboundUser},
			Command: "/image raw $1",
		},
		{
			Name: "prompt-only", Find: `PROMPT`, Replace: "",
			Directions: []string{regex.InboundUniverseToUser}, Scope: regex.ScopeHistory,
			Command: "image raw $0",
		},
	})
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	text, commands := engine.ApplyOutbound("before <image>red fox</image> after <image>blue fox</image>", regex.OutboundUser)
	if text != "before  after " {
		t.Fatalf("visible text = %q", text)
	}
	if len(commands) != 2 || commands[0].Text != "/image raw red fox" || commands[1].Text != "/image raw blue fox" {
		t.Fatalf("commands = %+v", commands)
	}
	if commands[0].Rule != "image_tag" || commands[0].Match != "<image>red fox</image>" {
		t.Fatalf("command metadata = %+v", commands[0])
	}

	inbound := engine.Commands("PROMPT", regex.InboundUniverseToUser, regex.ScopeHistory, 0)
	if len(inbound) != 1 || inbound[0].Text != "image raw PROMPT" {
		t.Fatalf("inbound commands = %+v", inbound)
	}
	if got := engine.ApplyBlock("PROMPT", regex.InboundUniverseToUser, regex.ScopeHistory, 0); got != "" {
		t.Fatalf("inbound replace = %q", got)
	}
}

// TestInvalidRulesSkipped pins tolerance: bad patterns are reported and
// never applied.
func TestInvalidRulesSkipped(t *testing.T) {
	t.Parallel()
	engine, errs := regex.Compile([]regex.Rule{
		{Name: "bad", Find: "[", Replace: "x"},
		{Name: "empty", Find: "  ", Replace: "x"},
		{Name: "direction", Find: "a", Replace: "b", Direction: "sideways"},
		{Name: "directions", Find: "a", Replace: "b", Directions: []string{"outbound_user", "sideways"}},
		{Name: "scope", Find: "a", Replace: "b", Scope: "sideways"},
		{Name: "age", Find: "a", Replace: "b", OlderThan: -1},
		{Name: "ageScope", Find: "a", Replace: "b", OlderThan: 1},
		{Name: "ok", Find: "a", Replace: "b"},
	})
	if len(errs) != 7 {
		t.Fatalf("errs = %d, want 7 (%v)", len(errs), errs)
	}
	if engine.Len() != 1 {
		t.Fatalf("len = %d, want 1", engine.Len())
	}
	if got := engine.Apply("a", regex.OutboundUser); got != "b" {
		t.Fatalf("apply = %q", got)
	}
}
