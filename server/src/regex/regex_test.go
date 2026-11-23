package regex_test

import (
	"testing"

	"chronicles-decree/server/src/regex"
)

func boolPtr(v bool) *bool { return &v }
func intPtr(v int) *int    { return &v }

// TestApplySectionsAndOrder pins that request rules only touch request text,
// response rules only touch generated text, and order is preserved per
// section.
func TestApplySectionsAndOrder(t *testing.T) {
	t.Parallel()
	engine, errs := regex.Compile([]regex.Rule{
		{Name: "first", Find: "a", Replace: "b", Targets: []string{regex.TargetUserMessage}, Instruction: true},
		{Name: "second", Find: "b", Replace: "c", Targets: []string{regex.TargetUserMessage}, Instruction: true},
		{Name: "off", Find: "c", Replace: "x", Enabled: boolPtr(false), Targets: []string{regex.TargetUserMessage}, Instruction: true},
		{Name: "response", Find: "c", Replace: "d", Targets: []string{regex.TargetToUserResponse}},
	})
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	if engine.Len() != 3 {
		t.Fatalf("len = %d, want 3", engine.Len())
	}
	if got := engine.ApplyRequest("abc", regex.TargetUserMessage, regex.GroupInstruction, 0); got != "ccc" {
		t.Fatalf("request = %q, want ccc", got)
	}
	if got, _ := engine.ApplyResponse("abc", regex.TargetToUserResponse); got != "abd" {
		t.Fatalf("response = %q, want abd", got)
	}
}

// TestTargetsSelectMessages pins per-target routing.
func TestTargetsSelectMessages(t *testing.T) {
	t.Parallel()
	engine, errs := regex.Compile([]regex.Rule{
		{Name: "party", Find: "x", Replace: "y", Targets: []string{regex.TargetToPartyResponse}},
		{Name: "generation", Find: "x", Replace: "z", Targets: []string{regex.TargetToPartyGeneration}},
	})
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	if got, _ := engine.ApplyResponse("x", regex.TargetToUserResponse); got != "x" {
		t.Fatalf("user response = %q", got)
	}
	if got, _ := engine.ApplyResponse("x", regex.TargetToPartyResponse); got != "y" {
		t.Fatalf("party response = %q", got)
	}
	if got, _ := engine.ApplyResponse("x", regex.TargetToPartyGeneration); got != "z" {
		t.Fatalf("party generation = %q", got)
	}
}

// TestFlagsAndCaptures pins inline flags, $1 replacement, and macro expansion.
func TestFlagsAndCaptures(t *testing.T) {
	t.Parallel()
	engine, errs := regex.CompileMacros([]regex.Rule{{
		Name: "caps", Find: "(hello) (world)", Replace: "$2 $1", Flags: "i",
		Targets: []string{regex.TargetToUserResponse},
	}}, "Knace", "Tavern")
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	if got, _ := engine.ApplyResponse("HELLO World", regex.TargetToUserResponse); got != "World HELLO" {
		t.Fatalf("apply = %q", got)
	}

	engine, errs = regex.CompileMacros([]regex.Rule{{
		Name: "self", Find: "The Lantern Room", Replace: "{{self}}",
		Targets: []string{regex.TargetToUserResponse},
	}}, "Knace", "Tavern")
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	if got, _ := engine.ApplyResponse("Welcome to The Lantern Room", regex.TargetToUserResponse); got != "Welcome to Tavern" {
		t.Fatalf("self = %q", got)
	}
}

