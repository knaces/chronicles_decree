package universe_test

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/promptscope"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/universe"
)

// writeFixture writes a universe folder under root (template/import source).
func writeFixture(t *testing.T, root, folder string, body string) {
	t.Helper()
	dir := filepath.Join(root, folder)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", dir, err)
	}
	if err := os.WriteFile(filepath.Join(dir, "universe.json"), []byte(body), 0o644); err != nil {
		t.Fatalf("write: %v", err)
	}
}

// newManager opens a profile store and a universe manager over it.
func newManager(t *testing.T, templateRoot string) (*universe.Manager, *storage.Manager) {
	t.Helper()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	m := universe.New(store, templateRoot)
	m.SetClock(fixedClock())
	return m, store
}

func mustSave(t *testing.T, m *universe.Manager, card universe.Universe) universe.Universe {
	t.Helper()
	saved, err := m.Save(card, false, "")
	if err != nil {
		t.Fatalf("Save %q: %v", card.Name, err)
	}
	return saved
}

const cyoaJSON = `{
  "name": "CYOA",
  "note": "meta only",
  "created_by": "Knace",
  "version": "1.0.0",
  "tags": ["adventure"],
  "lorebook": {
    "Realm": {"description": "The realm is old.", "keyword": {"list": []}},
    "Beasts": {"description": "Dragons sleep.", "keyword": {"list": ["dragon"]}, "enabled": false}
  },
  "instructions": [
    {"name": "core_rules", "note": "base", "instructions": "Narrate vividly.", "default_toggle": true, "required": true}
  ],
  "post_instructions": [
    {"name": "format_reminder", "note": "tail anchor", "instructions": "End with numbered options.", "default_toggle": true}
  ],
  "scenario_note": "obsolete key survives round-trip",
  "scenarios": [
    {"name": "pokemon", "note": "a Pokémon adventure", "instruction": "Gyms and routes.",
     "post_instruction": "Stamp badges after each scene.",
     "first_messages": ["one", "two", "three"]}
  ]
}`

// TestSaveAndRead covers the manager's happy path: one stored universe, Get by
// name, List sorted, flat metadata parsed, scenario lookup working.
func TestSaveAndRead(t *testing.T) {
	t.Parallel()
	m, _ := newManager(t, "")
	card, err := universe.ParseUniverse([]byte(cyoaJSON))
	if err != nil {
		t.Fatalf("ParseUniverse: %v", err)
	}
	saved := mustSave(t, m, *card)
	if saved.Name != testCode+"_CYOA" {
		t.Fatalf("saved name = %q", saved.Name)
	}
	names := m.Names()
	if len(names) != 1 || names[0] != testCode+"_CYOA" {
		t.Fatalf("Names = %v", names)
	}
	u, ok := m.Get(saved.Name)
	if !ok {
		t.Fatal("Get missing")
	}
	if u.CreatedBy != "Knace" || u.Version != "1.0.0" || len(u.Tags) != 1 || u.Tags[0] != "adventure" {
		t.Fatalf("flat metadata wrong: %+v", u)
	}
	if len(u.Instructions) != 1 || !u.Instructions[0].DefaultToggle || !u.Instructions[0].Required {
		t.Fatalf("instructions wrong: %+v", u.Instructions)
	}
	if len(u.PostInstructions) != 1 || !u.PostInstructions[0].DefaultToggle {
		t.Fatalf("post instructions wrong: %+v", u.PostInstructions)
	}
	if len(u.Scenarios) != 1 || len(u.Scenarios[0].FirstMessages) != 3 {
		t.Fatalf("scenarios wrong: %+v", u.Scenarios)
	}
	lore, err := u.LorebookEntries()
	if err != nil {
		t.Fatalf("LorebookEntries: %v", err)
	}
	if len(lore) != 2 || lore[0].Name != "Beasts" || lore[1].Name != "Realm" {
		t.Fatalf("lorebook wrong: %+v", lore)
	}
	if lore[0].Enabled {
		t.Fatalf("explicit enabled=false ignored: %+v", lore[0])
	}
	if !lore[1].Enabled || lore[1].Description != "The realm is old." {
		t.Fatalf("lorebook entry wrong: %+v", lore[1])
	}
	sc, ok := u.Scenario("pokemon")
	if !ok || sc.Note != "a Pokémon adventure" {
		t.Fatalf("Scenario(pokemon) = %+v, %v", sc, ok)
	}
	if _, ok := u.Scenario("nope"); ok {
		t.Fatal("Scenario(nope) should miss")
	}
	if ins, ok := u.InstructionSet("core_rules"); !ok || ins.Instructions != "Narrate vividly." {
		t.Fatalf("InstructionSet = %+v, %v", ins, ok)
	}
	if post, ok := u.PostInstructionSet("format_reminder"); !ok || post.Instructions == "" {
		t.Fatalf("PostInstructionSet = %+v, %v", post, ok)
	}
}

