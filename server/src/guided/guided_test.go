package guided

import (
	"path/filepath"
	"strings"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/universe"
)

func TestBuildUniverseTemplate(t *testing.T) {
	t.Parallel()
	msgs, err := Build(KindUniverse, "  a haunted lighthouse  ", defaults.GuidedPrompt{
		Template: "SHELL\n\n{{universe_schema}}\n\n{{IF UR:## User request}}",
		Schema:   `{"name":"x"}`,
	})
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	if len(msgs) != 2 || msgs[0].Role != "system" || msgs[1].Role != "user" {
		t.Fatalf("messages = %+v", msgs)
	}
	if !strings.Contains(msgs[0].Content, "SHELL") || !strings.Contains(msgs[0].Content, `{"name":"x"}`) {
		t.Fatalf("system lost template/schema: %q", msgs[0].Content)
	}
	if msgs[1].Content != "## User request\n\na haunted lighthouse" {
		t.Fatalf("user = %q", msgs[1].Content)
	}
	if _, err := Build(KindUniverse, "   ", defaults.GuidedPrompt{Template: "s", Schema: "x"}); err == nil {
		t.Fatal("empty brief should fail")
	}
}

func TestBuildCharacterKeepsLegacyShape(t *testing.T) {
	t.Parallel()
	msgs, err := Build(KindCharacter, "a rival", defaults.GuidedPrompt{
		System: "CHARACTER DESIGN", Schema: `{"name":"x"}`, User: "Brief:\n{{input}}",
	})
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	if len(msgs) != 2 || !strings.Contains(msgs[0].Content, "CHARACTER DESIGN") ||
		!strings.Contains(msgs[0].Content, `{"name":"x"}`) {
		t.Fatalf("messages = %+v", msgs)
	}
	if msgs[1].Content != "Brief:\na rival" {
		t.Fatalf("user = %q", msgs[1].Content)
	}
}

const scenarioTemplate = `TASK
{{METADATA}}
{{INSTRUCTIONS}}
{{IF L:### Lore}}
{{LORE}}
{{IF C:### Cast}}
{{CHARACTERS}}
{{IF EXAMPLE:### Examples}}
{{EXAMPLES}}
## Shape
{{scenario_schema}}
Keep {{user}} literal.
{{IF UR:## Request}}`

func TestBuildScenarioVariablesAndOrder(t *testing.T) {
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
		IncludeLore: true,
		Lore: map[string]lorebooks.Spec{
			"bell": {Description: "The bell rings before storms."},
		},
		IncludeCharacters: true,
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
		Template: scenarioTemplate, Schema: `{"name":"x"}`,
	}, source)
	if err != nil {
		t.Fatalf("BuildScenario: %v", err)
	}
	if len(msgs) != 2 || msgs[0].Role != "system" || msgs[1].Role != "user" {
		t.Fatalf("messages = %+v", msgs)
	}
	system := msgs[0].Content
	order := []string{
		"Glass Harbor",
		"Base instruction sets",
		"Post instructions",
		"### Lore",
		"### Cast",
		"### Examples",
		"## Shape",
	}
	last := -1
	for _, part := range order {
		index := strings.Index(system, part)
		if index < 0 {
			t.Fatalf("system missing %q:\n%s", part, system)
		}
		if index <= last {
			t.Fatalf("%q out of order:\n%s", part, system)
		}
		last = index
	}
	for _, want := range []string{"Keep the harbor moving.", "End on a hook.", "The bell rings before storms.", "The harbor pilot."} {
		if !strings.Contains(system, want) {
			t.Fatalf("system missing %q:\n%s", want, system)
		}
	}
	if !strings.Contains(system, "{{user}}") {
		t.Fatalf("runtime macro was expanded:\n%s", system)
	}
	if strings.Contains(system, "fourth") || strings.Contains(system, "Never sent.") {
		t.Fatalf("example clamp failed:\n%s", system)
	}
	if msgs[1].Content != "## Request\n\na fogbound arrival" {
		t.Fatalf("user = %q", msgs[1].Content)
	}
}

func TestBuildScenarioOmitsEmptyOptionalSections(t *testing.T) {
	t.Parallel()
	msgs, err := BuildScenario("brief", defaults.GuidedPrompt{
		Template: scenarioTemplate, Schema: "schema",
	}, ScenarioSource{Universe: ScenarioUniverse{Name: "Narrow"}})
	if err != nil {
		t.Fatalf("BuildScenario: %v", err)
	}
	system := msgs[0].Content
	for _, absent := range []string{"### Lore", "### Cast", "### Examples"} {
		if strings.Contains(system, absent) {
			t.Fatalf("unexpected %q:\n%s", absent, system)
		}
	}
	if !strings.Contains(system, "Base instruction sets") || !strings.Contains(system, "## Shape") {
		t.Fatalf("required sections missing:\n%s", system)
	}
}

