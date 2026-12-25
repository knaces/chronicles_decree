package regex

import (
	"strings"
	"testing"
)

func TestDisplayRules(t *testing.T) {
	rules := RuleSet{Display: []Rule{
		{Name: "up", Targets: []string{TargetShownReply}, Find: "a(b)", Replace: "${1}${1}"},
		{Name: "huge", Targets: []string{TargetShownReply}, Find: "q*", Replace: strings.Repeat("x", MaxDisplayBytes/2)},
		{Name: "after", Targets: []string{TargetShownReply}, Find: "z", Replace: "!"},
	}}
	engine, errs := CompileSet(rules, "", "")
	if len(errs) != 0 {
		t.Fatal(errs)
	}
	// A rule whose result would pass the bound is skipped; the rest still run.
	if got := engine.ApplyDisplay("abz", TargetShownReply); got != "bb!" {
		t.Fatalf("display = %q", got)
	}
	if got := engine.ApplyDisplay("abz", TargetShownUser); got != "abz" {
		t.Fatalf("other target = %q", got)
	}
	if got, commands := engine.ApplyResponse("abz", TargetToUserResponse); got != "abz" || len(commands) != 0 {
		t.Fatalf("response side ran a display rule: %q %v", got, commands)
	}
	bad := RuleSet{Display: []Rule{{Name: "cmd", Targets: []string{TargetShownReply}, Find: "a", Command: "/x"}}}
	if len(ValidateRuleSet(bad)) != 1 {
		t.Fatal("a display rule with a command must be rejected")
	}
	mixed := RuleSet{Response: []Rule{{Name: "wrong list", Targets: []string{TargetShownReply}, Find: "a"}}}
	if len(ValidateRuleSet(mixed)) != 1 {
		t.Fatal("a display target in the response list must be rejected")
	}
}
