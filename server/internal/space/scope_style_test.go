package space

import (
	"testing"

	"chronicles-decree/server/internal/promptscope"
	"chronicles-decree/server/internal/universe"
)

func TestInstructionsOfTheOtherChatStyleStayOut(t *testing.T) {
	sets := []universe.InstructionSet{
		{Name: "world", Instructions: "Magic costs blood."},
		{Name: "narrator", Instructions: "Play everyone.", Scope: []string{"user", "universe", "narrative"}},
		{Name: "table", Instructions: "Talk to each other.", Scope: []string{"party", "free-form"}},
	}
	for style, want := range map[promptscope.Style]string{promptscope.Narrative: "narrator", promptscope.FreeForm: "table"} {
		got, err := mapInstructionSets(sets, style)
		if err != nil || len(got) != 2 || got[0].Name != "world" || got[1].Name != want {
			t.Fatalf("%s: %+v, %v", style, got, err)
		}
		if want == "narrator" && got[1].Scope.Includes(promptscope.Party) {
			t.Fatal("the narrator's instruction reaches the party")
		}
	}
}