func TestBuildGreeting(t *testing.T) {
	t.Parallel()
	msgs, err := BuildGreeting("", defaults.GuidedPrompt{
		Template: `META
{{METADATA}}
SCENARIO
{{SCENARIO}}
{{IF EXISTING:### Existing}}
{{EXISTING_GREETINGS}}
{{greeting_schema}}
{{IF UR:## Request}}`,
		Schema: `{"first_messages":[]}`,
	}, GreetingSource{
		Universe: ScenarioUniverse{Name: "Harbor"},
		Scenario: &universe.Scenario{Name: "low_tide", Instruction: "Fog."},
		Existing: []string{"The bell rings."},
	})
	if err != nil {
		t.Fatalf("BuildGreeting: %v", err)
	}
	system := msgs[0].Content
	for _, want := range []string{"Harbor", "low_tide", "Fog.", "The bell rings.", "### Existing"} {
		if !strings.Contains(system, want) {
			t.Fatalf("system missing %q:\n%s", want, system)
		}
	}
	if !strings.Contains(msgs[1].Content, "Write the opening greetings") {
		t.Fatalf("default request missing: %q", msgs[1].Content)
	}
}

func TestShippedGuidedTemplatesRender(t *testing.T) {
	t.Parallel()
	d, err := defaults.Load(filepath.Join("..", "..", "..", "defaults"))
	if err != nil {
		t.Fatalf("defaults.Load: %v", err)
	}
	universeMsgs, err := Build(KindUniverse, "a fogbound harbor with a missing keeper", d.User.Guided.Universe)
	if err != nil {
		t.Fatalf("universe: %v", err)
	}
	source := ScenarioSource{
		Universe: ScenarioUniverse{
			Name:             "7L7_Glass Harbor",
			Instructions:     []universe.InstructionSet{{Name: "core", Instructions: "Keep the harbor moving."}},
			PostInstructions: []universe.InstructionSet{{Name: "guard", Instructions: "End on a hook."}},
		},
		IncludeLore:       true,
		IncludeCharacters: true,
		Lore:              map[string]lorebooks.Spec{"bell": {Description: "The bell rings before storms."}},
		Characters:        []universe.CharacterCard{{Name: "Mira", Description: character.Entry{Content: "The harbor pilot."}}},
		Examples:          []universe.Scenario{{Name: "low_tide", Instruction: "Fog.", FirstMessages: []string{"The bell rings."}}},
	}
	scenarioMsgs, err := BuildScenario("a quiet late-night arrival", d.User.Guided.Scenario, source)
	if err != nil {
		t.Fatalf("scenario: %v", err)
	}
	greetingMsgs, err := BuildGreeting("", d.User.Guided.Greeting, GreetingSource{
		Universe: source.Universe,
		Scenario: &universe.Scenario{Name: "low_tide", Instruction: "Fog."},
		Existing: []string{"The bell rings."},
	})
	if err != nil {
		t.Fatalf("greeting: %v", err)
	}
	banned := []string{
		"{{IF ", "{{scenario_schema}}", "{{universe_schema}}", "{{greeting_schema}}",
		"{{METADATA}}", "{{INSTRUCTIONS}}", "{{LORE}}", "{{CHARACTERS}}",
		"{{EXAMPLES}}", "{{SCENARIO}}", "{{EXISTING_GREETINGS}}", "{{USER_REQUEST}}",
	}
	for name, messages := range map[string][]api.Message{
		"universe": universeMsgs, "scenario": scenarioMsgs, "greeting": greetingMsgs,
	} {
		if len(messages) != 2 || messages[0].Role != "system" || messages[1].Role != "user" {
			t.Fatalf("%s messages = %+v", name, messages)
		}
		joined := messages[0].Content + "\n" + messages[1].Content
		for _, token := range banned {
			if strings.Contains(joined, token) {
				t.Fatalf("%s still contains %q:\n%s", name, token, joined)
			}
		}
		if strings.TrimSpace(messages[1].Content) == "" {
			t.Fatalf("%s user message is empty", name)
		}
	}
	if !strings.Contains(scenarioMsgs[0].Content, "Lorebook Context") ||
		!strings.Contains(scenarioMsgs[0].Content, "Character Context") {
		t.Fatalf("scenario references missing:\n%s", scenarioMsgs[0].Content)
	}
	if !strings.Contains(scenarioMsgs[1].Content, "a quiet late-night arrival") {
		t.Fatalf("scenario brief missing:\n%s", scenarioMsgs[1].Content)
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
		t.Fatal("missing value should fail")
	}
	raw, err = ExtractJSON("Use the {template} like this:\n{\"name\":\"A\"}")
	if err != nil || string(raw) != `{"name":"A"}` {
		t.Fatalf("preamble braces: %s, %v", raw, err)
	}
	raw, err = ExtractJSON("[\"one\", \"two\"]")
	if err != nil || string(raw) != `["one", "two"]` {
		t.Fatalf("array: %s, %v", raw, err)
	}
}

