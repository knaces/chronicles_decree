package guided

import (
	"strings"
	"testing"

	"chronicles-decree/server/src/defaults"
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

func TestParseRejectsWrongShape(t *testing.T) {
	t.Parallel()
	if _, err := Parse(KindCharacter, `{"name":""}`); err == nil {
		t.Fatal("character without a name should fail")
	}
	if _, err := Parse(KindUniverse, `{"name":"x","instructions":[{"name":"a","instructions":""}]}`); err == nil {
		t.Fatal("universe with empty instruction text should fail")
	}
}
