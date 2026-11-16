package universe_test

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"chronicles-decree/server/src/universe"
)

// writeFixture writes a universe folder under root.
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

const cyoaJSON = `{
  "name": "CYOA",
  "note": "meta only",
  "created_by": "Knace",
  "version": "1.0.0",
  "tags": ["adventure"],
  "promptbook": ["style", "safety"],
  "lorebook": {
    "Realm": {"description": "The realm is old.", "keyword": {"list": []}},
    "Beasts": {"description": "Dragons sleep.", "keyword": {"list": ["dragon"]}, "enabled": false}
  },
  "regex": [
    {"name": "trim_tail", "find": "\\s+$", "replace": "", "direction": "outbound"}
  ],
  "instructions": [
    {"name": "core_rules", "note": "base", "instructions": "Narrate vividly.", "default_toggle": true}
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

// TestLoadAndValidate covers the manager's happy path: scan a root
// with one valid universe, Get by name, List sorted, flat metadata
// fields parsed, scenario lookup working.
func TestLoadAndValidate(t *testing.T) {
	t.Parallel()

	root := filepath.Join(t.TempDir(), "templates", "universe")
	writeFixture(t, root, "CYOA", cyoaJSON)

	m := universe.New(root)
	if err := m.Load(); err != nil {
		t.Fatalf("Load: %v", err)
	}

	names := m.Names()
	if len(names) != 1 || names[0] != "CYOA" {
		t.Fatalf("Names = %v, want [CYOA]", names)
	}

	u, ok := m.Get("CYOA")
	if !ok {
		t.Fatal("Get(CYOA) missing")
	}
	// Flat top-level metadata (not a nested metadata object).
	if u.CreatedBy != "Knace" || u.Version != "1.0.0" || len(u.Tags) != 1 || u.Tags[0] != "adventure" {
		t.Fatalf("flat metadata wrong: created_by=%q version=%q tags=%v", u.CreatedBy, u.Version, u.Tags)
	}
	if len(u.Instructions) != 1 || !u.Instructions[0].DefaultToggle {
		t.Fatalf("instructions wrong: %+v", u.Instructions)
	}
	if len(u.PostInstructions) != 1 || !u.PostInstructions[0].DefaultToggle {
		t.Fatalf("post instructions wrong: %+v", u.PostInstructions)
	}
	if len(u.Scenarios) != 1 || len(u.Scenarios[0].FirstMessages) != 3 {
		t.Fatalf("scenarios wrong: %+v", u.Scenarios)
	}
	if len(u.Promptbook) != 2 || u.Promptbook[0] != "style" {
		t.Fatalf("promptbook refs wrong: %v", u.Promptbook)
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
	if len(u.Regex) != 1 || u.Regex[0].Name != "trim_tail" || u.Regex[0].Direction != "outbound" {
		t.Fatalf("regex rules wrong: %+v", u.Regex)
	}
	if u.Scenarios[0].PostInstruction == "" {
		t.Fatalf("scenario post_instruction missing")
	}

	sc, ok := u.Scenario("pokemon")
	if !ok || sc.Note != "a Pokémon adventure" {
		t.Fatalf("Scenario(pokemon) = %+v, %v", sc, ok)
	}
	if _, ok := u.Scenario("nope"); ok {
		t.Fatal("Scenario(nope) should miss")
	}

	ins, ok := u.InstructionSet("core_rules")
	if !ok || ins.Instructions != "Narrate vividly." {
		t.Fatalf("InstructionSet = %+v, %v", ins, ok)
	}
	post, ok := u.PostInstructionSet("format_reminder")
	if !ok || post.Instructions == "" {
		t.Fatalf("PostInstructionSet = %+v, %v", post, ok)
	}
}

// TestShippedCYOAParses guards the authored template against JSONC and
// shape regressions.
func TestShippedCYOAParses(t *testing.T) {
	t.Parallel()
	path := filepath.Join("..", "..", "..", "templates", "universe", "CYOA", "universe.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Skipf("shipped template not present: %v", err)
	}
	u, err := universe.ParseUniverse(raw)
	if err != nil {
		t.Fatalf("ParseUniverse: %v", err)
	}
	if u.Name != "CYOA" {
		t.Fatalf("shipped card = %+v", u)
	}
	if _, err := u.LorebookEntries(); err != nil {
		t.Fatalf("LorebookEntries: %v", err)
	}
}

// TestDuplicateNamesAcrossFolders pins the cross-folder guard: two
// folders claiming the same universe name -> error, and the first
// (sorted) folder wins.
func TestDuplicateNamesAcrossFolders(t *testing.T) {
	t.Parallel()

	root := filepath.Join(t.TempDir(), "templates", "universe")
	writeFixture(t, root, "b_folder", cyoaJSON)
	writeFixture(t, root, "a_folder", cyoaJSON)

	m := universe.New(root)
	err := m.Load()
	if err == nil {
		t.Fatal("Load should fail on duplicate universe names")
	}
	if len(m.Names()) != 1 {
		t.Fatalf("Names = %v, want 1 survivor", m.Names())
	}
}

// TestCharacterCardsLoad pins the per-folder characters directory:
// valid cards load, broken/duplicate cards are reported and skipped.
func TestCharacterCardsLoad(t *testing.T) {
	t.Parallel()

	root := filepath.Join(t.TempDir(), "templates", "universe")
	writeFixture(t, root, "CYOA", cyoaJSON)
	dir := filepath.Join(root, "CYOA", "characters")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	cards := map[string]string{
		"knight.json": `{"name":"Knight","description":"Oathbound."}`,
		"rogue.json":  `{"name":"Rogue","personality":"Sly."}`,
		"broken.json": `{not json`,
		"zz_dup.json": `{"name":"Knight","description":"duplicate name"}`,
	}
	for name, body := range cards {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
			t.Fatalf("write %s: %v", name, err)
		}
	}

	m := universe.New(root)
	if err := m.Load(); err == nil {
		t.Fatal("Load should report broken/duplicate cards")
	}
	u, ok := m.Get("CYOA")
	if !ok {
		t.Fatal("universe did not load")
	}
	if len(u.Characters) != 2 {
		t.Fatalf("characters = %d, want 2: %+v", len(u.Characters), u.Characters)
	}
	knight, ok := u.Character("knight")
	if !ok || knight.Name != "Knight" || knight.Description != "Oathbound." {
		t.Fatalf("Character(knight) = %+v, %v", knight, ok)
	}
	if _, ok := u.Character("missing"); ok {
		t.Fatal("missing key should not resolve")
	}
}

// TestSaveUniverse pins create/overwrite + validation.
func TestSaveUniverse(t *testing.T) {
	t.Parallel()

	root := filepath.Join(t.TempDir(), "templates", "universe")
	m := universe.New(root)
	m.SetClock(fixedClock())
	if err := m.Load(); err != nil {
		t.Fatalf("Load: %v", err)
	}
	card := universe.Universe{
		Name: "NewWorld", Note: "meta",
		Instructions: []universe.InstructionSet{{Name: "rules", Instructions: "Be kind."}},
	}
	saved, err := m.Save(card, false)
	if err != nil {
		t.Fatalf("Save: %v", err)
	}
	want := testCode + "_NewWorld"
	if saved.Name != want || len(m.Names()) != 1 {
		t.Fatalf("saved = %+v names=%v", saved, m.Names())
	}
	if _, err := m.Save(card, false); !errors.Is(err, universe.ErrExists) {
		t.Fatalf("second save = %v, want ErrExists", err)
	}
	card.Note = "updated"
	if _, err := m.Save(card, true); err != nil {
		t.Fatalf("overwrite: %v", err)
	}
	got, _ := m.Get(want)
	if got.Note != "updated" {
		t.Fatalf("overwrite note = %q", got.Note)
	}
	bad := universe.Universe{Name: "../evil"}
	if _, err := m.Save(bad, true); err == nil {
		t.Fatal("path traversal name should fail")
	}
}

// TestValidation pins the per-card validation contract: missing name,
// duplicate instruction names, empty instruction text.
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
		{"empty promptbook ref", `{"name": "U", "promptbook": ["  "]}`},
		{"duplicate promptbook ref", `{"name": "U", "promptbook": ["a", " a "]}`},
		{"bad lorebook trigger", `{"name": "U", "lorebook": [{"name": "a", "trigger_type": "sometimes", "content": "x"}]}`},
		{"keyword lorebook without keywords", `{"name": "U", "lorebook": [{"name": "a", "trigger_type": "keyword", "content": "x"}]}`},
		{"probability out of range", `{"name": "U", "lorebook": [{"name": "a", "trigger_type": "probability", "probability": 1.5, "content": "x"}]}`},
		{"empty lorebook content", `{"name": "U", "lorebook": [{"name": "a", "trigger_type": "always", "content": " "}]}`},
		{"duplicate lorebook names", `{"name": "U", "lorebook": [
			{"name": "a", "trigger_type": "always", "content": "x"},
			{"name": "a", "trigger_type": "always", "content": "y"}
		]}`},
		{"regex without name", `{"name": "U", "regex": [{"find": "a", "replace": "b"}]}`},
		{"regex invalid pattern", `{"name": "U", "regex": [{"name": "bad", "find": "[", "replace": "b"}]}`},
		{"regex bad direction", `{"name": "U", "regex": [{"name": "r", "find": "a", "replace": "b", "direction": "sideways"}]}`},
	}
	for _, tc := range cases {
		if _, err := universe.ParseUniverse([]byte(tc.json)); err == nil {
			t.Errorf("%s: expected validation error", tc.name)
		}
	}
}

// TestMissingRootBoots pins the bootability rule: a missing root is
// an empty set, not an error, so a bare binary still starts.
func TestMissingRootBoots(t *testing.T) {
	t.Parallel()

	m := universe.New(filepath.Join(t.TempDir(), "nowhere"))
	if err := m.Load(); err != nil {
		t.Fatalf("Load on missing root: %v", err)
	}
	if len(m.Names()) != 0 {
		t.Fatalf("Names = %v, want empty", m.Names())
	}
}

// TestBadFolderSkippedButOthersLoad pins partial failure: one broken
// folder + one good folder -> error mentions the bad one, good one loads.
func TestBadFolderSkippedButOthersLoad(t *testing.T) {
	t.Parallel()

	root := filepath.Join(t.TempDir(), "templates", "universe")
	writeFixture(t, root, "CYOA", cyoaJSON)
	writeFixture(t, root, "Broken", `{not json`)

	m := universe.New(root)
	err := m.Load()
	if err == nil {
		t.Fatal("Load should report the broken folder")
	}
	if _, ok := m.Get("CYOA"); !ok {
		t.Fatal("valid universe should still load alongside a broken one")
	}
}

// TestCopyAndDelete pins full-folder copy (characters included) and
// folder deletion.
func TestCopyAndDelete(t *testing.T) {
	t.Parallel()

	root := filepath.Join(t.TempDir(), "templates", "universe")
	writeFixture(t, root, "CYOA", cyoaJSON)
	charsDir := filepath.Join(root, "CYOA", "characters")
	if err := os.MkdirAll(charsDir, 0o755); err != nil {
		t.Fatalf("mkdir characters: %v", err)
	}
	if err := os.WriteFile(filepath.Join(charsDir, "knight.json"),
		[]byte(`{"name":"Knight","description":"Oathbound."}`), 0o644); err != nil {
		t.Fatalf("write character: %v", err)
	}

	m := universe.New(root)
	m.SetClock(fixedClock())
	if err := m.Load(); err != nil {
		t.Fatalf("Load: %v", err)
	}

	copied, err := m.Copy("CYOA", "CYOA2")
	if err != nil {
		t.Fatalf("Copy: %v", err)
	}
	copyName := testCode + "_CYOA2"
	if copied.Name != copyName {
		t.Fatalf("copied name = %q", copied.Name)
	}
	if _, ok := m.Get(copyName); !ok {
		t.Fatal("copied universe missing after reload")
	}
	if _, err := os.Stat(filepath.Join(root, copyName, "characters", "knight.json")); err != nil {
		t.Fatalf("characters not copied: %v", err)
	}
	if _, err := m.Copy("CYOA", "CYOA2"); !errors.Is(err, universe.ErrExists) {
		t.Fatalf("duplicate copy err = %v, want ErrExists", err)
	}
	if _, err := m.Copy("missing", "X"); !errors.Is(err, universe.ErrNotFound) {
		t.Fatalf("missing source err = %v, want ErrNotFound", err)
	}
	if _, err := m.Copy("CYOA", "../evil"); err == nil {
		t.Fatal("path traversal copy name should fail")
	}

	if err := m.Delete(copyName); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if _, ok := m.Get(copyName); ok {
		t.Fatal("deleted universe still loaded")
	}
	if _, err := os.Stat(filepath.Join(root, copyName)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("folder still exists: %v", err)
	}
	if err := m.Delete(copyName); !errors.Is(err, universe.ErrNotFound) {
		t.Fatalf("second delete err = %v, want ErrNotFound", err)
	}
}

func TestOverlayTemplatesAndPrivateUniverses(t *testing.T) {
	t.Parallel()
	templates := filepath.Join(t.TempDir(), "templates")
	private := filepath.Join(t.TempDir(), "private")
	writeFixture(t, templates, "Base", `{"name":"Base","note":"template","instructions":[]}`)
	writeFixture(t, templates, "Shared", `{"name":"Shared","note":"template shared","instructions":[]}`)
	writeFixture(t, private, "Shared", `{"name":"Shared","note":"private override","instructions":[]}`)

	m := universe.NewOverlay(templates, private)
	m.SetClock(fixedClock())
	if err := m.Load(); err != nil {
		t.Fatalf("load: %v", err)
	}
	got, ok := m.Get("Shared")
	if !ok || got.Note != "private override" || m.Source("Shared") != "user" {
		t.Fatalf("override = %+v, %v, source=%q", got, ok, m.Source("Shared"))
	}
	base, ok := m.Get("Base")
	if !ok || base.Note != "template" || m.Source("Base") != "template" {
		t.Fatalf("template = %+v, %v, source=%q", base, ok, m.Source("Base"))
	}
	if err := m.Delete("Base"); err == nil {
		t.Fatal("template delete should fail")
	}
	if _, err := m.Copy("Base", "BaseCopy"); err != nil {
		t.Fatalf("copy: %v", err)
	}
	copyName := testCode + "_BaseCopy"
	copied, ok := m.Get(copyName)
	if !ok || m.Source(copyName) != "user" {
		t.Fatalf("copied = %+v, %v, source=%q", copied, ok, m.Source(copyName))
	}
	if _, err := m.Save(universe.Universe{Name: "Private", Note: "new", Instructions: nil}, false); err != nil {
		t.Fatalf("save private: %v", err)
	}
	if _, err := os.Stat(filepath.Join(private, testCode+"_Private", "universe.json")); err != nil {
		t.Fatalf("private file: %v", err)
	}
}
