package space

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/extensions"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/regex"
	"chronicles-decree/server/internal/universe"
)

func readCardExample(t *testing.T, kind string) bundle.JSONBundle {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "docs", "generated", "example-"+kind+".json"))
	if err != nil {
		t.Fatal(err)
	}
	b, err := bundle.DecodeJSON(raw, kind)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// checkFields reports every JSON field of typ that no example value has.
// The shapes behind raw JSON fields are given by path.
func checkFields(t *testing.T, path string, typ reflect.Type, values []any, raw map[string]reflect.Type) {
	t.Helper()
	if known, ok := raw[path]; ok {
		typ = known
		if typ == nil {
			return
		}
	}
	for typ.Kind() == reflect.Pointer {
		typ = typ.Elem()
	}
	if typ.Kind() == reflect.Slice {
		var items []any
		for _, value := range values {
			if list, ok := value.([]any); ok {
				items = append(items, list...)
			}
		}
		checkFields(t, path+"[]", typ.Elem(), items, raw)
		return
	}
	if typ.Kind() != reflect.Struct {
		return
	}
	for i := range typ.NumField() {
		field := typ.Field(i)
		if field.Anonymous {
			checkFields(t, path, field.Type, values, raw)
			continue
		}
		name, _, _ := strings.Cut(field.Tag.Get("json"), ",")
		if name == "" || name == "-" {
			continue
		}
		at := strings.TrimPrefix(path+"."+name, ".")
		if known, ok := raw[at]; ok && known == nil {
			continue
		}
		var found []any
		for _, value := range values {
			if object, ok := value.(map[string]any); ok {
				if child, ok := object[name]; ok {
					found = append(found, child)
				}
			}
		}
		if len(found) == 0 {
			t.Errorf("server/docs/cards does not explain %s", at)
			continue
		}
		checkFields(t, at, field.Type, found, raw)
	}
}