// TestRequestGroupsAndHistory pins the block-group flags and the newest-first
// older_than cutoff (-1 all including the last reply, 0 minus the last reply,
// x older than turn x).
func TestRequestGroupsAndHistory(t *testing.T) {
	t.Parallel()
	engine, errs := regex.Compile([]regex.Rule{
		{Name: "instruction", Find: "I", Replace: "", Targets: []string{regex.TargetUserMessage}, Instruction: true},
		{Name: "lore", Find: "L", Replace: "", Targets: []string{regex.TargetUserMessage}, Lore: true},
		{Name: "scenario", Find: "S", Replace: "", Targets: []string{regex.TargetUserMessage}, Scenario: true},
		{Name: "allHistory", Find: "H", Replace: "", Targets: []string{regex.TargetUserMessage}, History: true},
		{Name: "notLast", Find: "N", Replace: "", Targets: []string{regex.TargetUserMessage}, History: true, OlderThan: intPtr(0)},
		{Name: "olderThan2", Find: "O", Replace: "", Targets: []string{regex.TargetUserMessage}, History: true, OlderThan: intPtr(2)},
	})
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	apply := func(text, group string, age int) string {
		return engine.ApplyRequest(text, regex.TargetUserMessage, group, age)
	}
	if got := apply("I L S H N O", regex.GroupInstruction, 0); got != " L S H N O" {
		t.Fatalf("instruction = %q", got)
	}
	if got := apply("I L S H N O", regex.GroupLore, 0); got != "I  S H N O" {
		t.Fatalf("lore = %q", got)
	}
	if got := apply("I L S H N O", regex.GroupScenario, 0); got != "I L  H N O" {
		t.Fatalf("scenario = %q", got)
	}
	// -1 default (allHistory) includes age 0; 0 excludes the last reply.
	if got := apply("H N O", regex.GroupHistory, 0); got != " N O" {
		t.Fatalf("history age 0 = %q", got)
	}
	if got := apply("H N O", regex.GroupHistory, 1); got != "  O" {
		t.Fatalf("history age 1 = %q", got)
	}
	// older_than=2 keeps only ages greater than 2.
	if got := apply("O", regex.GroupHistory, 2); got != "O" {
		t.Fatalf("history age 2 = %q", got)
	}
	if got := apply("O", regex.GroupHistory, 3); got != "" {
		t.Fatalf("history age 3 = %q", got)
	}
	// Another target never sees user_message rules.
	if got := engine.ApplyRequest("I", regex.TargetPartyMessage, regex.GroupInstruction, 0); got != "I" {
		t.Fatalf("wrong target = %q", got)
	}
}

// TestCommandsAndCaptureOnce pins command expansion, the replace, request
// command scanning, and first-match-only behavior.
func TestCommandsAndCaptureOnce(t *testing.T) {
	t.Parallel()
	engine, errs := regex.Compile([]regex.Rule{
		{
			Name: "image_tag", Find: `<image>(.*?)</image>`, Replace: "",
			Flags: "s", Targets: []string{regex.TargetToUserResponse},
			Command: "/image raw $1", CaptureOnce: true,
		},
		{
			Name: "prompt-only", Find: `PROMPT`, Replace: "",
			Targets: []string{regex.TargetUserMessage}, History: true,
			Command: "image raw $0",
		},
	})
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	text, commands := engine.ApplyResponse("before <image>red fox</image> after <image>blue fox</image>", regex.TargetToUserResponse)
	if text != "before  after <image>blue fox</image>" {
		t.Fatalf("visible text = %q", text)
	}
	if len(commands) != 1 || commands[0].Text != "/image raw red fox" {
		t.Fatalf("commands = %+v", commands)
	}
	if commands[0].Rule != "image_tag" || commands[0].Match != "<image>red fox</image>" {
		t.Fatalf("command metadata = %+v", commands[0])
	}

	requestCommands := engine.CommandsRequest("PROMPT", regex.TargetUserMessage, regex.GroupHistory, 0)
	if len(requestCommands) != 1 || requestCommands[0].Text != "image raw PROMPT" {
		t.Fatalf("request commands = %+v", requestCommands)
	}
	if got := engine.ApplyRequest("PROMPT", regex.TargetUserMessage, regex.GroupHistory, 0); got != "" {
		t.Fatalf("request replace = %q", got)
	}
}

