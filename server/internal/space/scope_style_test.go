package space

import (
	"testing"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/promptscope"
	"chronicles-decree/server/internal/scroll"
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

func TestNarratorIsToldWhoRepliesThemselves(t *testing.T) {
	effective := map[string]any{"prompting": map[string]any{"party": map[string]any{"narrator": "{{party}} speak."}}}
	names := map[string]string{"0": "Rowan", "1": "Mira", "2": "Tam", "3": "Gone", "4": "Ash"}
	roster := scroll.PartyRoster{Names: names, Members: []scroll.PartyMember{
		{ID: "0", IsUser: true, Enabled: true},
		{ID: "1", CharacterID: "mira", Enabled: true},
		{ID: "2", CharacterID: "tam"},
		{ID: "3", CharacterID: "deleted", Enabled: true},
		{ID: "4", Enabled: true},
	}}
	sheets := map[string]scroll.CharacterSheet{"mira": {}, "tam": {}}
	for name, c := range map[string]struct {
		settings map[string]any
		roster   scroll.PartyRoster
		want     string
	}{
		"muted and deleted left out": {nil, roster, "Mira, Ash speak."},
		"party off":                  {map[string]any{"party.enabled": false}, roster, ""},
		"free-form":                  {map[string]any{chat.SettingChatType: chat.TypeParty}, roster, ""},
		"alone":                      {nil, scroll.PartyRoster{Names: names, Members: roster.Members[:1]}, ""},
	} {
		if got := narratorInstruction(effective, c.settings, c.roster, sheets); got != c.want {
			t.Errorf("%s: %q, want %q", name, got, c.want)
		}
	}
}
