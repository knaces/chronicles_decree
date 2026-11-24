package guided

import (
	"strings"
	"testing"

	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/universe"
)

func TestBuildIncludesPurposeStructureAndInput(t *testing.T) {
	t.Parallel()
	msgs, err := Build(KindUniverse, "  a haunted lighthouse  ", defaults.GuidedPrompt{
		System: "MACRO DESIGN", Schema: `{"name":"x"}`, User: "Brief:\n{{input}}",
	})
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	if len(msgs) != 2 || msgs[0].Role != "system" || msgs[1].Role != "user" {
		t.Fatalf("messages = %+v", msgs)
	}
	if !strings.Contains(msgs[0].Content, "MACRO DESIGN") ||
		!strings.Contains(msgs[0].Content, `{"name":"x"}`) {
		t.Fatalf("system lost purpose/structure: %q", msgs[0].Content)
	}
	if !strings.Contains(msgs[1].Content, "a haunted lighthouse") ||
		strings.Contains(msgs[1].Content, "{{input}}") {
		t.Fatalf("user input = %q", msgs[1].Content)
	}
	if _, err := Build(KindUniverse, "   ", defaults.GuidedPrompt{System: "s", Schema: "x"}); err == nil {
		t.Fatal("empty brief should fail")
	}
}

func TestExtractJSONToleratesFencesAndProse(t *testing.T) {
	t.Parallel()
	text := "Sure, here it is:\n```json\n{\"name\":\"A {B} C\",\"n\":1}\n```\nHope that helps."
	raw, err := ExtractJSON(text)
	if err != nil {
		t.Fatalf("ExtractJSON: %v", err)
	}
	if string(raw) != `{"name":"A {B} C","n":1}` {
		t.Fatalf("raw = %s", raw)
	}
	if _, err := ExtractJSON("no object here"); err == nil {
		t.Fatal("missing object should fail")
	}
	// Braces in the preamble are skipped until a real object parses.
	raw, err = ExtractJSON("Use the {template} like this:\n{\"name\":\"A\"}")
	if err != nil || string(raw) != `{"name":"A"}` {
		t.Fatalf("preamble braces: %s, %v", raw, err)
	}
}

func TestParseUniverseDraft(t *testing.T) {
	t.Parallel()
	text := `{"name":"7L7_Lighthouse","note":"n","tags":["mystery"],
		"instructions":[{"name":"core","note":"n","instructions":"Keep the light.","required":true}],
		"post_instructions":[{"name":"guard","instructions":"End on a hook.","required":true}],
		"scenarios":[{"name":"arrival","note":"n","instruction":"Foggy.","first_messages":["The door creaks."]}]}`
	res, err := Parse(KindUniverse, text)
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if res.Name != "Lighthouse" || res.Universe == nil || res.Universe.Name != "Lighthouse" {
		t.Fatalf("result = %+v", res)
	}
	if len(res.Universe.Scenarios) != 1 || res.Universe.Scenarios[0].FirstMessages[0] == "" {
		t.Fatalf("scenario = %+v", res.Universe.Scenarios)
	}
}

func TestParseCharacterDraft(t *testing.T) {
	t.Parallel()
	text := `{"name":"7L7_Mara Voss","note":"owner","tags":["sharp"],
		"description":{"content":"Runs the bar."},"notes":{"content":"Wipes the same glass."}}`
	res, err := Parse(KindCharacter, text)
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if res.Name != "Mara Voss" || res.Character == nil || res.Character.Name != "Mara Voss" {
		t.Fatalf("result = %+v", res)
	}
	if res.Character.ID != 0 || res.Character.Source != "" {
		t.Fatalf("draft leaked entity fields: %+v", res.Character)
	}
	if res.Character.Description.Content != "Runs the bar." {
		t.Fatalf("description lost: %+v", res.Character.Description)
	}
}

