// Commands depend on this package, so what needs both stands outside of it.
package defaults_test

import (
	"path/filepath"
	"testing"

	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/regex"
)

func TestShippedRegexRulesCompileAndCommandsParse(t *testing.T) {
	dir := filepath.Join("..", "..", "defaults")
	m, err := defaults.Load(dir)
	if err != nil {
		t.Fatalf("Load shipped defaults: %v", err)
	}
	cat, _ := m.Catalog("profile")
	rules := defaults.ResponseRegexRules(t, cat)
	if len(rules) != 2 {
		t.Fatalf("response rules = %d, want 2", len(rules))
	}
	set := regex.RuleSet{Response: rules}
	if errs := regex.ValidateRuleSet(set); len(errs) != 0 {
		t.Fatalf("ValidateRuleSet errors = %v", errs)
	}
	engine, errs := regex.CompileSet(set, "", "")
	if len(errs) != 0 {
		t.Fatalf("CompileSet errors = %v", errs)
	}
	if engine == nil {
		t.Fatal("CompileSet returned nil engine")
	}
	registry := commands.NewRegistry()
	for _, rule := range rules {
		if rule.Command == "" {
			t.Errorf("rule %q has empty command", rule.ID)
			continue
		}
		inv, isCommand, err := registry.Parse(rule.Command)
		if err != nil {
			t.Errorf("rule %q command %q did not parse: %v", rule.ID, rule.Command, err)
			continue
		}
		if !isCommand {
			t.Errorf("rule %q command %q is not a command", rule.ID, rule.Command)
		}
		if inv.Name == "" {
			t.Errorf("rule %q command %q parsed with empty name", rule.ID, rule.Command)
		}
	}
}