// TestShippedCYOAParses guards the authored template against JSONC and
// shape regressions.
func TestShippedCYOAParses(t *testing.T) {
	t.Parallel()
	path := filepath.Join("..", "..", "..", "defaults", "universe", "CYOA", "universe.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Skipf("shipped template not present: %v", err)
	}
	u, err := universe.ParseUniverse(raw)
	if err != nil {
		t.Fatalf("ParseUniverse: %v", err)
	}
	_ = identity.DisplayName(u.Name)
	if _, err := u.LorebookEntries(); err != nil {
		t.Fatalf("LorebookEntries: %v", err)
	}
}

// TestDuplicateTemplateNames pins the cross-folder guard in the shipped
// catalog: two folders claiming the same universe name are reported.
func TestDuplicateTemplateNames(t *testing.T) {
	t.Parallel()
	root := filepath.Join(t.TempDir(), "defaults", "universe")
	writeFixture(t, root, "b_folder", cyoaJSON)
	writeFixture(t, root, "a_folder", cyoaJSON)
	m, _ := newManager(t, root)
	if err := m.Load(); err == nil {
		t.Fatal("Load should fail on duplicate template names")
	}
	if list, _, err := m.TemplateUniverses(); err != nil || len(list) != 1 {
		t.Fatalf("template catalog = %+v, %v", list, err)
	}
}

// TestTemplateCharacterCards pins the per-folder characters directory import:
// valid cards land as universe_character rows.
func TestTemplateCharacterCards(t *testing.T) {
	t.Parallel()
	root := filepath.Join(t.TempDir(), "defaults", "universe")
	writeFixture(t, root, "CYOA", cyoaJSON)
	dir := filepath.Join(root, "CYOA", "characters")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	cards := map[string]string{
		"knight.json": `{"name":"Knight","created_by":"knace","version":"1.0","description":{"content":"Oathbound."}}`,
		"rogue.json":  `{"name":"Rogue","personality":"Sly."}`,
		"broken.json": `{not json`,
	}
	for name, body := range cards {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
			t.Fatalf("write %s: %v", name, err)
		}
	}
	m, _ := newManager(t, root)
	card, action, err := m.InstallTemplate("CYOA", "skip")
	if err != nil || action != "added" {
		t.Fatalf("InstallTemplate = %+v %q %v", card, action, err)
	}
	u, ok := m.Get(card.Name)
	if !ok {
		t.Fatal("universe did not load")
	}
	if len(u.Characters) != 2 {
		t.Fatalf("characters = %d, want 2: %+v", len(u.Characters), u.Characters)
	}
	knight, ok := u.Character("knight")
	if !ok || knight.Name != "Knight" || knight.Description.Content != "Oathbound." ||
		knight.CreatedBy != "knace" || knight.Version != "1.0" {
		t.Fatalf("Character(knight) = %+v, %v", knight, ok)
	}
	if _, ok := u.Character("missing"); ok {
		t.Fatal("missing key should not resolve")
	}
}

