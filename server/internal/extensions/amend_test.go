package extensions

import (
	"encoding/json"
	"testing"

	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/library"
)

func TestAmendValue(t *testing.T) {
	const add, update = commands.StoreActionAdd, commands.StoreActionUpdate
	for _, tc := range []struct {
		name            string
		action          commands.StoreAction
		current, change string
		want            string // "" = refused
	}{
		{"subtract", add, `20`, `-10`, `10`},
		{"signed text", add, `20`, `"+5"`, `25`},
		{"sign apart", add, `20`, `"- 5"`, `15`},
		{"below zero", add, `3`, `-5`, `-2`},
		{"decimals", add, `0.1`, `0.2`, `0.3`},
		{"large whole numbers stay exact", add, `9007199254740993`, `1`, `9007199254740994`},
		{"nothing stored", add, ``, `5`, `5`},
		{"text on a number", add, `5`, `"sword"`, ``},
		{"number on a text", add, `"calm"`, `1`, ``},
		{"field", add, `{"hp":20,"mood":"calm"}`, `{"hp":-10}`, `{"hp":10,"mood":"calm"}`},
		{"nested field", add, `{"a":{"b":{"n":1,"k":2}}}`, `{"a":{"b":{"n":4}}}`, `{"a":{"b":{"k":2,"n":5}}}`},
		{"one bad field refuses all", add, `{"hp":20,"mood":"calm"}`, `{"hp":-10,"mood":1}`, ``},

		{"first item", add, ``, `"+ iron sword"`, `["iron sword"]`},
		{"append", add, `["rope"]`, `"iron sword"`, `["rope","iron sword"]`},
		{"second one counts", add, `["Iron Sword","rope"]`, `"+ iron  sword"`, `["Iron Sword x2","rope"]`},
		{"several at once", add, `["arrow x3"]`, `"+ arrow x20"`, `["arrow x23"]`},
		{"one of three", add, `["arrow x3"]`, `"- Arrow"`, `["arrow x2"]`},
		{"two of three", add, `["arrow x3"]`, `"- arrow x2"`, `["arrow"]`},
		{"more than there are", add, `["arrow x3","rope"]`, `"- arrow x9"`, `["rope"]`},
		{"not there", add, `["rope"]`, `"- lamp"`, `["rope"]`},
		{"many changes", add, `["rope","iron sword"]`, `["+ torch","- iron sword","+ torch","- rope"]`, `["torch x2"]`},
		{"near name removes", add, `["rusty iron sword","rope"]`, `"- the sword"`, `["rope"]`},
		{"exact name first", add, `["iron sword","sword"]`, `"- sword"`, `["iron sword"]`},
		{"two near names", add, `["iron sword","short sword"]`, `"- sword"`, `["iron sword","short sword"]`},
		{"part of a word is not near", add, `["string"]`, `"- ring"`, `["string"]`},
		{"near name does not add up", add, `["iron sword"]`, `"+ sword"`, `["iron sword","sword"]`},
		{"x2 without a space is a name", add, `["Model-x2"]`, `"+ Model-x2"`, `["Model-x2 x2"]`},

		{"update one field", update, `{"hp":20,"mood":"calm"}`, `{"mood":"angry"}`, `{"hp":20,"mood":"angry"}`},
		{"update nested", update, `{"a":{"b":1,"c":2}}`, `{"a":{"b":-5}}`, `{"a":{"b":-5,"c":2}}`},
		{"null removes a field", update, `{"hp":20,"mood":"calm"}`, `{"mood":null}`, `{"hp":20}`},
		{"update nothing stored", update, ``, `{"hp":20}`, `{"hp":20}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var current *string
			if tc.current != "" {
				current = &tc.current
			}
			got, err := amendValue(&Namespace{}, tc.action, current, json.RawMessage(tc.change))
			if (err != nil) != (tc.want == "") || string(got) != tc.want {
				t.Errorf("got %s, %v, want %s", got, err, tc.want)
			}
		})
	}
}

func TestSplitCount(t *testing.T) {
	for item, want := range map[string]struct {
		name  string
		count int
	}{
		"potion":          {"potion", 1},
		"potion x3":       {"potion", 3},
		"potion X12":      {"potion", 12},
		"potion \u00d72":  {"potion", 2},
		"potion (3)":      {"potion", 3},
		"potion(3)":       {"potion", 3},
		"3x potion":       {"potion", 3},
		"3 x red potion":  {"red potion", 3},
		"potion x0":       {"potion x0", 1},
		"potion (3 uses)": {"potion (3 uses)", 1},
		"sword (broken)":  {"sword (broken)", 1},
		"sword (+1)":      {"sword (+1)", 1},
		"sword (worn) x2": {"sword (worn)", 2},
		"Model-x2":        {"Model-x2", 1},
		"x2":              {"x2", 1},
		"3 potions":       {"potions", 3},
		"1 iron key":      {"iron key", 1},
		"7 League Boots":  {"7 League Boots", 1},
	} {
		if name, count := splitCount(item); name != want.name || count != want.count {
			t.Errorf("%q = %q, %d", item, name, count)
		}
	}
}

func TestPluralItems(t *testing.T) {
	ns := &Namespace{Name: "n"}
	held := `["key"]`
	got, err := amendValue(ns, commands.StoreActionAdd, &held, json.RawMessage(`["+ 2 torches", "+ torch", "- 1 torch", "+ glass", "- glas"]`))
	if err != nil || string(got) != `["key","torches x2","glass"]` {
		t.Fatalf("got %s, %v", got, err)
	}
}

func TestFieldDefaultsAndBounds(t *testing.T) {
	def, err := ValidateDefinition(json.RawMessage(`{"ext_uid":"demo","namespaces":[{"name":"stats","fields":[
		{"name":"hp","type":"integer","default":20,"min":0,"max":"max_hp"},
		{"name":"max_hp","type":"integer","default":20,"min":1},
		{"name":"xp","type":"integer","default":0,"min":0},
		{"name":"status","type":"string"}]}]}`))
	if err != nil {
		t.Fatal(err)
	}
	ns := &def.Namespaces[0]
	for _, tc := range []struct{ name, action, current, change, want string }{
		{"starts from the defaults", "add", ``, `{"hp":-6}`, `{"hp":14,"max_hp":20,"xp":0}`},
		{"stops at the minimum", "add", `{"hp":4,"max_hp":20,"xp":0}`, `{"hp":-10}`, `{"hp":0,"max_hp":20,"xp":0}`},
		{"stops at the maximum", "add", `{"hp":18,"max_hp":20,"xp":0}`, `{"hp":"+10"}`, `{"hp":20,"max_hp":20,"xp":0}`},
		{"no maximum", "add", `{"hp":18,"max_hp":20,"xp":990}`, `{"xp":500}`, `{"hp":18,"max_hp":20,"xp":1490}`},
		{"the maximum itself changes", "add", `{"hp":20,"max_hp":20,"xp":0}`, `{"max_hp":10}`, `{"hp":20,"max_hp":30,"xp":0}`},
		{"the short form for the maximum", "add", `{"hp":20,"max_hp":20,"xp":0}`, `{"hp":"++10"}`, `{"hp":20,"max_hp":30,"xp":0}`},
		{"the short form lowers it", "add", `{"hp":20,"max_hp":20,"xp":0}`, `{"hp":"-- 5"}`, `{"hp":15,"max_hp":15,"xp":0}`},
		{"both at once", "add", `{"hp":20,"max_hp":20,"xp":0}`, `{"max_hp":10,"hp":25}`, `{"hp":30,"max_hp":30,"xp":0}`},
		{"a lower maximum takes the value along", "add", `{"hp":20,"max_hp":20,"xp":0}`, `{"max_hp":-8}`, `{"hp":12,"max_hp":12,"xp":0}`},
		{"update text", "update", `{"hp":12,"max_hp":12,"xp":0,"status":"calm"}`, `{"status":"poisoned"}`, `{"hp":12,"max_hp":12,"status":"poisoned","xp":0}`},
		{"set stops too", "set", ``, `{"hp":99,"max_hp":30}`, `{"hp":30,"max_hp":30}`},
		{"set without the maximum uses its default", "set", ``, `{"hp":99}`, `{"hp":20}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			value := json.RawMessage(tc.change)
			if tc.action != "set" {
				var current *string
				if tc.current != "" {
					current = &tc.current
				}
				var err error
				if value, err = amendValue(ns, commands.StoreAction(tc.action), current, value); err != nil {
					t.Fatal(err)
				}
			}
			decoded, err := library.DecodeStrictJSONValue(value)
			if err != nil {
				t.Fatal(err)
			}
			ns.clamp(decoded)
			if got, _ := json.Marshal(decoded); string(got) != tc.want {
				t.Errorf("got %s, want %s", got, tc.want)
			}
		})
	}
	if _, err := amendValue(ns, commands.StoreActionAdd, nil, json.RawMessage(`{"xp":"++5"}`)); err == nil {
		t.Error("a limit that no field holds was changed")
	}
}