func TestParseUniverseShellDropsLaterSteps(t *testing.T) {
	t.Parallel()
	text := `{"name":"7L7_Lighthouse","note":"n","tags":["mystery"],
		"instructions":[{"name":"core","note":"n","instructions":"Keep the light.","required":true}],
		"post_instructions":[{"name":"guard","instructions":"End on a hook.","required":true}],
		"scenarios":[{"name":"arrival","instruction":"Foggy.","first_messages":["The door creaks."]}],
		"lorebook":{"bell":{"description":"Rings."}}}`
	res, err := Parse(KindUniverse, text)
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if res.Name != "Lighthouse" || res.Universe == nil || res.Universe.Name != "Lighthouse" {
		t.Fatalf("result = %+v", res)
	}
	if len(res.Universe.Scenarios) != 0 || len(res.Universe.Lorebook) != 0 {
		t.Fatalf("later-step data leaked: %+v", res.Universe)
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
		t.Fatalf("description lost: %+v", res.Character)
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
	if len(res.Scenario.FirstMessages) != 0 {
		t.Fatalf("scenario scope must be greeting-free: %+v", res.Scenario.FirstMessages)
	}
	if _, err := ParseScenario(`{"name":"x"}`, nil); err != nil {
		t.Fatalf("greeting-free scenario should pass: %v", err)
	}
	if _, err := ParseScenario(`{"name":"","first_messages":["hi"]}`, nil); err == nil {
		t.Fatal("scenario without a name should fail")
	}
}

func TestParseScenarioAcceptsOneItemEnvelope(t *testing.T) {
	t.Parallel()
	res, err := ParseScenario(`{"scenarios":[{"name":"one","first_messages":["hi"]}]}`, nil)
	if err != nil || res.Scenario == nil || res.Name != "one" {
		t.Fatalf("result = %+v, %v", res, err)
	}
	if len(res.Scenario.FirstMessages) != 0 {
		t.Fatalf("envelope greetings leaked: %+v", res.Scenario.FirstMessages)
	}
	if _, err := ParseScenario(`{"scenarios":[{"name":"one"},{"name":"two"}]}`, nil); err == nil {
		t.Fatal("multi-scenario envelope should fail")
	}
}

func TestParseGreetings(t *testing.T) {
	t.Parallel()
	res, err := ParseGreetings(`{"first_messages":[" one ","", "one", "two", "three", "four", "five", "six", "seven"]}`)
	if err != nil {
		t.Fatalf("ParseGreetings: %v", err)
	}
	if len(res.Greetings) != 6 || res.Greetings[0] != "one" {
		t.Fatalf("greetings = %+v", res.Greetings)
	}
	if res, err := ParseGreetings(`["first", "second"]`); err != nil || len(res.Greetings) != 2 {
		t.Fatalf("bare array should be accepted: %+v, %v", res, err)
	}
	if _, err := ParseGreetings(`{"first_messages":[]}`); err == nil {
		t.Fatal("empty greetings should fail")
	}
}

func TestReserveLeavesRoomForAllScopes(t *testing.T) {
	t.Parallel()
	for _, kind := range []Kind{KindUniverse, KindCharacter, KindScenario, KindGreeting} {
		if got := Reserve(kind); got < 4096 {
			t.Fatalf("Reserve(%q) = %d; want at least 4096", kind, got)
		}
	}
}

func TestDocumentationCoversEveryScope(t *testing.T) {
	t.Parallel()
	doc := Documentation()
	if doc.Marker == "" || len(doc.Macros) == 0 {
		t.Fatalf("catalog = %+v", doc)
	}
	for _, kind := range []Kind{KindUniverse, KindScenario, KindGreeting} {
		found := false
		for _, scope := range doc.Scopes {
			if scope.Kind == kind && len(scope.Variables) > 0 {
				found = true
			}
		}
		if !found {
			t.Fatalf("scope %q missing from catalog", kind)
		}
	}
}
