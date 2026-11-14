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
	if got := engine.Apply("abc", regex.DirectionInbound); got != "ccc" {
		t.Fatalf("inbound = %q, want ccc", got)
	}
	// Outbound: a -> b (first runs), inbound second skipped, c -> d.
	if got := engine.Apply("abc", regex.DirectionOutbound); got != "bbd" {
		t.Fatalf("outbound = %q, want bbd", got)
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
	if got := engine.Apply("HELLO World", regex.DirectionInbound); got != "World HELLO" {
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
	if got := engine.Apply("hi Knace", regex.DirectionBoth); got != "hi Knace_hero" {
		t.Fatalf("apply = %q", got)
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
		{Name: "ok", Find: "a", Replace: "b"},
	})
	if len(errs) != 3 {
		t.Fatalf("errs = %d, want 3 (%v)", len(errs), errs)
	}
	if engine.Len() != 1 {
		t.Fatalf("len = %d, want 1", engine.Len())
	}
	if got := engine.Apply("a", regex.DirectionBoth); got != "b" {
		t.Fatalf("apply = %q", got)
	}
}