// The hand-written card references name every field the server accepts, import
// as they are, and their inventory works.
func TestCardReferences(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	spec := reflect.TypeFor[lore.Spec]()
	for _, tc := range []struct {
		kind string
		typ  reflect.Type
		raw  map[string]reflect.Type
	}{
		// nil leaves a path out: description and notes share the fields of an
		// entry's spec.
		{"character", reflect.TypeFor[character.SheetInput](), map[string]reflect.Type{
			"data.description": nil, "data.notes": nil, "data.entries[].spec": spec,
		}},
		// Lore specs are explained in the character file, and so is what a
		// bundled character has besides its key: the character example counts
		// as one here. Post instructions have the shape of instructions;
		// enabled and raw are not card fields.
		{"universe", reflect.TypeFor[universe.CardInput](), map[string]reflect.Type{
			"data.lorebook[].spec": nil, "data.post_instructions[]": nil,
			"data.characters[].data.description": nil, "data.characters[].data.notes": nil,
			"data.characters[].data.entries[].spec": nil,
			"data.regex":                            reflect.TypeFor[ruleSetFields](),
			"data.extensions[]":                     reflect.TypeFor[extensions.Definition](),
			"data.extensions[].enabled":             nil, "data.extensions[].raw": nil,
		}},
	} {
		b := readCardExample(t, tc.kind)
		var item any
		if err := json.Unmarshal(b.Items[0], &item); err != nil {
			t.Fatal(err)
		}
		if tc.kind == "universe" {
			mergeRules(item)
		}
		checked := item
		if tc.kind == "universe" {
			checked = withCharacter(t, item, readCardExample(t, "character").Items[0])
		}
		checkFields(t, "", tc.typ, []any{checked}, tc.raw)
		res, err := sp.Catalog.ImportBundle(ctx, b, library.ModeSkip)
		if err != nil {
			t.Fatalf("import %s: %v", tc.kind, err)
		}
		if res.Tally.Added != 1 {
			t.Fatalf("import %s = %+v", tc.kind, res)
		}
	}
	cards, err := sp.Universes.List(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var card universe.Card
	for _, c := range cards {
		if c.DisplayName == "Inventory Example" {
			card = c
		}
	}
	created, err := sp.CreateChat(ctx, chat.CreateInput{Name: "Bag", UniverseID: card.ID, Scenario: "old mill"}, []string{"guide"})
	if err != nil {
		t.Fatal(err)
	}
	if got := memberNames(t, sp, created.ID); got != "Bram" {
		t.Errorf("party = %q, want the bundled character", got)
	}
	var rules regex.RuleSet
	if err := json.Unmarshal(card.Data.Regex, &rules); err != nil {
		t.Fatal(err)
	}
	engine, errs := regex.CompileSet(rules, "User", "Inventory Example")
	if len(errs) > 0 {
		t.Fatal(errs)
	}
	reply := func(text string) chat.Row {
		t.Helper()
		if _, err := sp.Chat.AppendRow(ctx, created.ID, chat.RowInput{Role: "user", Text: "go"}); err != nil {
			t.Fatal(err)
		}
		shown, cmds := engine.ApplyResponse(text, regex.TargetToUserResponse)
		if strings.Contains(shown, "[") || strings.Contains(shown, "plan") {
			t.Errorf("shown text %q keeps hidden parts", shown)
		}
		row, err := sp.Chat.AppendRow(ctx, created.ID, chat.RowInput{Role: "assistant", Text: shown})
		if err != nil {
			t.Fatal(err)
		}
		for _, cmd := range cmds {
			if _, err := sp.Commands.Execute(ctx, cmd.Text, commands.RequestMeta{ChatID: created.ID,
				Context: commands.ContextGenerated, Reply: commands.ReplyContext{RowID: row.ID}}); err != nil {
				t.Errorf("%s: %v", cmd.Text, err)
			}
		}
		return row
	}
	want := func(step, items string) {
		t.Helper()
		values, err := sp.Extensions.StoreValues(ctx, created.ID)
		if err != nil {
			t.Fatal(err)
		}
		if got, _ := json.Marshal(values["items"]); string(got) != items {
			t.Errorf("%s: %s, want %s", step, got, items)
		}
	}
	want("start", `{"torch":{"qty":2}}`)
	first := reply(`<plan>loot</plan>A shelf. [+2 healing potion][+1 Bram's "old" key]`)
	want("gained", `{"Bram's \"old\" key":{"qty":1},"healing potion":{"qty":2},"torch":{"qty":2}}`)
	second := reply(`Dark. [-2 torch][-1 rope]`)
	want("lost", `{"Bram's \"old\" key":{"qty":1},"healing potion":{"qty":2}}`)
	if err := sp.Chat.DeleteRow(ctx, created.ID, first.ID, first.Revision); err != nil {
		t.Fatal(err)
	}
	want("older reply deleted", `{}`)
	if err := sp.Chat.DeleteRow(ctx, created.ID, second.ID, second.Revision); err != nil {
		t.Fatal(err)
	}
	want("newest reply deleted", `{"torch":{"qty":2}}`)
}

// withCharacter returns the card with one more bundled character.
func withCharacter(t *testing.T, card any, raw json.RawMessage) any {
	t.Helper()
	var sheet any
	if err := json.Unmarshal(raw, &sheet); err != nil {
		t.Fatal(err)
	}
	data := card.(map[string]any)["data"].(map[string]any)
	data["characters"] = append(data["characters"].([]any), sheet)
	return card
}

// ruleSetFields is one list of rules, so a field used by any section counts.
type ruleSetFields struct {
	Request  []regex.Rule `json:"request"`
	Response []any        `json:"response"`
	Display  []any        `json:"display"`
}

// mergeRules adds the response and display rules to the request list, because
// no single section may use every rule field.
func mergeRules(card any) {
	rules := card.(map[string]any)["data"].(map[string]any)["regex"].(map[string]any)
	all := rules["request"].([]any)
	for _, section := range []string{"response", "display"} {
		all = append(all, rules[section].([]any)...)
	}
	rules["request"] = all
}