// TestSaveUniverse pins create/overwrite + validation.
func TestSaveUniverse(t *testing.T) {
	t.Parallel()
	m, _ := newManager(t, "")
	card := universe.Universe{
		Name: "NewWorld", Note: "meta",
		Instructions: []universe.InstructionSet{{Name: "rules", Instructions: "Be kind."}},
	}
	saved := mustSave(t, m, card)
	want := testCode + "_NewWorld"
	if saved.Name != want || len(m.Names()) != 1 {
		t.Fatalf("saved = %+v names=%v", saved, m.Names())
	}
	if _, err := m.Save(card, false, ""); !errors.Is(err, universe.ErrExists) {
		t.Fatalf("second save = %v, want ErrExists", err)
	}
	card.Note = "updated"
	card.Name = want
	if _, err := m.Save(card, true, ""); err != nil {
		t.Fatalf("overwrite: %v", err)
	}
	if got, _ := m.Get(want); got.Note != "updated" {
		t.Fatalf("overwrite note = %q", got.Note)
	}
	if _, err := m.Save(universe.Universe{Name: "../evil"}, true, ""); err == nil {
		t.Fatal("path traversal name should fail")
	}
}

// TestValidation pins the per-card validation contract.
func TestValidation(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name string
		json string
	}{
		{"missing name", `{"note":"x"}`},
		{"duplicate instruction sets", `{
			"name": "U",
			"instructions": [
				{"name": "a", "instructions": "x"},
				{"name": "a", "instructions": "y"}
			]
		}`},
		{"empty instruction text", `{
			"name": "U",
			"instructions": [{"name": "a", "instructions": "  "}]
		}`},
		{"scenario collides with instruction", `{
			"name": "U",
			"instructions": [{"name": "a", "instructions": "x"}],
			"scenarios": [{"name": "a"}]
		}`},
		{"post instruction set collides with instruction set", `{
			"name": "U",
			"instructions": [{"name": "a", "instructions": "x"}],
			"post_instructions": [{"name": "a", "instructions": "y"}]
		}`},
		{"duplicate post instruction sets", `{
			"name": "U",
			"post_instructions": [
				{"name": "p", "instructions": "x"},
				{"name": "p", "instructions": "y"}
			]
		}`},
		{"bad lorebook trigger", `{"name": "U", "lorebook": [{"name": "a", "trigger_type": "sometimes", "content": "x"}]}`},
		{"keyword lorebook without keywords", `{"name": "U", "lorebook": [{"name": "a", "trigger_type": "keyword", "content": "x"}]}`},
		{"probability out of range", `{"name": "U", "lorebook": [{"name": "a", "trigger_type": "probability", "probability": 1.5, "content": "x"}]}`},
		{"empty lorebook content", `{"name": "U", "lorebook": [{"name": "a", "trigger_type": "always", "content": " "}]}`},
		{"duplicate lorebook names", `{"name": "U", "lorebook": [
			{"name": "a", "trigger_type": "always", "content": "x"},
			{"name": "a", "trigger_type": "always", "content": "y"}
		]}`},
	}
	for _, tc := range cases {
		if _, err := universe.ParseUniverse([]byte(tc.json)); err == nil {
			t.Errorf("%s: expected validation error", tc.name)
		}
	}
}

// TestMissingCatalogBoots pins the bootability rule: a missing shipped
// catalog is an empty set, not an error.
func TestMissingCatalogBoots(t *testing.T) {
	t.Parallel()
	m, _ := newManager(t, filepath.Join(t.TempDir(), "nowhere"))
	if err := m.Load(); err != nil {
		t.Fatalf("Load on missing root: %v", err)
	}
	if len(m.Names()) != 0 {
		t.Fatalf("Names = %v, want empty", m.Names())
	}
	if list, _, err := m.TemplateUniverses(); err != nil || len(list) != 0 {
		t.Fatalf("catalog = %+v %v", list, err)
	}
}

// TestBadTemplateSkippedButOthersLoad pins partial failure in the catalog.
func TestBadTemplateSkippedButOthersLoad(t *testing.T) {
	t.Parallel()
	root := filepath.Join(t.TempDir(), "defaults", "universe")
	writeFixture(t, root, "CYOA", cyoaJSON)
	writeFixture(t, root, "Broken", `{not json`)
	m, _ := newManager(t, root)
	if err := m.Load(); err == nil {
		t.Fatal("Load should report the broken folder")
	}
	list, _, err := m.TemplateUniverses()
	if err != nil || len(list) != 1 {
		t.Fatalf("catalog = %+v %v", list, err)
	}
}

