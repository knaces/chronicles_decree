package guided

import (
	"testing"
)

func validUniverseArtifact() map[string]any {
	return map[string]any{
		"name":       "Ember",
		"note":       "A city of ash",
		"created_by": "guided",
		"version":    "1",
		"tags":       []any{"fantasy", "city", "ash"},
		"instructions": []any{
			map[string]any{"name": "core_premise", "instructions": "Set the scene."},
			map[string]any{"name": "pacing_rule", "instructions": "Keep turns short."},
		},
		"post_instructions": []any{
			map[string]any{"name": "agency_guard", "instructions": "Never speak for {{user}}."},
		},
	}
}

func validScenarioArtifact() map[string]any {
	return map[string]any{
		"name":        "Harbor",
		"note":        "Chase scene",
		"instruction": "A rain-soaked harbor at night.",
	}
}

func validGreetingArtifact() map[string]any {
	return map[string]any{"greetings": []any{"Hello {{user}}.", "Welcome back."}}
}

func validCharacterArtifact() map[string]any {
	return map[string]any{
		"name":        "Mara",
		"note":        "Innkeeper",
		"created_by":  "guided",
		"version":     "1",
		"tags":        []any{"fantasy", "mentor", "innkeeper"},
		"persona":     false,
		"appearance":  "Broad woman, grey braid, flour-dusted apron",
		"personality": "Plain spoken",
		"example":     "Mara: You look tired.",
		"description": map[string]any{
			"content": "A careful innkeeper who notices everything.",
		},
	}
}

func loreEntry(key, description string, keywords ...any) map[string]any {
	return map[string]any{"key": key, "spec": map[string]any{
		"description": description, "match": map[string]any{"keyword": map[string]any{"list": keywords}},
	}}
}

func validLorebookArtifact() map[string]any {
	return map[string]any{
		"name": "Ember lore", "created_by": "guided", "version": "1",
		"tags":    []any{"fantasy", "city", "ash"},
		"entries": []any{loreEntry("Harbor Guild", "The Harbor Guild taxes every ship.", "Harbor Guild", "guildmaster"), loreEntry("Ashfall", "Ash falls every night.")},
	}
}

func TestBuiltinKindSpecsValidateArtifacts(t *testing.T) {
	specs := map[string]KindSpec{}
	for _, spec := range builtinKindSpecs() {
		specs[spec.Kind] = spec
	}
	valid := map[string]map[string]any{
		"universe":   validUniverseArtifact(),
		"scenario":   validScenarioArtifact(),
		"greeting":   validGreetingArtifact(),
		"character":  validCharacterArtifact(),
		"lorebook":   validLorebookArtifact(),
		"lore_entry": loreEntry("Harbor Guild", "The Harbor Guild taxes every ship.", "guildmaster"),
	}
	for kind, artifact := range valid {
		if errs := specs[kind].Validate(artifact); len(errs) != 0 {
			t.Fatalf("%s valid artifact rejected: %+v", kind, errs)
		}
	}

	invalid := []struct {
		name  string
		kind  string
		patch func(map[string]any)
		path  string
	}{
		{
			name: "universe missing post instruction",
			kind: "universe",
			patch: func(a map[string]any) {
				a["post_instructions"] = []any{}
			},
			path: "post_instructions",
		},
		{
			name: "universe duplicate instruction name",
			kind: "universe",
			patch: func(a map[string]any) {
				a["post_instructions"] = []any{
					map[string]any{"name": "core_premise", "instructions": "Duplicate."},
				}
			},
			path: "post_instructions[0].name",
		},
		{
			name:  "universe uppercase tag",
			kind:  "universe",
			patch: func(a map[string]any) { a["tags"] = []any{"Fantasy", "city", "ash"} },
			path:  "tags[0]",
		},
		{
			name:  "scenario missing instruction",
			kind:  "scenario",
			patch: func(a map[string]any) { a["instruction"] = " " },
			path:  "instruction",
		},
		{
			name:  "greeting empty list",
			kind:  "greeting",
			patch: func(a map[string]any) { a["greetings"] = []any{} },
			path:  "greetings",
		},
		{
			name:  "greeting blank entry",
			kind:  "greeting",
			patch: func(a map[string]any) { a["greetings"] = []any{"ok", "  "} },
			path:  "greetings[1]",
		},
		{
			name: "character missing description content",
			kind: "character",
			patch: func(a map[string]any) {
				a["description"] = map[string]any{"content": "  "}
			},
			path: "description.content",
		},
		{
			name: "character missing description block",
			kind: "character",
			patch: func(a map[string]any) {
				delete(a, "description")
			},
			path: "description",
		},
		{
			name:  "lorebook without entries",
			kind:  "lorebook",
			patch: func(a map[string]any) { a["entries"] = []any{} },
			path:  "entries",
		},
		{
			name: "lorebook duplicate key",
			kind: "lorebook",
			patch: func(a map[string]any) {
				a["entries"] = []any{loreEntry("Ashfall", "One."), loreEntry("ashfall", "Two.")}
			},
			path: "entries[1].key",
		},
		{
			name:  "lorebook blank text",
			kind:  "lorebook",
			patch: func(a map[string]any) { a["entries"] = []any{loreEntry("Ashfall", " ", "ash")} },
			path:  "entries[0].spec",
		},
		{
			name:  "lore entry without a title",
			kind:  "lore_entry",
			patch: func(a map[string]any) { a["key"] = " " },
			path:  "key",
		},
		{
			name:  "lore entry blank text",
			kind:  "lore_entry",
			patch: func(a map[string]any) { a["spec"] = map[string]any{"description": " "} },
			path:  "spec",
		},
	}
	for _, tc := range invalid {
		t.Run(tc.name, func(t *testing.T) {
			artifact := valid[tc.kind]
			clone := map[string]any{}
			for key, value := range artifact {
				clone[key] = value
			}
			tc.patch(clone)
			errs := specs[tc.kind].Validate(clone)
			if len(errs) == 0 {
				t.Fatalf("invalid %s artifact accepted", tc.kind)
			}
			found := false
			for _, fe := range errs {
				if fe.Path == tc.path {
					found = true
					break
				}
			}
			if !found {
				t.Fatalf("%s errors = %+v, want path %q", tc.kind, errs, tc.path)
			}
		})
	}
}

func TestFormatContextNormalizesLineEndingsAndTrim(t *testing.T) {
	if got := formatContext("  a\r\nb\rc  \n"); got != "a\nb\nc" {
		t.Fatalf("formatContext = %q", got)
	}
	if got := formatContext("  "); got != "" {
		t.Fatalf("blank formatContext = %q", got)
	}
}
