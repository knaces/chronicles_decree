package regex_test

import (
	"testing"

	"chronicles-decree/server/internal/regex"
)

func TestDisabledResponseRuleDoesNothing(t *testing.T) {
	rule := regex.Rule{Name: "tag", Targets: []string{regex.TargetToUserResponse}, Find: "<a>.*?</a>",
		Command: "/party", BoundaryBegin: "<a>", BoundaryEnd: "</a>"}
	for _, on := range []bool{true, false} {
		rule.Enabled = &on
		engine, errs := regex.CompileSet(regex.RuleSet{Response: []regex.Rule{rule}}, "", "")
		if len(errs) > 0 {
			t.Fatal(errs)
		}
		text, commands := engine.ApplyResponse("x<a>1</a>", regex.TargetToUserResponse)
		gates := engine.ResponseGates(regex.TargetToUserResponse)
		if ran := text == "x" && len(commands) == 1 && len(gates) == 1; ran != on {
			t.Errorf("enabled %v: %q, %d commands, %d gates", on, text, len(commands), len(gates))
		}
	}
}