// TestCopyAndDelete pins card copy (characters included) and deletion.
func TestCopyAndDelete(t *testing.T) {
	t.Parallel()
	m, _ := newManager(t, "")
	card := mustSave(t, m, universe.Universe{
		Name: "CYOA", Note: "source",
		Instructions: []universe.InstructionSet{{Name: "rules", Instructions: "Narrate."}},
	})
	if _, _, err := m.CreateCharacter(card.Name, universe.CharacterCard{
		Name: "Knight", Description: entry("Oathbound."),
	}); err != nil {
		t.Fatalf("CreateCharacter: %v", err)
	}
	copied, err := m.Copy(card.Name, "CYOA2")
	if err != nil {
		t.Fatalf("Copy: %v", err)
	}
	copyName := testCode + "_CYOA2"
	if copied.Name != copyName {
		t.Fatalf("copied name = %q", copied.Name)
	}
	if _, ok := m.Get(copyName); !ok {
		t.Fatal("copied universe missing")
	}
	if len(copied.Characters) != 1 || copied.Characters[0].Key != "Knight" {
		t.Fatalf("characters not copied: %+v", copied.Characters)
	}
	if m.Source(copyName) != "user" {
		t.Fatalf("copy source = %q", m.Source(copyName))
	}
	if _, err := m.Copy(card.Name, "CYOA2"); !errors.Is(err, universe.ErrExists) {
		t.Fatalf("duplicate copy err = %v, want ErrExists", err)
	}
	if _, err := m.Copy("missing", "X"); !errors.Is(err, universe.ErrNotFound) {
		t.Fatalf("missing source err = %v, want ErrNotFound", err)
	}
	if _, err := m.Copy(card.Name, "../evil"); err == nil {
		t.Fatal("path traversal copy name should fail")
	}
	if err := m.Delete(copyName); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if _, ok := m.Get(copyName); ok {
		t.Fatal("deleted universe still loaded")
	}
	if err := m.Delete(copyName); !errors.Is(err, universe.ErrNotFound) {
		t.Fatalf("second delete err = %v, want ErrNotFound", err)
	}
}

func TestInstallTemplateAndCopy(t *testing.T) {
	t.Parallel()
	templates := filepath.Join(t.TempDir(), "templates")
	writeFixture(t, templates, "Base", `{"name":"Base","note":"template","instructions":[]}`)
	m, _ := newManager(t, templates)
	installed, action, err := m.InstallTemplate("Base", "skip")
	if err != nil || action != "added" {
		t.Fatalf("install = %+v %q %v", installed, action, err)
	}
	if installed.Name != testCode+"_Base" || m.Source(installed.Name) != "template" {
		t.Fatalf("installed = %+v source=%q", installed, m.Source(installed.Name))
	}
	if _, action, err := m.InstallTemplate("Base", "skip"); err != nil || action != "duplicate" {
		t.Fatalf("reinstall = %q %v", action, err)
	}
	copied, err := m.Copy(installed.Name, "BaseCopy")
	if err != nil {
		t.Fatalf("copy: %v", err)
	}
	copyName := testCode + "_BaseCopy"
	if copied.Name != copyName || m.Source(copyName) != "user" {
		t.Fatalf("copied = %+v source=%q", copied, m.Source(copyName))
	}
}

// TestRequiredInstructions pins the always-on contract.
func TestRequiredInstructions(t *testing.T) {
	t.Parallel()
	set := universe.InstructionSet{Name: "core", Required: true}
	if !set.Enabled(map[string]bool{"core": false}) {
		t.Fatal("required set disabled by override")
	}
	optional := universe.InstructionSet{Name: "extra", DefaultToggle: true}
	if optional.Enabled(map[string]bool{"extra": false}) {
		t.Fatal("optional override ignored")
	}
	card := universe.Universe{
		Instructions:     []universe.InstructionSet{set},
		PostInstructions: []universe.InstructionSet{{Name: "tail", Required: true}},
	}
	clamped := card.ClampToggles(map[string]bool{"core": false, "tail": false, "other": false})
	if _, ok := clamped["core"]; ok {
		t.Fatalf("required key not clamped: %v", clamped)
	}
	if _, ok := clamped["tail"]; ok {
		t.Fatalf("required post key not clamped: %v", clamped)
	}
	if _, ok := clamped["other"]; !ok {
		t.Fatalf("unrelated key dropped: %v", clamped)
	}
}

