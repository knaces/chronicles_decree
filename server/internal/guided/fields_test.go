package guided_test

import (
	"maps"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"

	"chronicles-decree/server/internal/cardparts"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/universe"
)

// jsonFields are the names a type has in a card file; data stands for its own.
func jsonFields(types ...any) []string {
	var names []string
	for _, value := range types {
		kind := reflect.TypeOf(value)
		for i := range kind.NumField() {
			name, _, _ := strings.Cut(kind.Field(i).Tag.Get("json"), ",")
			if name != "" && name != "-" && name != "data" {
				names = append(names, name)
			}
		}
	}
	return names
}

const (
	own       = "the user's own record keeping, never in a prompt"
	otherStep = "has a guided step of its own"
	exact     = "must fit other parts of the card exactly, which weaker models get wrong"
	tuning    = "tuning the user does per entry"
	switchOn  = "the app switches a new instruction on; the rest is the user's choice"
)

// TestGuidedSchemasFollowTheCards fails when a card gains, loses or renames a
// field and the guided step that writes it does not: a field is asked for, or it
// is listed here with the reason why not.
func TestGuidedSchemasFollowTheCards(t *testing.T) {
	instruction := map[string]string{"default_toggle": switchOn, "required": switchOn}
	entry := map[string]string{"id": "the app writes it when an entry is renamed", "position": "the app puts new entries at the end"}
	spec := map[string]string{
		"enabled": tuning, "transient": tuning, "priority": tuning, "ignore_budget": tuning, "surfaces": tuning,
		"scope": tuning, "turn_type": tuning, "on_turn_count": tuning, "probability": tuning,
		"probability_gate": tuning, "sticky": tuning, "cooldown": tuning,
		"note": "creator's notes, the user's own words",
	}
	match := map[string]string{"match_turns": tuning, "match_token_window": tuning, "relevance": tuning}
	identity := map[string]string{"created_date": own, "created_by": own, "version": own}
	with := func(leftOut map[string]string) map[string]string {
		maps.Copy(leftOut, identity)
		return leftOut
	}
	checks := []struct {
		kind, path string
		fields     []string
		leftOut    map[string]string
	}{
		{"universe", "", jsonFields(universe.CardInput{}, universe.CardData{}), with(map[string]string{
			"scenarios": otherStep, "lorebook": otherStep, "characters": otherStep,
			"regex": exact, "extensions": exact,
			"voice":                 "depends on the speech provider",
			"world_turn":            "replaces the profile's instruction for a free-form party; the user's choice",
			"lorebook_default_off":  "a setting for new chats",
			"characters_default_on": "a setting for new chats",
		})},
		{"universe", "instructions", jsonFields(cardparts.InstructionSet{}), instruction},
		{"universe", "post_instructions", jsonFields(cardparts.InstructionSet{}), instruction},
		{"scenario", "", jsonFields(universe.Scenario{}), map[string]string{
			"greetings": otherStep, "cover": "names a picture of the gallery, which the AI does not see",
		}},
		{"greeting", "", []string{"greetings"}, nil},
		{"character", "", jsonFields(character.SheetInput{}, character.SheetData{}), with(map[string]string{
			"entries": otherStep, "regex": exact, "extensions": exact,
			"voice":             "depends on the speech provider",
			"post_instructions": "for expressions over stored values, which are left out",
		})},
		{"character", "instructions", jsonFields(cardparts.InstructionSet{}), map[string]string{
			"default_toggle": switchOn, "required": switchOn, "note": "the instruction is a line itself",
		}},
		{"lorebook", "", jsonFields(lorebook.BundleItem{}), map[string]string{"created_by": own, "version": own}},
		{"lorebook", "entries", jsonFields(universe.LoreEntry{}), entry},
		{"lorebook", "entries.spec", jsonFields(lore.Spec{}), spec},
		{"lorebook", "entries.spec.match", jsonFields(lore.MatchSpec{}), match},
		{"lore_entry", "", jsonFields(universe.LoreEntry{}), entry},
		{"lore_entry", "spec", jsonFields(lore.Spec{}), spec},
		{"lore_entry", "spec.match", jsonFields(lore.MatchSpec{}), match},
		{"document", "", []string{"entries"}, nil},
		{"document", "entries", jsonFields(universe.LoreEntry{}), entry},
		{"document", "entries.spec", jsonFields(lore.Spec{}), spec},
		{"document", "entries.spec.match", jsonFields(lore.MatchSpec{}), match},
	}
	shipped, err := defaults.Load(filepath.Join("..", "..", "defaults"))
	if err != nil {
		t.Fatal(err)
	}
	defines := map[string]defaults.GuidedDefine{}
	for _, define := range shipped.GuidedDefines() {
		defines[define.Kind] = define
	}
	for _, check := range checks {
		define := defines[check.kind]
		schema := any(define.Schema)
		for _, step := range strings.FieldsFunc(check.path, func(r rune) bool { return r == '.' }) {
			schema = schema.(map[string]any)["properties"].(map[string]any)[step]
			if items, ok := schema.(map[string]any)["items"]; ok {
				schema = items
			}
		}
		asked := schema.(map[string]any)["properties"].(map[string]any)
		where := strings.TrimSuffix(check.kind+" "+check.path, " ")
		for name, raw := range asked {
			if !slices.Contains(check.fields, name) {
				t.Errorf("%s asks for %q, which the card does not have", where, name)
			}
			_, described := raw.(map[string]any)["description"]
			if !described && !regexp.MustCompile(`\b`+name+`\b`).MatchString(define.Template) {
				t.Errorf("%s asks for %q without saying what it is", where, name)
			}
		}
		for _, name := range check.fields {
			_, isAsked := asked[name]
			if _, left := check.leftOut[name]; isAsked == left {
				t.Errorf("%s: %q must be asked for or left out with a reason, one of them", where, name)
			}
		}
		for name := range check.leftOut {
			if !slices.Contains(check.fields, name) {
				t.Errorf("%s leaves out %q, which the card no longer has", where, name)
			}
		}
	}
}