func TestBuildScenarioOrdersReferencesAndSchematic(t *testing.T) {
	t.Parallel()
	source := ScenarioSource{
		Universe: ScenarioUniverse{
			Name: "7L7_Glass Harbor",
			Note: "harbor mystery",
			Instructions: []universe.InstructionSet{{
				Name: "core", Instructions: "Keep the harbor moving.",
			}},
			PostInstructions: []universe.InstructionSet{{
				Name: "guard", Instructions: "End on a hook.",
			}},
		},
		Lore: map[string]lorebooks.Spec{
			"bell": {Description: "The bell rings before storms."},
		},
		Characters: []universe.CharacterCard{{
			Name: "Mira", Description: character.Entry{Content: "The harbor pilot."},
		}},
		Examples: []universe.Scenario{
			{Name: "low_tide", Instruction: "Fog.", FirstMessages: []string{"The bell rings."}},
			{Name: "high_tide", Instruction: "Storm.", FirstMessages: []string{"The dock shakes."}},
			{Name: "night_watch", Instruction: "Dark.", FirstMessages: []string{"The lamp is out."}},
			{Name: "fourth", Instruction: "Hidden.", FirstMessages: []string{"Never sent."}},
		},
	}
	msgs, err := BuildScenario("a fogbound arrival", defaults.GuidedPrompt{
		System: "PURPOSE AND FRAME",
		Schema: `{"name":"x"}`,
		User:   "Draft exactly one scenario. Return only JSON.",
	}, source)
	if err != nil {
		t.Fatalf("BuildScenario: %v", err)
	}
	if len(msgs) != 2 || msgs[0].Role != "system" || msgs[1].Role != "user" {
		t.Fatalf("messages = %+v", msgs)
	}
	if msgs[0].Content != "PURPOSE AND FRAME" {
		t.Fatalf("system = %q", msgs[0].Content)
	}
	user := msgs[1].Content
	order := []string{
		"Reference: Universe",
		"Base instruction sets",
		"Post instructions",
		"Reference: Lore",
		"Reference: Characters",
		"Reference: Example scenarios",
		"Scenario schematic",
		"User brief",
		"Draft exactly one scenario",
	}
	last := -1
	for _, part := range order {
		index := strings.Index(user, part)
		if index < 0 {
			t.Fatalf("user message missing %q:\n%s", part, user)
		}
		if index <= last {
			t.Fatalf("%q out of order:\n%s", part, user)
		}
		last = index
	}
	for _, want := range []string{"Keep the harbor moving.", "End on a hook.", "The bell rings before storms.", "The harbor pilot.", "a fogbound arrival"} {
		if !strings.Contains(user, want) {
			t.Fatalf("user message missing %q:\n%s", want, user)
		}
	}
	if strings.Contains(user, "fourth") || strings.Contains(user, "Never sent.") {
		t.Fatalf("example clamp failed:\n%s", user)
	}
}

func TestBuildScenarioOmitsEmptyOptionalSections(t *testing.T) {
	t.Parallel()
	msgs, err := BuildScenario("brief", defaults.GuidedPrompt{
		System: "purpose", Schema: "schema", User: "closing",
	}, ScenarioSource{Universe: ScenarioUniverse{Name: "Narrow"}})
	if err != nil {
		t.Fatalf("BuildScenario: %v", err)
	}
	user := msgs[1].Content
	for _, absent := range []string{"Reference: Lore", "Reference: Characters", "Reference: Example scenarios"} {
		if strings.Contains(user, absent) {
			t.Fatalf("unexpected %q:\n%s", absent, user)
		}
	}
	if !strings.Contains(user, "Reference: Universe") || !strings.Contains(user, "Scenario schematic") {
		t.Fatalf("required sections missing:\n%s", user)
	}
}

func TestParseScenarioSupportsTextBlocksAndRejectsCollisions(t *testing.T) {
	t.Parallel()
	text := `{"name":"fogbound","instruction":<<<Fog {and} "quotes" crawl over {{user}}'s pier.>>>,
		"first_messages":[<<<The bell rings.>>>]}`
	res, err := ParseScenario(text, []string{"core", "fogbound"})
	if err == nil {
		t.Fatalf("collision accepted: %+v", res)
	}
	res, err = ParseScenario(text, []string{"core"})
	if err != nil {
		t.Fatalf("ParseScenario: %v", err)
	}
	if res.Kind != KindScenario || res.Scenario == nil || res.Name != "fogbound" {
		t.Fatalf("result = %+v", res)
	}
	if res.Scenario.Instruction != `Fog {and} "quotes" crawl over {{user}}'s pier.` {
		t.Fatalf("instruction = %q", res.Scenario.Instruction)
	}
	if _, err := ParseScenario(`{"name":"x","first_messages":[" "]}`, nil); err == nil {
		t.Fatal("scenario without a greeting should fail")
	}
	if _, err := ParseScenario(`{"name":"","first_messages":["hi"]}`, nil); err == nil {
		t.Fatal("scenario without a name should fail")
	}
}

func TestParseRejectsWrongShape(t *testing.T) {
	t.Parallel()
	if _, err := Parse(KindCharacter, `{"name":""}`); err == nil {
		t.Fatal("character without a name should fail")
	}
	if _, err := Parse(KindUniverse, `{"name":"x","instructions":[{"name":"a","instructions":""}]}`); err == nil {
		t.Fatal("universe with empty instruction text should fail")
	}
}