// TestInstructionAndScenarioScopes pins the D-127 card contract: omitted
// scope normalizes to every surface, an explicit subset survives save/load,
// and an unknown value fails validation instead of disappearing.
func TestInstructionAndScenarioScopes(t *testing.T) {
	t.Parallel()
	card := universe.Universe{
		Name: "ScopeCard",
		Instructions: []universe.InstructionSet{
			{Name: "rules", Instructions: "Rules."},
			{Name: "party_rules", Instructions: "Party rules.", Scope: promptscope.Set{promptscope.Party}},
		},
		Scenarios: []universe.Scenario{
			{Name: "uni", Instruction: "Universe scene.", Scope: promptscope.Set{promptscope.Universe}},
		},
	}
	if err := card.Validate(); err != nil {
		t.Fatalf("Validate: %v", err)
	}
	if !card.Instructions[0].Scope.Equal(promptscope.All()) {
		t.Fatalf("omitted scope = %v, want all", card.Instructions[0].Scope)
	}
	if !card.Instructions[1].Scope.Equal(promptscope.Set{promptscope.Party}) {
		t.Fatalf("partial scope = %v", card.Instructions[1].Scope)
	}

	m, _ := newManager(t, "")
	saved, err := m.Save(card, false, "")
	if err != nil {
		t.Fatalf("Save: %v", err)
	}
	loaded, ok := m.Get(saved.Name)
	if !ok {
		t.Fatal("saved card missing")
	}
	if !loaded.Instructions[1].Scope.Equal(promptscope.Set{promptscope.Party}) ||
		!loaded.Scenarios[0].Scope.Equal(promptscope.Set{promptscope.Universe}) {
		t.Fatalf("scope did not survive save/load: %+v / %+v", loaded.Instructions[1].Scope, loaded.Scenarios[0].Scope)
	}

	bad := universe.Universe{
		Name:         "BadScope",
		Instructions: []universe.InstructionSet{{Name: "rules", Instructions: "x", Scope: promptscope.Set{"camera"}}},
	}
	if err := bad.Validate(); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("invalid scope = %v, want ErrValidation", err)
	}
	badScenario := universe.Universe{
		Name:      "BadScenario",
		Scenarios: []universe.Scenario{{Name: "scene", Scope: promptscope.Set{"camera"}}},
	}
	if err := badScenario.Validate(); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("invalid scenario scope = %v, want ErrValidation", err)
	}
}

// TestRequiredRoundTrip pins that `required` survives the database round trip.
func TestRequiredRoundTrip(t *testing.T) {
	t.Parallel()
	m, _ := newManager(t, "")
	saved := mustSave(t, m, universe.Universe{
		Name: "Req",
		Instructions: []universe.InstructionSet{
			{Name: "core", Instructions: "Narrate.", Required: true},
		},
	})
	got, ok := m.Get(saved.Name)
	if !ok || len(got.Instructions) != 1 || !got.Instructions[0].Required {
		t.Fatalf("required not persisted: %+v", got)
	}
}

// TestDelimiterCardParsesAndCopies pins the <<< >>> text blocks on parse and
// on Copy.
func TestDelimiterCardParsesAndCopies(t *testing.T) {
	t.Parallel()
	body := `{
		"name": "Delimited",
		"instructions": [
			{"name": "gate", "instructions": <<<<tag>
He said "hi" // and /* left */.
Second line.>>>, "default_toggle": true}
		]
	}`
	want := "<tag>\nHe said \"hi\" // and /* left */.\nSecond line."
	parsed, err := universe.ParseUniverse([]byte(body))
	if err != nil {
		t.Fatalf("ParseUniverse: %v", err)
	}
	if got := parsed.Instructions[0].Instructions; got != want {
		t.Fatalf("instructions = %q, want %q", got, want)
	}
	m, _ := newManager(t, "")
	saved := mustSave(t, m, *parsed)
	copied, err := m.Copy(saved.Name, "DelimitedCopy")
	if err != nil {
		t.Fatalf("Copy: %v", err)
	}
	if got := copied.Instructions[0].Instructions; got != want {
		t.Fatalf("copied instructions = %q, want %q", got, want)
	}
}
