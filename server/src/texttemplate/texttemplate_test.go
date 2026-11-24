package texttemplate

import (
	"strings"
	"testing"
)

func TestRenderVariablesAndPassthrough(t *testing.T) {
	t.Parallel()
	system, user, err := Render("Task {{NAME}}\nUse {{user}} and {{SELF}}.\n{{IF UR:## Request}}", Options{
		Vars:         map[string]string{"name": "cards"},
		Flags:        map[string]bool{},
		Passthrough:  []string{"user", "self"},
		Request:      "make a card",
		RequireSplit: true,
	})
	if err != nil {
		t.Fatalf("Render: %v", err)
	}
	if system != "Task cards\nUse {{user}} and {{SELF}}." {
		t.Fatalf("system = %q", system)
	}
	if user != "## Request\n\nmake a card" {
		t.Fatalf("user = %q", user)
	}
}

func TestRenderConditionalLines(t *testing.T) {
	t.Parallel()
	source := "A\n{{IF L:### Lore}}\n{{LORE}}\n{{IF C:### Cast}}\n{{CHARACTERS}}\nB"
	_, user, err := Render(source, Options{
		Vars:         map[string]string{"LORE": "lore text", "CHARACTERS": ""},
		Flags:        map[string]bool{"L": true, "C": false},
		Request:      "brief",
		Split:        "UR",
		RequireSplit: false,
	})
	if err != nil {
		t.Fatalf("Render: %v", err)
	}
	if strings.Contains(user, "### Cast") || strings.Contains(user, "{{") {
		t.Fatalf("rendered = %q", user)
	}
}

func TestRenderSplitMarker(t *testing.T) {
	t.Parallel()
	system, user, err := Render("SYSTEM\n\n{{IF UR:## User request}}\ntail", Options{
		Vars:         map[string]string{},
		Flags:        map[string]bool{"UR": true},
		Request:      "hello",
		RequireSplit: true,
	})
	if err != nil {
		t.Fatalf("Render: %v", err)
	}
	if system != "SYSTEM" {
		t.Fatalf("system = %q", system)
	}
	if user != "## User request\n\nhello\n\ntail" {
		t.Fatalf("user = %q", user)
	}
}

func TestRenderNoRescanOfValues(t *testing.T) {
	t.Parallel()
	_, user, err := Render("{{IF UR:go}}\n{{TEXT}}\nend", Options{
		Vars:         map[string]string{"TEXT": "a {{user}} and {{missing}}"},
		Request:      "brief",
		RequireSplit: true,
	})
	if err != nil {
		t.Fatalf("Render: %v", err)
	}
	if !strings.Contains(user, "a {{user}} and {{missing}}") {
		t.Fatalf("user = %q", user)
	}
}

func TestRenderRejectsUnknownTagsAndMissingSplit(t *testing.T) {
	t.Parallel()
	if _, _, err := Render("{{NOPE}}", Options{}); err == nil {
		t.Fatal("unknown variable should fail")
	}
	if _, _, err := Render("{{IF L:x}}", Options{}); err != nil {
		t.Fatalf("conditional without split should render: %v", err)
	}
	if _, _, err := Render("plain", Options{RequireSplit: true, Request: "brief"}); err == nil {
		t.Fatal("missing split should fail")
	}
	if _, _, err := Render("{{IF UR:x}}", Options{RequireSplit: true, Request: "  "}); err == nil {
		t.Fatal("empty request should fail")
	}
	if _, _, err := Render("{{IF L}}", Options{}); err == nil {
		t.Fatal("missing colon should fail")
	}
}
