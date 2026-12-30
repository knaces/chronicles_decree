package regex_test

import (
	"strings"
	"testing"

	"chronicles-decree/server/internal/regex"
)

func boolPtr(v bool) *bool { return &v }
func intPtr(v int) *int    { return &v }

func errorText(errs []error) string {
	parts := make([]string, len(errs))
	for i, err := range errs {
		parts[i] = err.Error()
	}
	return strings.Join(parts, "\n")
}

func requireErrorSubstrings(t *testing.T, errs []error, wants ...string) {
	t.Helper()
	joined := errorText(errs)
	for _, want := range wants {
		if !strings.Contains(joined, want) {
			t.Fatalf("errors %q missing %q", joined, want)
		}
	}
}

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
		{Name: "party-request", Find: "q", Replace: "r", Targets: []string{regex.TargetPartyGenerationRequest}, Lore: true},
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
	if got := engine.ApplyRequest("q", regex.TargetUserMessage, regex.GroupLore, 0); got != "q" {
		t.Fatalf("user request = %q", got)
	}
	if got := engine.ApplyRequest("q", regex.TargetPartyGenerationRequest, regex.GroupLore, 0); got != "r" {
		t.Fatalf("party request = %q", got)
	}
}

// TestRetiredTargetIsAccepted pins that a card listing party_message still
// loads, and that its other targets work.
func TestRetiredTargetIsAccepted(t *testing.T) {
	t.Parallel()
	set := regex.RuleSet{Request: []regex.Rule{
		{Name: "mixed", Find: "a", Replace: "b", Targets: []string{"user_message", "party_message"}, History: true},
		{Name: "alone", Find: "b", Replace: "c", Targets: []string{"party_message"}, History: true},
	}}
	engine, errs := regex.CompileSet(set, "", "")
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	if got := engine.ApplyRequest("a", regex.TargetUserMessage, regex.GroupHistory, 0); got != "b" {
		t.Fatalf("user request = %q", got)
	}
	if got := engine.ApplyRequest("a", regex.TargetPartyGenerationRequest, regex.GroupHistory, 0); got != "a" {
		t.Fatalf("party request = %q", got)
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

// TestFlagsMultilineDotall pins the m and s flag prefixes.
func TestFlagsMultilineDotall(t *testing.T) {
	t.Parallel()
	engine, errs := regex.Compile([]regex.Rule{{
		Name: "multiline", Find: "^b", Replace: "X", Flags: "m",
		Targets: []string{regex.TargetToUserResponse},
	}})
	if len(errs) != 0 {
		t.Fatalf("multiline errs = %v", errs)
	}
	if got, _ := engine.ApplyResponse("a\nb", regex.TargetToUserResponse); got != "a\nX" {
		t.Fatalf("multiline = %q", got)
	}

	engine, errs = regex.Compile([]regex.Rule{{
		Name: "dotall", Find: `<t>(.*?)</t>`, Replace: "[$1]", Flags: "s",
		Targets: []string{regex.TargetToUserResponse},
	}})
	if len(errs) != 0 {
		t.Fatalf("dotall errs = %v", errs)
	}
	if got, _ := engine.ApplyResponse("x<t>\na\n</t>y", regex.TargetToUserResponse); got != "x[\na\n]y" {
		t.Fatalf("dotall = %q", got)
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
	// Non-history groups ignore age.
	if got := apply("I", regex.GroupInstruction, 7); got != "" {
		t.Fatalf("instruction age 7 = %q", got)
	}
	// Another target never sees user_message rules.
	if got := engine.ApplyRequest("I", regex.TargetPartyGenerationRequest, regex.GroupInstruction, 0); got != "I" {
		t.Fatalf("wrong target = %q", got)
	}
	// Unknown group is ignored.
	if got := engine.ApplyRequest("I", regex.TargetUserMessage, "other", 0); got != "I" {
		t.Fatalf("unknown group = %q", got)
	}
}

// TestExplicitDefaultOlderThanAllowedWithoutHistory pins that an explicit -1
// cutoff is the default and does not require the History group.
func TestExplicitDefaultOlderThanAllowedWithoutHistory(t *testing.T) {
	t.Parallel()
	engine, errs := regex.Compile([]regex.Rule{{
		Name: "explicit-default", Find: "a", Replace: "b",
		Targets: []string{regex.TargetUserMessage}, Instruction: true,
		OlderThan: intPtr(regex.DefaultOlderThan),
	}})
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	if engine.Len() != 1 {
		t.Fatalf("len = %d, want 1", engine.Len())
	}
}

// TestCommandsAndCaptureOnce pins command expansion, the replace, and
// first-match-only behavior.
func TestCommandsAndCaptureOnce(t *testing.T) {
	t.Parallel()
	engine, errs := regex.Compile([]regex.Rule{
		{
			Name: "image_tag", Find: `<image>(.*?)</image>`, Replace: "",
			Flags: "s", Targets: []string{regex.TargetToUserResponse},
			Command: "/image raw $1", CaptureOnce: true,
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
}

// TestResponseCommandUsesPreReplaceText pins command expansion against the
// text at the rule's step and $n capture expansion, including the rule's ID as
// label fallback.
func TestResponseCommandUsesPreReplaceText(t *testing.T) {
	t.Parallel()
	engine, errs := regex.Compile([]regex.Rule{
		{
			ID: "first", Find: `(\w+)`, Replace: "bar",
			Targets: []string{regex.TargetToUserResponse},
			Command: "/cmd $1", CaptureOnce: true,
		},
		{
			Name: "second", Find: `(bar)`, Replace: "baz",
			Targets: []string{regex.TargetToUserResponse},
			Command: "/next $1",
		},
	})
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	text, commands := engine.ApplyResponse("foo qux", regex.TargetToUserResponse)
	if text != "baz qux" {
		t.Fatalf("text = %q, want baz qux", text)
	}
	if len(commands) != 2 {
		t.Fatalf("commands = %+v, want 2", commands)
	}
	if commands[0] != (regex.Command{Rule: "first", Text: "/cmd foo", Match: "foo"}) {
		t.Fatalf("command 0 = %+v", commands[0])
	}
	if commands[1] != (regex.Command{Rule: "second", Text: "/next bar", Match: "bar"}) {
		t.Fatalf("command 1 = %+v", commands[1])
	}
}

// TestCaptureOnceReplacesFirstMatchOnly pins first-match-only replacement.
func TestCaptureOnceReplacesFirstMatchOnly(t *testing.T) {
	t.Parallel()
	engine, errs := regex.Compile([]regex.Rule{{
		Name: "once", Find: "a", Replace: "X", CaptureOnce: true,
		Targets: []string{regex.TargetToUserResponse},
	}})
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	if got, _ := engine.ApplyResponse("banana", regex.TargetToUserResponse); got != "bXnana" {
		t.Fatalf("capture once = %q, want bXnana", got)
	}
}

// TestResponseBoundariesPartialAndGates pins begin/end pairing, the finished
// versus partial passes, and the ResponseGates projection.
func TestResponseBoundariesPartialAndGates(t *testing.T) {
	t.Parallel()
	engine, errs := regex.Compile([]regex.Rule{
		{
			Name: "tagged", Find: "secret", Replace: "hidden",
			Targets:       []string{regex.TargetToUserResponse},
			BoundaryBegin: "<x>", BoundaryEnd: "</x>",
			CaptureOnce: true,
			Command:     "/gate $0",
		},
		{
			Name: "tagged-party", Find: "p", Replace: "q",
			Targets:       []string{regex.TargetToPartyResponse},
			BoundaryBegin: "<p>", BoundaryEnd: "</p>",
		},
		{
			Name: "plain", Find: "plain", Replace: "done",
			Targets: []string{regex.TargetToUserResponse},
		},
	})
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	input := "plain <x>secret</x>"

	full, fullCommands := engine.ApplyResponse(input, regex.TargetToUserResponse)
	if full != "done <x>hidden</x>" {
		t.Fatalf("full = %q", full)
	}
	if len(fullCommands) != 1 || fullCommands[0].Text != "/gate secret" || fullCommands[0].Match != "secret" {
		t.Fatalf("full commands = %+v", fullCommands)
	}

	partial, partialCommands := engine.ApplyResponsePartial(input, regex.TargetToUserResponse)
	if partial != "done <x>secret</x>" {
		t.Fatalf("partial = %q", partial)
	}
	if len(partialCommands) != 0 {
		t.Fatalf("partial commands = %+v", partialCommands)
	}

	gates := engine.ResponseGates(regex.TargetToUserResponse)
	if len(gates) != 1 {
		t.Fatalf("gates = %d, want 1", len(gates))
	}
	gate := gates[0]
	if gate.Rule != "tagged" || gate.Replace != "hidden" || !gate.CaptureOnce {
		t.Fatalf("gate = %+v", gate)
	}
	if gate.Begin == nil || gate.End == nil || gate.Find == nil {
		t.Fatalf("gate patterns = %+v", gate)
	}
	if got, ok := gate.ReplaceSpan("<x>secret secret</x>"); !ok || got != "<x>hidden secret</x>" {
		t.Fatalf("replace span = %q, %v", got, ok)
	}
	if got, ok := gate.ReplaceSpan("<x>none</x>"); ok || got != "<x>none</x>" {
		t.Fatalf("replace span miss = %q, %v", got, ok)
	}

	partyGates := engine.ResponseGates(regex.TargetToPartyResponse)
	if len(partyGates) != 1 || partyGates[0].Rule != "tagged-party" {
		t.Fatalf("party gates = %+v", partyGates)
	}
	if got := engine.ResponseGates(regex.TargetToPartyGeneration); got != nil {
		t.Fatalf("unexpected gates = %+v", got)
	}

	plainEngine, errs := regex.Compile([]regex.Rule{{
		Name: "plain-only", Find: "a", Replace: "b",
		Targets: []string{regex.TargetToUserResponse},
	}})
	if len(errs) != 0 {
		t.Fatalf("plain errs = %v", errs)
	}
	if got := plainEngine.ResponseGates(regex.TargetToUserResponse); got != nil {
		t.Fatalf("plain gates = %+v, want nil", got)
	}
	partialText, _ := plainEngine.ApplyResponsePartial("aa", regex.TargetToUserResponse)
	if partialText != "bb" {
		t.Fatalf("plain partial = %q", partialText)
	}
}

// TestRuleSetMergeAndDisabled pins the stored shape, merge order, and the
// per-chat disabled ids.
func TestRuleSetMergeAndDisabled(t *testing.T) {
	t.Parallel()
	card := regex.RuleSet{
		Request: []regex.Rule{
			{ID: "card-a", Name: "card a", Find: "a", Replace: "b", Targets: []string{regex.TargetUserMessage}, Instruction: true},
			{ID: "card-b", Name: "card b", Find: "b", Replace: "c", Targets: []string{regex.TargetUserMessage}, Instruction: true},
		},
		Response: []regex.Rule{
			{ID: "card-r", Name: "card r", Find: "x", Replace: "y", Targets: []string{regex.TargetToUserResponse}},
		},
	}
	profile := regex.RuleSet{
		Request: []regex.Rule{
			{ID: "user-a", Name: "profile a", Find: "c", Replace: "d", Targets: []string{regex.TargetUserMessage}, Instruction: true},
		},
		Response: []regex.Rule{
			{ID: "user-r", Name: "profile r", Find: "y", Replace: "z", Targets: []string{regex.TargetToUserResponse}},
		},
	}
	merged := regex.Merge(card, profile)
	if merged.Len() != 5 {
		t.Fatalf("merged len = %d, want 5", merged.Len())
	}
	if merged.Request[0].ID != "card-a" || merged.Request[1].ID != "card-b" || merged.Request[2].ID != "user-a" {
		t.Fatalf("request merge order = %+v", merged.Request)
	}
	if merged.Response[0].ID != "card-r" || merged.Response[1].ID != "user-r" {
		t.Fatalf("response merge order = %+v", merged.Response)
	}

	engine, errs := regex.CompileSet(merged, "", "")
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	if got := engine.ApplyRequest("a", regex.TargetUserMessage, regex.GroupInstruction, 0); got != "d" {
		t.Fatalf("merged request order = %q, want d", got)
	}
	if got, _ := engine.ApplyResponse("x", regex.TargetToUserResponse); got != "z" {
		t.Fatalf("merged response order = %q, want z", got)
	}

	// WithoutDisabled removes only matching non-empty ids and leaves the
	// original set intact.
	withSparse := regex.RuleSet{
		Request: []regex.Rule{
			{ID: "keep", Name: "keep", Find: "a", Replace: "b", Targets: []string{regex.TargetUserMessage}, Instruction: true},
			{ID: "cut", Name: "cut", Find: "a", Replace: "b", Targets: []string{regex.TargetUserMessage}, Instruction: true},
			{Name: "no-id", Find: "a", Replace: "b", Targets: []string{regex.TargetUserMessage}, Instruction: true},
			{ID: "different", Name: "cut", Find: "a", Replace: "b", Targets: []string{regex.TargetUserMessage}, Instruction: true},
		},
	}
	sparse := withSparse.WithoutDisabled([]string{"cut"})
	if sparse.Len() != 3 {
		t.Fatalf("sparse len = %d, want 3 (%+v)", sparse.Len(), sparse)
	}
	if sparse.Request[0].ID != "keep" || sparse.Request[1].ID != "" || sparse.Request[2].ID != "different" {
		t.Fatalf("sparse rules = %+v", sparse.Request)
	}
	if withSparse.Len() != 4 {
		t.Fatalf("original mutated: len = %d", withSparse.Len())
	}

	filtered := merged.WithoutDisabled([]string{"card-b", "card-r"})
	if filtered.Len() != 3 {
		t.Fatalf("filtered len = %d, want 3", filtered.Len())
	}
	disabledEngine, errs := regex.CompileSet(filtered, "", "")
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	if got := disabledEngine.ApplyRequest("a", regex.TargetUserMessage, regex.GroupInstruction, 0); got != "b" {
		t.Fatalf("disabled request = %q, want b", got)
	}
	if got, _ := disabledEngine.ApplyResponse("x", regex.TargetToUserResponse); got != "x" {
		t.Fatalf("disabled response = %q, want x", got)
	}
}

// TestCompileSetRejectsWrongListSection pins list placement validation.
func TestCompileSetRejectsWrongListSection(t *testing.T) {
	t.Parallel()
	set := regex.RuleSet{
		Request: []regex.Rule{
			{Name: "misplaced-response", Find: "a", Replace: "b", Targets: []string{regex.TargetToUserResponse}},
			{Name: "good-request", Find: "a", Replace: "b", Targets: []string{regex.TargetUserMessage}, Instruction: true},
		},
		Response: []regex.Rule{
			{Name: "misplaced-request", Find: "a", Replace: "b", Targets: []string{regex.TargetUserMessage}, History: true},
			{Name: "good-response", Find: "a", Replace: "c", Targets: []string{regex.TargetToUserResponse}},
		},
	}
	engine, errs := regex.CompileSet(set, "", "")
	if len(errs) != 2 {
		t.Fatalf("errs = %v, want 2", errs)
	}
	requireErrorSubstrings(t, errs,
		"wrong list section",
		"misplaced-response", "response rule in request list",
		"misplaced-request", "request rule in response list",
	)
	if engine.Len() != 2 {
		t.Fatalf("len = %d, want 2", engine.Len())
	}
	if got := engine.ApplyRequest("a", regex.TargetUserMessage, regex.GroupInstruction, 0); got != "b" {
		t.Fatalf("good request = %q", got)
	}
	if got, _ := engine.ApplyResponse("a", regex.TargetToUserResponse); got != "c" {
		t.Fatalf("good response = %q", got)
	}
}

// TestValidateRuleSet pins the stored-write validation helper.
func TestValidateRuleSet(t *testing.T) {
	t.Parallel()
	valid := regex.RuleSet{
		Request:  []regex.Rule{{Find: "a", Replace: "b", Targets: []string{regex.TargetUserMessage}, Instruction: true}},
		Response: []regex.Rule{{Find: "c", Replace: "d", Targets: []string{regex.TargetToUserResponse}}},
	}
	if errs := regex.ValidateRuleSet(valid); len(errs) != 0 {
		t.Fatalf("valid errs = %v", errs)
	}
	invalid := regex.RuleSet{
		Request:  []regex.Rule{{Name: "wrong", Find: "a", Targets: []string{regex.TargetToUserResponse}}},
		Response: []regex.Rule{{Name: "bad", Find: "[", Targets: []string{regex.TargetToUserResponse}}},
	}
	errs := regex.ValidateRuleSet(invalid)
	if len(errs) != 2 {
		t.Fatalf("invalid errs = %v, want 2", errs)
	}
	requireErrorSubstrings(t, errs, "wrong list section", `"wrong"`, `"bad"`)
}

// TestResponseBoundaryRestrictsFinalPassAndCommands pins that the final pass
// applies boundary-bearing rules only inside complete captured spans: matches
// outside boundaries are not rewritten and emit no commands.
func TestResponseBoundaryRestrictsFinalPassAndCommands(t *testing.T) {
	t.Parallel()
	engine, errs := regex.Compile([]regex.Rule{{
		Name: "tagged", Find: "secret", Replace: "hidden",
		Targets:       []string{regex.TargetToUserResponse},
		BoundaryBegin: `<x>`, BoundaryEnd: `</x>`,
		Command: "/gate $0",
	}})
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	// Matches outside, around, and after boundaries stay untouched; commands
	// only come from complete captured spans.
	input := "secret <x>secret</x> secret <x>unclosed secret"
	text, commands := engine.ApplyResponse(input, regex.TargetToUserResponse)
	if text != "secret <x>hidden</x> secret <x>unclosed secret" {
		t.Fatalf("final boundary text = %q", text)
	}
	if len(commands) != 1 || commands[0].Text != "/gate secret" || commands[0].Match != "secret" {
		t.Fatalf("final boundary commands = %+v", commands)
	}
	// Text with no captured span is never rewritten and yields no commands.
	text, commands = engine.ApplyResponse("secret secret", regex.TargetToUserResponse)
	if text != "secret secret" || len(commands) != 0 {
		t.Fatalf("no-span result = %q %+v", text, commands)
	}
	// Streaming path agrees: complete spans transform, unclosed tails hide.
	if got, hidden := engine.ResponseStream("secret <x>secret</x> secret <x>unclosed secret", regex.TargetToUserResponse); got != "secret <x>hidden</x> secret " || !hidden {
		t.Fatalf("stream boundary = %q hidden=%v", got, hidden)
	}
}

// TestFlagsAllowlistRejectsInjection pins the inline flag allowlist grammar
// before interpolation into the (?...) prefix.
func TestFlagsAllowlistRejectsInjection(t *testing.T) {
	t.Parallel()
	for _, flags := range []string{"i", "msU", "imsU"} {
		engine, errs := regex.Compile([]regex.Rule{{
			Name: "ok", Find: "a", Replace: "b", Flags: flags,
			Targets: []string{regex.TargetToUserResponse},
		}})
		if len(errs) != 0 || engine.Len() != 1 {
			t.Fatalf("flags %q rejected: %v", flags, errs)
		}
	}
	for _, flags := range []string{"z", "i)", "i)foo(", "i m", "g", "-i", "i:"} {
		engine, errs := regex.Compile([]regex.Rule{{
			Name: "badFlags", Find: "a", Replace: "b", Flags: flags,
			Targets: []string{regex.TargetToUserResponse},
		}})
		if len(errs) != 1 || engine.Len() != 0 || !strings.Contains(errs[0].Error(), "flags") {
			t.Fatalf("flags %q accepted or wrong error: engine=%d errs=%v", flags, engine.Len(), errs)
		}
	}
}

// TestCompileScopedCardSelfVsProfileLiteral pins that card rules expand
// {{self}} with the card display name while profile rules keep it literal.
func TestCompileScopedCardSelfVsProfileLiteral(t *testing.T) {
	t.Parallel()
	card := regex.RuleSet{Response: []regex.Rule{{
		Name: "card-self", Find: "{{self}}", Replace: "CARD",
		Targets: []string{regex.TargetToUserResponse},
	}}}
	profile := regex.RuleSet{Response: []regex.Rule{{
		Name: "profile-self", Find: "{{self}}", Replace: "PROFILE",
		Targets: []string{regex.TargetToUserResponse},
	}}}
	engine, errs := regex.CompileScoped(card, profile, "Knace", "Tavern")
	if len(errs) != 0 || engine.Len() != 2 {
		t.Fatalf("CompileScoped errs=%v len=%d", errs, engine.Len())
	}
	got, _ := engine.ApplyResponse("Tavern {{self}}", regex.TargetToUserResponse)
	if got != "CARD PROFILE" {
		t.Fatalf("scoped apply = %q, want card self expanded and profile literal", got)
	}
	// Profile rules with literal {{self}} in Find match the literal token only.
	profileOnly, errs := regex.CompileScoped(regex.RuleSet{}, profile, "Knace", "Tavern")
	if len(errs) != 0 {
		t.Fatalf("profile only errs = %v", errs)
	}
	got, _ = profileOnly.ApplyResponse("Tavern {{self}}", regex.TargetToUserResponse)
	if got != "Tavern PROFILE" {
		t.Fatalf("profile literal apply = %q", got)
	}
}

// TestValidationCategories pins each invalid-rule category reported and
// skipped with stable message substrings.
func TestValidationCategories(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name string
		rule regex.Rule
		want []string
	}{
		{
			name: "empty find",
			rule: regex.Rule{Name: "empty", Find: "   ", Replace: "x", Targets: []string{regex.TargetUserMessage}, Instruction: true},
			want: []string{`rule "empty"`, "find is required"},
		},
		{
			name: "no targets",
			rule: regex.Rule{Name: "noTarget", Find: "a", Replace: "b"},
			want: []string{`rule "noTarget"`, "at least one target"},
		},
		{
			name: "unknown target",
			rule: regex.Rule{Name: "badTarget", Find: "a", Replace: "b", Targets: []string{"sideways"}},
			want: []string{`rule "badTarget"`, "unknown target", "sideways"},
		},
		{
			name: "mixed sections",
			rule: regex.Rule{Name: "mixed", Find: "a", Replace: "b", Targets: []string{regex.TargetUserMessage, regex.TargetToUserResponse}, Instruction: true},
			want: []string{`rule "mixed"`, "mix"},
		},
		{
			name: "request boundary",
			rule: regex.Rule{Name: "reqBoundary", Find: "a", Replace: "b", Targets: []string{regex.TargetUserMessage}, Instruction: true, BoundaryBegin: "<x>", BoundaryEnd: "</x>"},
			want: []string{`rule "reqBoundary"`, "boundaries are request/response only"},
		},
		{
			name: "request boundary begin only",
			rule: regex.Rule{Name: "reqBoundaryHalf", Find: "a", Replace: "b", Targets: []string{regex.TargetUserMessage}, Instruction: true, BoundaryBegin: "<x>"},
			want: []string{`rule "reqBoundaryHalf"`, "boundaries are request/response only"},
		},
		{
			name: "request command",
			rule: regex.Rule{Name: "reqCommand", Find: "a", Replace: "b", Targets: []string{regex.TargetUserMessage}, Instruction: true, Command: "/image $0"},
			want: []string{`rule "reqCommand"`, "request rules have no command"},
		},
		{
			name: "request without block group",
			rule: regex.Rule{Name: "noGroup", Find: "a", Replace: "b", Targets: []string{regex.TargetUserMessage}},
			want: []string{`rule "noGroup"`, "block group"},
		},
		{
			name: "older_than below -1",
			rule: regex.Rule{Name: "oldLow", Find: "a", Replace: "b", Targets: []string{regex.TargetUserMessage}, History: true, OlderThan: intPtr(-2)},
			want: []string{`rule "oldLow"`, "older_than"},
		},
		{
			name: "older_than without history",
			rule: regex.Rule{Name: "oldNoHistory", Find: "a", Replace: "b", Targets: []string{regex.TargetUserMessage}, Instruction: true, OlderThan: intPtr(2)},
			want: []string{`rule "oldNoHistory"`, "older_than", "history"},
		},
		{
			name: "response block group",
			rule: regex.Rule{Name: "respGroup", Find: "a", Replace: "b", Targets: []string{regex.TargetToUserResponse}, Lore: true},
			want: []string{`rule "respGroup"`, "block group"},
		},
		{
			name: "response older_than",
			rule: regex.Rule{Name: "respOld", Find: "a", Replace: "b", Targets: []string{regex.TargetToUserResponse}, OlderThan: intPtr(1)},
			want: []string{`rule "respOld"`, "older_than"},
		},
		{
			name: "half boundary begin",
			rule: regex.Rule{Name: "halfBegin", Find: "a", Replace: "b", Targets: []string{regex.TargetToUserResponse}, BoundaryBegin: "<x>"},
			want: []string{`rule "halfBegin"`, "boundary"},
		},
		{
			name: "half boundary end",
			rule: regex.Rule{Name: "halfEnd", Find: "a", Replace: "b", Targets: []string{regex.TargetToUserResponse}, BoundaryEnd: "</x>"},
			want: []string{`rule "halfEnd"`, "boundary"},
		},
		{
			name: "boundary begin matches empty",
			rule: regex.Rule{Name: "emptyBegin", Find: "a", Replace: "b", Targets: []string{regex.TargetToUserResponse}, BoundaryBegin: ".*", BoundaryEnd: ">"},
			want: []string{`rule "emptyBegin"`, "boundary", "empty string"},
		},
		{
			name: "invalid find pattern",
			rule: regex.Rule{Name: "badFind", Find: "[", Replace: "b", Targets: []string{regex.TargetToUserResponse}},
			want: []string{`rule "badFind"`},
		},
		{
			name: "invalid flags",
			rule: regex.Rule{Name: "badFlags", Find: "a", Replace: "b", Flags: "z", Targets: []string{regex.TargetToUserResponse}},
			want: []string{`rule "badFlags"`, "flags"},
		},
		{
			name: "flag injection",
			rule: regex.Rule{Name: "injectFlags", Find: "a", Replace: "b", Flags: "i)foo(", Targets: []string{regex.TargetToUserResponse}},
			want: []string{`rule "injectFlags"`, "flags"},
		},
		{
			name: "invalid boundary begin",
			rule: regex.Rule{Name: "badBoundaryBegin", Find: "a", Replace: "b", Targets: []string{regex.TargetToUserResponse}, BoundaryBegin: "[", BoundaryEnd: ">"},
			want: []string{`rule "badBoundaryBegin"`, "boundary_begin"},
		},
		{
			name: "invalid boundary end",
			rule: regex.Rule{Name: "badBoundaryEnd", Find: "a", Replace: "b", Targets: []string{regex.TargetToUserResponse}, BoundaryBegin: "<", BoundaryEnd: "["},
			want: []string{`rule "badBoundaryEnd"`, "boundary_end"},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			engine, errs := regex.Compile([]regex.Rule{tc.rule})
			if len(errs) != 1 {
				t.Fatalf("errs = %v, want 1", errs)
			}
			if engine.Len() != 0 {
				t.Fatalf("len = %d, want 0", engine.Len())
			}
			requireErrorSubstrings(t, errs, tc.want...)
		})
	}
}

// TestRuleLabels pins the label fallback order (name, id, #index).
func TestRuleLabels(t *testing.T) {
	t.Parallel()
	_, errs := regex.Compile([]regex.Rule{
		{Find: "", Targets: []string{regex.TargetUserMessage}, Instruction: true},
		{ID: "id-only", Find: "", Targets: []string{regex.TargetUserMessage}, Instruction: true},
		{ID: "id-ignored", Name: "named", Find: "", Targets: []string{regex.TargetUserMessage}, Instruction: true},
	})
	if len(errs) != 3 {
		t.Fatalf("errs = %v, want 3", errs)
	}
	requireErrorSubstrings(t, errs, `"#0"`, `"id-only"`, `"named"`)
	if strings.Contains(errorText(errs), "id-ignored") {
		t.Fatalf("name should win over id: %v", errs)
	}
}

// TestDisabledRulesSkippedSilently pins that disabled invalid rules never
// report or compile.
func TestDisabledRulesSkippedSilently(t *testing.T) {
	t.Parallel()
	engine, errs := regex.Compile([]regex.Rule{
		{Name: "off-invalid", Find: "", Targets: nil, Enabled: boolPtr(false)},
		{Name: "on", Find: "a", Replace: "b", Targets: []string{regex.TargetUserMessage}, Instruction: true},
	})
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	if engine.Len() != 1 {
		t.Fatalf("len = %d, want 1", engine.Len())
	}
	if got := engine.ApplyRequest("a", regex.TargetUserMessage, regex.GroupInstruction, 0); got != "b" {
		t.Fatalf("apply = %q", got)
	}
}

// TestInvalidRulesSkippedValidOrderKept pins tolerance: invalid rules are
// reported and skipped while valid neighbors keep their relative order.
func TestInvalidRulesSkippedValidOrderKept(t *testing.T) {
	t.Parallel()
	engine, errs := regex.Compile([]regex.Rule{
		{Name: "first", Find: "a", Replace: "b", Targets: []string{regex.TargetUserMessage}, Instruction: true},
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
		{Name: "second", Find: "b", Replace: "c", Targets: []string{regex.TargetUserMessage}, Instruction: true},
	})
	if len(errs) != 11 {
		t.Fatalf("errs = %d, want 11 (%v)", len(errs), errs)
	}
	if engine.Len() != 2 {
		t.Fatalf("len = %d, want 2", engine.Len())
	}
	if got := engine.ApplyRequest("a", regex.TargetUserMessage, regex.GroupInstruction, 0); got != "c" {
		t.Fatalf("apply = %q, want c", got)
	}
}

// TestMacroExpansionAndNoRecursion pins one-pass expansion, literal missing
// context, copies, and non-recursive find/replace values.
func TestMacroExpansionAndNoRecursion(t *testing.T) {
	t.Parallel()
	// Compile leaves tokens literal with empty context.
	engine, errs := regex.Compile([]regex.Rule{{
		Name: "literal", Find: "{{user}}", Replace: "{{self}}",
		Targets: []string{regex.TargetToUserResponse},
		Command: "/who {{user}} {{self}}",
	}})
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	got, commands := engine.ApplyResponse("{{user}}", regex.TargetToUserResponse)
	if got != "{{self}}" {
		t.Fatalf("literal replace = %q", got)
	}
	if len(commands) != 1 || commands[0].Text != "/who {{user}} {{self}}" {
		t.Fatalf("literal command = %+v", commands)
	}

	// CompileMacros expands both tokens in find, replace, and command.
	engine, errs = regex.CompileMacros([]regex.Rule{{
		Name: "both", Find: "{{user}}", Replace: "{{self}}",
		Targets: []string{regex.TargetToUserResponse},
		Command: "/who {{user}} {{self}}",
	}}, "Knace", "Tavern")
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	got, commands = engine.ApplyResponse("hello Knace", regex.TargetToUserResponse)
	if got != "hello Tavern" {
		t.Fatalf("both replace = %q", got)
	}
	if len(commands) != 1 || commands[0].Text != "/who Knace Tavern" || commands[0].Match != "Knace" {
		t.Fatalf("both command = %+v", commands)
	}

	// No recursion: a user name containing {{self}} stays literal.
	engine, errs = regex.CompileMacros([]regex.Rule{{
		Name: "no-recursion-user", Find: "X", Replace: "{{user}}!",
		Targets: []string{regex.TargetToUserResponse},
	}}, "{{self}}", "Tavern")
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	if got, _ := engine.ApplyResponse("X", regex.TargetToUserResponse); got != "{{self}}!" {
		t.Fatalf("user value re-expanded = %q", got)
	}

	// No recursion in find: a token introduced by the user value is not
	// re-expanded into the self name.
	engine, errs = regex.CompileMacros([]regex.Rule{{
		Name: "no-recursion-find", Find: "{{user}}", Replace: "ok",
		Targets: []string{regex.TargetToUserResponse},
	}}, "{{self}}", "Tavern")
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	if got, _ := engine.ApplyResponse("{{self}}", regex.TargetToUserResponse); got != "ok" {
		t.Fatalf("find value re-expanded = %q", got)
	}
	if got, _ := engine.ApplyResponse("Tavern", regex.TargetToUserResponse); got != "Tavern" {
		t.Fatalf("find matched expanded self = %q", got)
	}

	// A self name containing {{user}} is not re-expanded either.
	engine, errs = regex.CompileMacros([]regex.Rule{{
		Name: "no-recursion-self", Find: "Y", Replace: "{{self}}",
		Targets: []string{regex.TargetToUserResponse},
	}}, "Knace", "{{user}}")
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	if got, _ := engine.ApplyResponse("Y", regex.TargetToUserResponse); got != "{{user}}" {
		t.Fatalf("self value re-expanded = %q", got)
	}

	// One empty context slot leaves that token literal while expanding the
	// other.
	engine, errs = regex.CompileMacros([]regex.Rule{{
		Name: "partial", Find: "{{user}}", Replace: "{{user}}-{{self}}",
		Targets: []string{regex.TargetToUserResponse},
	}}, "Knace", "")
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	if got, _ := engine.ApplyResponse("Knace", regex.TargetToUserResponse); got != "Knace-{{self}}" {
		t.Fatalf("partial context = %q", got)
	}

	// ExpandUser and ExpandMacros return copies and leave the input intact.
	rules := []regex.Rule{{Name: "orig", Find: "{{user}}", Replace: "{{self}} {{user}}"}}
	expandedUser := regex.ExpandUser(rules, "Knace")
	if expandedUser[0].Find != "Knace" || expandedUser[0].Replace != "{{self}} Knace" {
		t.Fatalf("expand user = %+v", expandedUser[0])
	}
	if rules[0].Find != "{{user}}" || rules[0].Replace != "{{self}} {{user}}" {
		t.Fatalf("input mutated = %+v", rules[0])
	}
	expandedBoth := regex.ExpandMacros(rules, "Knace", "Tavern")
	if expandedBoth[0].Find != "Knace" || expandedBoth[0].Replace != "Tavern Knace" {
		t.Fatalf("expand both = %+v", expandedBoth[0])
	}

	// CompileUser expands only {{user}}.
	engine, errs = regex.CompileUser([]regex.Rule{{
		Name: "user-only", Find: "{{user}}", Replace: "{{self}}",
		Targets: []string{regex.TargetToUserResponse},
	}}, "Knace")
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	if got, _ := engine.ApplyResponse("Knace", regex.TargetToUserResponse); got != "{{self}}" {
		t.Fatalf("compile user = %q", got)
	}

	// CompileSet expands macros in both sections.
	set := regex.RuleSet{
		Request: []regex.Rule{{
			Name: "greet", Find: "{{user}}", Replace: "{{self}}",
			Targets: []string{regex.TargetUserMessage}, Instruction: true,
		}},
		Response: []regex.Rule{{
			Name: "resp", Find: "{{self}}", Replace: "{{user}}",
			Targets: []string{regex.TargetToUserResponse},
		}},
	}
	engine, errs = regex.CompileSet(set, "Knace", "Tavern")
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	if got := engine.ApplyRequest("hello Knace", regex.TargetUserMessage, regex.GroupInstruction, 0); got != "hello Tavern" {
		t.Fatalf("set request = %q", got)
	}
	if got, _ := engine.ApplyResponse("hello Tavern", regex.TargetToUserResponse); got != "hello Knace" {
		t.Fatalf("set response = %q", got)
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

// TestNilEngine pins nil-engine safety.
func TestNilEngine(t *testing.T) {
	t.Parallel()
	var engine *regex.Engine
	if got := engine.ApplyRequest("a", regex.TargetUserMessage, regex.GroupInstruction, 0); got != "a" {
		t.Fatalf("request = %q", got)
	}
	if got, commands := engine.ApplyResponse("a", regex.TargetToUserResponse); got != "a" || commands != nil {
		t.Fatalf("response = %q, %+v", got, commands)
	}
	if got, commands := engine.ApplyResponsePartial("a", regex.TargetToUserResponse); got != "a" || commands != nil {
		t.Fatalf("partial = %q, %+v", got, commands)
	}
	if gates := engine.ResponseGates(regex.TargetToUserResponse); gates != nil {
		t.Fatalf("gates = %+v", gates)
	}
	if engine.Len() != 0 {
		t.Fatalf("len = %d", engine.Len())
	}
}

// TestResponseStreamPartialBoundary pins the ordered streaming gate: plain
// rules run on the partial text, complete boundary spans render their
// replacement, and an incomplete boundary withholds from the begin marker.
func TestResponseStreamPartialBoundary(t *testing.T) {
	t.Parallel()
	engine, errs := regex.Compile([]regex.Rule{
		{
			Name: "plain", Find: "plain", Replace: "done",
			Targets: []string{regex.TargetToUserResponse},
		},
		{
			Name: "tagged", Find: "secret", Replace: "hidden",
			Targets:       []string{regex.TargetToUserResponse},
			BoundaryBegin: `<x>`, BoundaryEnd: `</x>`,
		},
		{
			Name: "party-only", Find: "p", Replace: "q",
			Targets:       []string{regex.TargetToPartyResponse},
			BoundaryBegin: `<p>`, BoundaryEnd: `</p>`,
		},
	})
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}

	if got, hidden := engine.ResponseStream("plain <x>secret", regex.TargetToUserResponse); got != "done " || !hidden {
		t.Fatalf("incomplete boundary = %q hidden=%v, want %q hidden=true", got, hidden, "done ")
	}
	if got, hidden := engine.ResponseStream("plain <x>secret</x> tail", regex.TargetToUserResponse); got != "done <x>hidden</x> tail" || hidden {
		t.Fatalf("complete boundary = %q hidden=%v", got, hidden)
	}
	if got, hidden := engine.ResponseStream("plain", regex.TargetToPartyResponse); got != "plain" || hidden {
		t.Fatalf("other target = %q hidden=%v, want unchanged", got, hidden)
	}
	if got, hidden := engine.ResponseStream("<p>pp", regex.TargetToPartyResponse); got != "" || !hidden {
		t.Fatalf("party incomplete = %q hidden=%v, want withheld", got, hidden)
	}
	var nilEngine *regex.Engine
	if got, hidden := nilEngine.ResponseStream("text", regex.TargetToUserResponse); got != "text" || hidden {
		t.Fatalf("nil engine = %q hidden=%v", got, hidden)
	}
	if got, hidden := engine.ResponseStream("", regex.TargetToUserResponse); got != "" || hidden {
		t.Fatalf("empty text = %q hidden=%v", got, hidden)
	}
}

// The whole match can be put back in every form people know, wherever a rule
// runs: requests, saved replies, the live stream, display, and commands.
func TestWholeMatchReferences(t *testing.T) {
	t.Parallel()
	for _, ref := range []string{"$0", "${0}", "$&", "{{match}}", "{{Match}}"} {
		rule := func(target string) regex.Rule {
			return regex.Rule{Find: `a(b)c`, Replace: "[" + ref + "]", Targets: []string{target}}
		}
		request, response, display := rule(regex.TargetUserMessage), rule(regex.TargetToUserResponse), rule(regex.TargetShownReply)
		request.History = true
		response.Command = "/x " + ref + ` {{= json("` + ref + `") }}`
		bounded := rule(regex.TargetToPartyResponse)
		bounded.BoundaryBegin, bounded.BoundaryEnd = "a", "c"
		engine, errs := regex.Compile([]regex.Rule{request, response, display, bounded})
		if len(errs) != 0 {
			t.Fatalf("%s: %v", ref, errs)
		}
		saved, commands := engine.ApplyResponse("-abc-", regex.TargetToUserResponse)
		stream, _ := engine.ResponseStream("-abc-", regex.TargetToPartyResponse)
		span, _ := engine.ResponseGates(regex.TargetToPartyResponse)[0].ReplaceSpan("abc")
		for where, got := range map[string]string{
			"request": engine.ApplyRequest("-abc-", regex.TargetUserMessage, regex.GroupHistory, 0),
			"reply":   saved,
			"display": engine.ApplyDisplay("-abc-", regex.TargetShownReply),
			"stream":  stream,
			"gate":    "-" + span + "-",
		} {
			if got != "-[abc]-" {
				t.Errorf("%s in %s = %q", ref, where, got)
			}
		}
		if len(commands) != 1 || commands[0].Text != `/x abc {{= json("abc") }}` {
			t.Errorf("%s in a command = %+v", ref, commands)
		}
	}
	engine, errs := regex.Compile([]regex.Rule{{Find: `(\d+) (?P<unit>\w+)`, Replace: "$1x$unit $$& $$1", Targets: []string{regex.TargetToUserResponse}}})
	if len(errs) != 0 {
		t.Fatal(errs)
	}
	if got, _ := engine.ApplyResponse("3 cups", regex.TargetToUserResponse); got != "3xcups $& $1" {
		t.Errorf("letters after a number, names, and $$ = %q", got)
	}
}

// A name is plain text in a rule: its signs are no pattern and no capture.
func TestNamesAreNoPattern(t *testing.T) {
	engine, errs := regex.CompileMacros([]regex.Rule{{
		Name: "mood", Find: `\[{{self}}: (\w+)\]`, Replace: "{{user}} saw it ",
		Targets: []string{regex.TargetToUserResponse}, Command: `/set {{self}} $1`,
	}, {
		Name: "span", Find: `<{{self}}>.*?</{{self}}>`, Replace: "",
		BoundaryBegin: "<{{self}}>", BoundaryEnd: "</{{self}}>",
		Targets: []string{regex.TargetToUserResponse},
	}}, "A$1P", "Dr. Who (old)")
	if len(errs) != 0 {
		t.Fatal(errs)
	}
	got, commands := engine.ApplyResponse("[Dr. Who (old): sad]go<Dr. Who (old)>x</Dr. Who (old)>", regex.TargetToUserResponse)
	if got != "A$1P saw it go" || len(commands) != 1 || commands[0].Text != "/set Dr. Who (old) sad" {
		t.Errorf("got %q, %+v", got, commands)
	}
}

// With boundaries the first match counts in each part between them: a reply can
// ask for two pictures, and each one is found.
func TestCaptureOnceCountsInEachPart(t *testing.T) {
	t.Parallel()
	engine, errs := regex.Compile([]regex.Rule{{
		Name: "once", Find: "pearl", Replace: "gem", Command: "/note $0", CaptureOnce: true,
		Targets: []string{regex.TargetToUserResponse}, BoundaryBegin: "<x>", BoundaryEnd: "</x>",
	}})
	if len(errs) != 0 {
		t.Fatalf("errs = %v", errs)
	}
	got, commands := engine.ApplyResponse("<x>pearl pearl</x> <x>pearl</x>", regex.TargetToUserResponse)
	if got != "<x>gem pearl</x> <x>gem</x>" || len(commands) != 2 {
		t.Errorf("got %q with %d commands", got, len(commands))
	}
}