// TestRuleSetMergeAndDisabled pins the stored shape, merge order, and the
// per-chat disabled ids.
func TestRuleSetMergeAndDisabled(t *testing.T) {
	t.Parallel()
	card := regex.RuleSet{ToProvider: []regex.Rule{{
		ID: "card-1", Name: "card", Find: "a", Replace: "b",
		Targets: []string{regex.TargetUserMessage}, Instruction: true,
	}}}
	profile := regex.RuleSet{FromProvider: []regex.Rule{{
		ID: "user-1", Name: "profile", Find: "c", Replace: "d",
		Targets: []string{regex.TargetToUserResponse},
	}}}
	merged := regex.Merge(card, profile)
	if merged.Len() != 2 {
		t.Fatalf("merged = %+v", merged)
	}
	engine, errs := regex.CompileSet(merged.WithoutDisabled([]string{"card-1"}), "User", "")
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	if got := engine.ApplyRequest("a", regex.TargetUserMessage, regex.GroupInstruction, 0); got != "a" {
		t.Fatalf("disabled rule applied = %q", got)
	}
	if got, _ := engine.ApplyResponse("c", regex.TargetToUserResponse); got != "d" {
		t.Fatalf("profile rule = %q", got)
	}
}

// TestInvalidRulesSkipped pins tolerance: bad patterns and invalid field
// combinations are reported and never applied.
func TestInvalidRulesSkipped(t *testing.T) {
	t.Parallel()
	engine, errs := regex.Compile([]regex.Rule{
		{Name: "bad", Find: "[", Replace: "x", Targets: []string{regex.TargetUserMessage}, Instruction: true},
		{Name: "empty", Find: "  ", Replace: "x", Targets: []string{regex.TargetUserMessage}, Instruction: true},
		{Name: "noTarget", Find: "a", Replace: "b"},
		{Name: "badTarget", Find: "a", Replace: "b", Targets: []string{"sideways"}},
		{Name: "mixed", Find: "a", Replace: "b", Targets: []string{regex.TargetUserMessage, regex.TargetToUserResponse}},
		{Name: "noGroups", Find: "a", Replace: "b", Targets: []string{regex.TargetUserMessage}},
		{Name: "groupOnResponse", Find: "a", Replace: "b", Targets: []string{regex.TargetToUserResponse}, Lore: true},
		{Name: "ageWithoutHistory", Find: "a", Replace: "b", Targets: []string{regex.TargetUserMessage}, Instruction: true, OlderThan: intPtr(2)},
		{Name: "boundaryOnRequest", Find: "a", Replace: "b", Targets: []string{regex.TargetUserMessage}, Instruction: true, BoundaryBegin: "<x>"},
		{Name: "halfBoundary", Find: "a", Replace: "b", Targets: []string{regex.TargetToUserResponse}, BoundaryBegin: "<x>"},
		{Name: "emptyBegin", Find: "a", Replace: "b", Targets: []string{regex.TargetToUserResponse}, BoundaryBegin: ".*", BoundaryEnd: ">"},
		{Name: "ok", Find: "a", Replace: "b", Targets: []string{regex.TargetUserMessage}, Instruction: true},
	})
	if len(errs) != 11 {
		t.Fatalf("errs = %d, want 11 (%v)", len(errs), errs)
	}
	if engine.Len() != 1 {
		t.Fatalf("len = %d, want 1", engine.Len())
	}
	if got := engine.ApplyRequest("a", regex.TargetUserMessage, regex.GroupInstruction, 0); got != "b" {
		t.Fatalf("apply = %q", got)
	}
}

// TestOlderThanDefault pins the -1 default and the value resolver.
func TestOlderThanDefault(t *testing.T) {
	t.Parallel()
	if got := (regex.Rule{}).OlderThanValue(); got != regex.DefaultOlderThan {
		t.Fatalf("default = %d", got)
	}
	if got := (regex.Rule{OlderThan: intPtr(0)}).OlderThanValue(); got != 0 {
		t.Fatalf("explicit = %d", got)
	}
}
