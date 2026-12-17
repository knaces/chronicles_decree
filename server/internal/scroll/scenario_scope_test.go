package scroll

import (
	"strings"
	"testing"

	"chronicles-decree/server/internal/promptscope"
)

func TestScenarioAppliesToEverySurfaceWithoutScope(t *testing.T) {
	count := func(s string) int { return len(s) }
	snap := Snapshot{
		Card: &Card{ID: "u1", Name: "World"},
		Scenario: &Scenario{
			Name:            "night",
			Instruction:     "Scenario instructions {{self}}",
			PostInstruction: "Scenario post {{self}}",
			ImageStyle:      "neon noir",
		},
	}
	surfaces := []promptscope.Surface{promptscope.User, promptscope.Party, promptscope.Universe}
	for _, surface := range surfaces {
		static := buildStaticBeforeLore(snap, surface, count)
		foundInstruction := false
		for _, block := range static {
			if block.Source == SourceScenarioInstruction {
				foundInstruction = true
				if block.Text != "Scenario instructions World" {
					t.Fatalf("%s scenario instruction text = %q", surface, block.Text)
				}
				if len(block.Scope) != 0 {
					t.Fatalf("%s scenario instruction scope = %v, want unscoped", surface, block.Scope)
				}
			}
		}
		if !foundInstruction {
			t.Fatalf("%s missing scenario instruction block: %+v", surface, static)
		}
		_, scenarioPost, _ := buildPostBlocks(snap, surface, count)
		if len(scenarioPost) != 1 || scenarioPost[0].Text != "Scenario post World" {
			t.Fatalf("%s scenario post = %+v", surface, scenarioPost)
		}
		if len(scenarioPost[0].Scope) != 0 {
			t.Fatalf("%s scenario post scope = %v, want unscoped", surface, scenarioPost[0].Scope)
		}
		ctx := buildLoreContext(snap, surface, nil, count)
		if !strings.Contains(ctx.Instructions, "Scenario instructions World") {
			t.Fatalf("%s lore context instructions = %q", surface, ctx.Instructions)
		}
	}
}
