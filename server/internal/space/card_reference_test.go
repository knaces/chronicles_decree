package space

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/catalog"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/extensions"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/pictures"
	"chronicles-decree/server/internal/regex"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/universe"
)

func readCardExample(t *testing.T, kind string) bundle.JSONBundle {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "defaults", kind+".jsonc"))
	if err != nil {
		t.Fatal(err)
	}
	b, err := bundle.DecodeFile(raw)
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
			t.Errorf("server/defaults does not explain %s", at)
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
		// nil leaves a path out: a description has the fields of an entry's
		// spec, and the universe file explains the id of an entry.
		{"character", reflect.TypeFor[character.SheetInput](), map[string]reflect.Type{
			"data.description": nil, "data.entries[].id": nil, "data.entries[].spec": spec,
			// The universe file explains these; the character file only adds scope.
			"data.instructions[]": nil, "data.post_instructions[]": nil, "data.extensions[]": nil,
			"data.regex": reflect.TypeFor[characterRules](),
		}},
		// Lore specs are explained in the character file, and so is what a
		// bundled character has besides its key: the character example counts
		// as one here. Post instructions have the shape of instructions;
		// enabled and raw are not card fields.
		{"universe", reflect.TypeFor[universe.CardInput](), map[string]reflect.Type{
			"data.lorebook[].spec": nil, "data.post_instructions[]": nil,
			"data.characters[].data.description": nil, "data.characters[].data.entries[].id": nil,
			"data.characters[].data.entries[].spec": nil,
			"data.characters[].data.instructions[]": nil, "data.characters[].data.post_instructions[]": nil,
			"data.characters[].data.extensions[]": nil, "data.characters[].data.regex": nil,
			"data.regex.request[].scope": nil,
			"data.regex":                 reflect.TypeFor[ruleSetFields](),
			"data.extensions[]":          reflect.TypeFor[extensions.Definition](),
			"data.extensions[].enabled":  nil, "data.extensions[].raw": nil,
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
		res, err := sp.Catalog.ImportBundle(ctx, b, library.ModeSkip, catalog.Source{})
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
		values, err := sp.Extensions.StoreValues(ctx, created.ID, "")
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
	// The newest message keeps the whole bag as it was after it.
	want("older reply deleted", `{"Bram's \"old\" key":{"qty":1},"healing potion":{"qty":2}}`)
	if err := sp.Chat.DeleteRow(ctx, created.ID, second.ID, second.Revision); err != nil {
		t.Fatal(err)
	}
	want("newest reply deleted", `{"torch":{"qty":2}}`)
}

// The RP stats example imports as it is, and its rules store the block, leave
// it out of the reply, and keep the old values when a line is broken.
func TestRPStatsExample(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	res, err := sp.Catalog.ImportBundle(ctx, readCardExample(t, "universe-rp-stats"), library.ModeSkip, catalog.Source{})
	if err != nil || res.Tally.Added != 1 {
		t.Fatalf("import = %+v, %v", res, err)
	}
	card, err := sp.Universes.Get(ctx, res.Results[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	created, err := sp.CreateChat(ctx, chat.CreateInput{Name: "Bridge", UniverseID: card.ID, Scenario: "the toll bridge"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	var rules regex.RuleSet
	if err := json.Unmarshal(card.Data.Regex, &rules); err != nil {
		t.Fatal(err)
	}
	engine, errs := regex.CompileSet(rules, "User", card.DisplayName)
	if len(errs) > 0 {
		t.Fatal(errs)
	}
	garrick := `"Garrick \"the Wall\"":{"energy":10,"gold":0,"hp":18,"items":[],"level":1,"max_energy":10,"max_hp":18,"status":"angry","xp":0}`
	hero := func(hp, maxHP, gold, xp int, status, items string) string {
		return fmt.Sprintf(`{%s,"User":{"energy":10,"gold":%d,"hp":%d,"items":[%s],"level":%d,"max_energy":10,"max_hp":%d,"status":"%s","xp":%d}}`,
			garrick, gold, hp, items, 1+(maxHP-20)/10, maxHP, status, xp)
	}
	for _, step := range []struct{ name, reply, stats, world string }{
		{"first", "Hit.\n\n<stats>\nUser | hp -6 (a cut)\nUser | gold +5 | found\nUser | + iron sword\nUser | + 3 torch (from the wall)\nGarrick \"the Wall\" | hp 18/18\nGarrick \"the Wall\" | status: angry\nworld | day 1 | dawn | bridge\n</stats>",
			hero(14, 20, 5, 0, "fine", `"iron sword","torch x3"`), `{"now":{"day":1,"place":"bridge","time":"dawn"}}`},
		{"broken lines", "Hit.\n<stats>\nworld | day two | noon | camp\nUser | hp many\nUser | gold -9\nUser | - lantern\n</stats>",
			hero(14, 20, 0, 0, "fine", `"iron sword","torch x3"`), `{"now":{"day":1,"place":"bridge","time":"dawn"}}`},
		{"cut off, in a code fence", "Hit.\n```\n<STATS>\nWorld | Day 2 | noon | camp |\nUser | HP ++5\nUser | HP: + 99\nUser | XP +110\nUser | Status: tired\nUser | - Torch (2)\nUser | - the sword\nUser | hp",
			hero(30, 30, 0, 10, "tired", `"torch"`), `{"now":{"day":2,"place":"camp","time":"noon"}}`},
	} {
		shown, cmds := engine.ApplyResponse(step.reply, regex.TargetToUserResponse)
		if strings.TrimSpace(shown) != "Hit." {
			t.Errorf("%s: shown %q", step.name, shown)
		}
		for _, cmd := range cmds {
			if _, err := sp.Commands.Execute(ctx, cmd.Text, commands.RequestMeta{ChatID: created.ID, Context: commands.ContextGenerated}); err != nil {
				t.Errorf("%s: %s: %v", step.name, cmd.Text, err)
			}
		}
		values, err := sp.Extensions.StoreValues(ctx, created.ID, "")
		if err != nil {
			t.Fatal(err)
		}
		stats, _ := json.Marshal(values["stats"])
		world, _ := json.Marshal(values["world"])
		if string(stats) != step.stats || string(world) != step.world {
			t.Errorf("%s: %s %s", step.name, stats, world)
		}
	}
}

// The example with its own layout stores every kind of line, and each of its
// layouts can be drawn.
func TestCustomLayoutExample(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	res, err := sp.Catalog.ImportBundle(ctx, readCardExample(t, "universe-custom-layout"), library.ModeSkip, catalog.Source{})
	if err != nil || res.Tally.Added != 1 {
		t.Fatalf("import = %+v, %v", res, err)
	}
	card, err := sp.Universes.Get(ctx, res.Results[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	created, err := sp.CreateChat(ctx, chat.CreateInput{Name: "Road", UniverseID: card.ID, Scenario: "the first lamp"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	var rules regex.RuleSet
	if err := json.Unmarshal(card.Data.Regex, &rules); err != nil {
		t.Fatal(err)
	}
	engine, errs := regex.CompileSet(rules, "User", card.DisplayName)
	if len(errs) > 0 {
		t.Fatal(errs)
	}
	shown, cmds := engine.ApplyResponse("Rain.\n\n<log>\nUser | hp -6\nUser | + rope x2\nMira | status: soaked\nMira | xp +110\nroad | day 2 | noon | Old Mill | rain\nroad | miles +60\njob | Find the ferryman | 1/3 | No trace.\n</log>", regex.TargetToUserResponse)
	if strings.TrimSpace(shown) != "Rain." || len(cmds) != 7 {
		t.Errorf("shown %q, %d commands", shown, len(cmds))
	}
	for _, cmd := range cmds {
		if _, err := sp.Commands.Execute(ctx, cmd.Text, commands.RequestMeta{ChatID: created.ID, Context: commands.ContextGenerated}); err != nil {
			t.Errorf("%s: %v", cmd.Text, err)
		}
	}
	values, err := sp.Extensions.StoreValues(ctx, created.ID, "")
	if err != nil {
		t.Fatal(err)
	}
	road, _ := json.Marshal(values["road"])
	jobs, _ := json.Marshal(values["jobs"])
	if string(road) != `{"now":{"day":2,"miles":40,"place":"Old Mill","time":"noon","weather":"rain"}}` ||
		string(jobs) != `{"Find the ferryman":{"done":1,"note":"No trace.","steps":3}}` {
		t.Errorf("stored %s %s", road, jobs)
	}
	drawn := map[string]int{}
	for _, layout := range drawLayouts(t, sp, created.ID) {
		if layout.Error != "" {
			t.Errorf("%s: %s", layout.Display, layout.Error)
		}
		drawn[layout.Display] = len(layout.Entries)
	}
	if want := map[string]int{"journey": 1, "travelers": 2, "jobs": 1}; !reflect.DeepEqual(drawn, want) {
		t.Errorf("drawn %v, want %v", drawn, want)
	}
}

// The example with pictures finds them by tags, for the place, a person and what
// is carried, and keeps the old one when none fits.
func TestPicturesExample(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	raw, err := os.ReadFile(filepath.Join("..", "..", "defaults", "universe-pictures.zip"))
	if err != nil {
		t.Fatal(err)
	}
	res, err := sp.Catalog.ImportArchive(ctx, raw, library.ModeSkip, catalog.Source{})
	if err != nil || res.Tally.Added != 1 {
		t.Fatalf("import = %+v, %v", res, err)
	}
	card, err := sp.Universes.Get(ctx, res.Results[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	ids := map[string]string{}
	for owner, name := range map[string]string{card.ID: "", universe.CharacterMediaID(card.ID, "mara"): "Mara, "} {
		assets, err := sp.Media.List(ctx, "universe", owner)
		if err != nil {
			t.Fatal(err)
		}
		for i, asset := range assets {
			tags := strings.Join(asset.Tags, ",")
			ids[tags] = name + asset.ShortID
			if i == 0 && tags != "harbor,night" && tags != "calm" {
				t.Errorf("the avatar is %q", tags)
			}
		}
	}
	if len(ids) != 8 {
		t.Fatalf("pictures = %v", ids)
	}
	created, err := sp.CreateChat(ctx, chat.CreateInput{Name: "Harbor", UniverseID: card.ID, Scenario: "the first echo"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	var rules regex.RuleSet
	if err := json.Unmarshal(card.Data.Regex, &rules); err != nil {
		t.Fatal(err)
	}
	engine, errs := regex.CompileSet(rules, "User", card.DisplayName)
	if len(errs) > 0 {
		t.Fatal(errs)
	}
	play := func(block string) chat.Row {
		t.Helper()
		if _, err := sp.Chat.AppendRow(ctx, created.ID, chat.RowInput{Role: "user", Text: "go"}); err != nil {
			t.Fatal(err)
		}
		shown, cmds := engine.ApplyResponse("Fog.\n\n<look>\n"+block+"\n</look>", regex.TargetToUserResponse)
		if strings.TrimSpace(shown) != "Fog." {
			t.Errorf("shown %q", shown)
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
		row, err = sp.Chat.GetRow(ctx, created.ID, row.ID)
		if err != nil {
			t.Fatal(err)
		}
		return row
	}
	want := func(step, scene, people, things string) {
		t.Helper()
		values, err := sp.Extensions.StoreValues(ctx, created.ID, "")
		if err != nil {
			t.Fatal(err)
		}
		for name, text := range map[string]string{"scene": scene, "people": people, "things": things} {
			if got, _ := json.Marshal(values[name]); string(got) != text {
				t.Errorf("%s: %s = %s, want %s", step, name, got, text)
			}
		}
	}
	drawn := func(step string, want int) {
		t.Helper()
		raw, _ := json.Marshal(drawLayouts(t, sp, created.ID))
		if strings.Contains(string(raw), `"error"`) || strings.Count(string(raw), `"media_id"`) != want {
			t.Errorf("%s: %s", step, raw)
		}
	}
	drawn("start", 1)
	snap, err := sp.PromptSource().Snapshot(ctx, created.ID)
	if err != nil {
		t.Fatal(err)
	}
	if galleries, err := snap.Extensions.Galleries(""); err != nil || !slices.Equal(pictures.Tags(galleries, "Mara", ""), []string{"calm", "afraid", "angry"}) {
		t.Errorf("tags of Mara = %v, %v", pictures.Tags(galleries, "Mara", ""), err)
	}
	key := `{"brass key":{"look":"` + ids["brass key"] + `","qty":1},"rope":{"qty":2}}`
	row := play("scene | harbor, day\nMara | angry\n+ brass key\n+ rope x2\n- lantern")
	want("first", `{"now":{"look":"`+ids["harbor,day"]+`","place":"harbor, day","seen":["harbor-night","`+ids["harbor,day"]+`"]}}`,
		`{"Mara":{"look":"`+ids["angry"]+`","mood":"angry"}}`, key)
	if row.Meta.Expression != ids["angry"] {
		t.Errorf("beside the reply: %q", row.Meta.Expression)
	}
	play("scene | cellar\nMara | afraid\nTom | angry")
	want("no such pictures", `{"now":{"look":"`+ids["harbor,day"]+`","place":"cellar","seen":["harbor-night","`+ids["harbor,day"]+`"]}}`,
		`{"Mara":{"look":"`+ids["afraid"]+`","mood":"afraid"},"Tom":{"mood":"angry"}}`, key)
	play("scene | harbor, night")
	for _, layout := range drawLayouts(t, sp, created.ID) {
		raw, _ := json.Marshal(layout)
		if layout.Error != "" || strings.Count(string(raw), `"media_id"`) != 3 {
			t.Errorf("layout: %s", raw)
		}
	}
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

// characterRules are what the rules of a character have besides those of a
// universe card.
type characterRules struct {
	Response []struct {
		Scope string `json:"scope"`
	} `json:"response"`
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

// The shipped TTRPG universe: its rules keep health, experience, money,
// belongings, and the party, and its layout can be drawn.
func TestTTRPGUniverse(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	raw, err := os.ReadFile(filepath.Join("..", "..", "defaults", "universes", "7L7_TTRPG.json"))
	if err != nil {
		t.Fatal(err)
	}
	var in universe.CardInput
	if err := library.DecodeStrictJSON(raw, &in); err != nil {
		t.Fatal(err)
	}
	in.Name = "TTRPG" // the 7L7 prefix is reserved for shipped cards
	card, err := sp.Universes.Create(ctx, in)
	if err != nil {
		t.Fatal(err)
	}
	created, err := sp.CreateChat(ctx, chat.CreateInput{Name: "Vault", UniverseID: card.ID, Scenario: in.Data.Scenarios[0].Name}, nil)
	if err != nil {
		t.Fatal(err)
	}
	var rules regex.RuleSet
	if err := json.Unmarshal(card.Data.Regex, &rules); err != nil {
		t.Fatal(err)
	}
	engine, errs := regex.CompileSet(rules, "User", card.DisplayName)
	if len(errs) > 0 {
		t.Fatal(errs)
	}
	person := func(hp, maxHP, level, xp, money int, status, items, party string) string {
		return fmt.Sprintf(`{"hp":%d,"items":[%s],"level":%d,"max_hp":%d,"money":%d%s,"status":"%s","xp":%d}`,
			hp, items, level, maxHP, money, party, status, xp)
	}
	for _, step := range []struct{ name, reply, people string }{
		{"first", "Hit.\n<stats>\nUser | money +10 | silver\nUser | + oil flask x2\nTamsin | joins\nTamsin \"Red\" | hp 12/12\n</stats>",
			`{"Tamsin":` + person(20, 20, 1, 0, 0, "fine", "", `,"party":true`) + `,"Tamsin \"Red\"":` + person(12, 12, 1, 0, 0, "fine", "", "") +
				`,"User":` + person(20, 20, 1, 0, 10, "fine", `"oil flask x2"`, "") + `}`},
		{"two levels at once, someone gone", "Hit.\n<stats>\nUser | hp -8 (a cut)\nUser | xp +210\nUser | gold -4\nUser | - oil flask\nTamsin | leaves the party\nTamsin | status: angry\nTamsin \"Red\" | gone\nNobody | gone\nUser | gone\n</stats>",
			`{"Tamsin":` + person(20, 20, 1, 0, 0, "angry", "", `,"party":false`) + `,"User":` + person(22, 30, 3, 10, 6, "fine", `"oil flask"`, "") + `}`},
		{"nothing changed", "Hit.\n<stats>\nnone\n</stats>",
			`{"Tamsin":` + person(20, 20, 1, 0, 0, "angry", "", `,"party":false`) + `,"User":` + person(22, 30, 3, 10, 6, "fine", `"oil flask"`, "") + `}`},
	} {
		shown, cmds := engine.ApplyResponse(step.reply, regex.TargetToUserResponse)
		if strings.TrimSpace(shown) != "Hit." {
			t.Errorf("%s: shown %q", step.name, shown)
		}
		for _, cmd := range cmds {
			if _, err := sp.Commands.Execute(ctx, cmd.Text, commands.RequestMeta{ChatID: created.ID, Context: commands.ContextGenerated}); err != nil {
				t.Errorf("%s: %s: %v", step.name, cmd.Text, err)
			}
		}
		values, err := sp.Extensions.StoreValues(ctx, created.ID, "")
		if err != nil {
			t.Fatal(err)
		}
		if people, _ := json.Marshal(values["people"]); string(people) != step.people {
			t.Errorf("%s:\n got %s\nwant %s", step.name, people, step.people)
		}
	}
	for _, layout := range drawLayouts(t, sp, created.ID) {
		if layout.Error != "" || len(layout.Entries) != 2 {
			t.Errorf("%s: %d entries, %s", layout.Display, len(layout.Entries), layout.Error)
		}
	}
}

// drawLayouts fills in the layouts of the chat's card.
func drawLayouts(t *testing.T, sp *Space, chatID string) []extensions.Layout {
	t.Helper()
	ctx := context.Background()
	var layouts []extensions.Layout
	err := sp.Chat.ReadTx(ctx, chatID, func(tx storage.Tx) error {
		defs, err := sp.ActiveExtensionDefinitionsTx(ctx, tx)
		if err != nil {
			return err
		}
		records, err := sp.Extensions.ListRecords(ctx, tx)
		if err != nil {
			return err
		}
		galleries, err := PictureGalleriesTx(ctx, tx, sp.Universes, sp.Party, sp.Media)
		if err != nil {
			return err
		}
		layouts, err = extensions.Layouts(defs, records, galleries)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return layouts
}
