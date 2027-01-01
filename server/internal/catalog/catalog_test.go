package catalog_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/catalog"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/promptbook"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/universe"
)

var testNow = time.Date(2026, 11, 15, 12, 0, 0, 0, time.UTC)

type fixture struct {
	db         *storage.DB
	universes  *universe.Manager
	characters *character.Manager
	lorebooks  *lorebook.Manager
	promptbook *promptbook.Manager
	service    *catalog.Service
}

func newFixture(t *testing.T, defaultsRoot string, assets catalog.AssetPort) *fixture {
	t.Helper()
	ctx := context.Background()
	db, err := storage.Open(ctx, filepath.Join(t.TempDir(), "profile.db"), storage.Profile)
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	f := &fixture{
		db:         db,
		universes:  universe.New(db, fixedClock, universe.Hooks{}),
		characters: character.New(db, fixedClock, character.Hooks{}),
		lorebooks:  lorebook.New(db, fixedClock, lorebook.Hooks{}),
		promptbook: promptbook.New(db, fixedClock, promptbook.Hooks{}),
	}
	svc, err := catalog.New(catalog.Deps{
		DB: db, Universes: f.universes, Characters: f.characters, Lorebooks: f.lorebooks,
		Promptbook: f.promptbook, Clock: fixedClock, DefaultsRoot: defaultsRoot, Assets: assets,
	})
	if err != nil {
		t.Fatalf("catalog.New: %v", err)
	}
	f.service = svc
	return f
}

func fixedClock() time.Time { return testNow }

func serviceOn(t *testing.T, f *fixture, defaultsRoot string, assets catalog.AssetPort) *catalog.Service {
	t.Helper()
	svc, err := catalog.New(catalog.Deps{
		DB: f.db, Universes: f.universes, Characters: f.characters, Lorebooks: f.lorebooks,
		Promptbook: f.promptbook, Clock: fixedClock, DefaultsRoot: defaultsRoot, Assets: assets,
	})
	if err != nil {
		t.Fatalf("catalog.New: %v", err)
	}
	return svc
}

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func mustRaw(t *testing.T, v any) json.RawMessage {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func universeBundle(t *testing.T, items ...universe.CardInput) bundle.JSONBundle {
	t.Helper()
	raws := make([]json.RawMessage, len(items))
	for i, item := range items {
		raws[i] = mustRaw(t, item)
	}
	b, err := bundle.EncodeJSON(bundle.KindUniverse, raws)
	if err != nil {
		t.Fatalf("EncodeJSON: %v", err)
	}
	return b
}

func TestTemplateCatalogLoadListImport(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	empty := newFixture(t, filepath.Join(t.TempDir(), "missing"), nil)
	emptyList, err := empty.service.ListTemplates(ctx)
	if err != nil || len(emptyList.Universes) != 0 || len(emptyList.Characters) != 0 || emptyList.Warnings == nil {
		t.Fatalf("empty templates = %+v, %v", emptyList, err)
	}

	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "universes"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, "characters"), 0o755); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(root, "universes", "mira.json"), `{
		"name":"Mira","created_by":"Alice","version":"1.0","tags":["t"],
		"data":{"instructions":[{"name":"base","instructions":"Speak."}],
		"lorebook":[{"key":"k","position":0,"spec":{"description":"lore"}}]}
	}`)
	writeFile(t, filepath.Join(root, "characters", "rowan.json"), `{
		"name":"Rowan","persona":true,
		"data":{"description":{"description":"A healer."},
		"entries":[{"key":"e","position":0,"spec":{"description":"extra"}}]}
	}`)
	f := newFixture(t, root, nil)
	list, err := f.service.ListTemplates(ctx)
	if err != nil {
		t.Fatalf("ListTemplates: %v", err)
	}
	if len(list.Universes) != 1 || list.Universes[0].Name != "7L7_Mira" || list.Universes[0].DisplayName != "Mira" || list.Universes[0].Imported {
		t.Fatalf("universe templates = %+v", list.Universes)
	}
	if len(list.Characters) != 1 || list.Characters[0].Name != "7L7_Rowan" || list.Characters[0].DisplayName != "Rowan" || list.Characters[0].Imported {
		t.Fatalf("character templates = %+v", list.Characters)
	}

	res, err := f.service.ImportTemplates(ctx, catalog.TemplateImportRequest{
		Universes: []string{"7L7_Mira"}, Characters: []string{"7L7_Rowan"}, Mode: library.ModeSkip,
	})
	if err != nil || res.Tally.Added != 2 || res.Tally.Imported() != 2 || res.Warnings == nil || res.Unresolved == nil {
		t.Fatalf("import templates = %+v, %v", res, err)
	}
	list, err = f.service.ListTemplates(ctx)
	if err != nil || !list.Universes[0].Imported || !list.Characters[0].Imported {
		t.Fatalf("imported state = %+v, %v", list, err)
	}
	// Re-import identical content is duplicate; copy never duplicates identical.
	res, err = f.service.ImportTemplates(ctx, catalog.TemplateImportRequest{
		Universes: []string{"7L7_Mira"}, Characters: []string{"7L7_Rowan"}, Mode: library.ModeCopy,
	})
	if err != nil || res.Tally.Duplicate != 2 {
		t.Fatalf("duplicate import = %+v, %v", res, err)
	}
	// Unknown template name is rejected.
	if _, err := f.service.ImportTemplates(ctx, catalog.TemplateImportRequest{Universes: []string{"nope"}}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown template = %v", err)
	}

	// Copy mode after content changes allocates identity slots.
	writeFile(t, filepath.Join(root, "universes", "mira.json"), `{
		"name":"Mira","created_by":"Alice","version":"1.0","data":{"note":"changed"}
	}`)
	writeFile(t, filepath.Join(root, "characters", "rowan.json"), `{
		"name":"Rowan","persona":true,"data":{"description":{"description":"Changed."}}
	}`)
	f2 := newFixture(t, root, nil)
	if _, err := f2.service.ImportTemplates(ctx, catalog.TemplateImportRequest{
		Universes: []string{"7L7_Mira"}, Characters: []string{"7L7_Rowan"}, Mode: library.ModeSkip,
	}); err != nil {
		t.Fatal(err)
	}
	// Change template content again and reload on the same profile DB.
	writeFile(t, filepath.Join(root, "universes", "mira.json"), `{
		"name":"Mira","created_by":"Alice","version":"1.0","data":{"note":"second change"}
	}`)
	writeFile(t, filepath.Join(root, "characters", "rowan.json"), `{
		"name":"Rowan","persona":true,"data":{"description":{"description":"Second change."}}
	}`)
	reloaded := serviceOn(t, f2, root, nil)
	res, err = reloaded.ImportTemplates(ctx, catalog.TemplateImportRequest{
		Universes: []string{"7L7_Mira"}, Characters: []string{"7L7_Rowan"}, Mode: library.ModeCopy,
	})
	if err != nil || res.Tally.Renamed != 2 {
		t.Fatalf("copy import = %+v, %v", res, err)
	}
	if _, err := f2.universes.GetByName(ctx, "7L70_Mira"); err != nil {
		t.Fatalf("copied universe = %v", err)
	}
	if _, err := f2.characters.GetByName(ctx, "7L70_Rowan"); err != nil {
		t.Fatalf("copied character = %v", err)
	}
}

func newServiceExpectErr(t *testing.T, root string) error {
	t.Helper()
	ctx := context.Background()
	db, err := storage.Open(ctx, filepath.Join(t.TempDir(), "profile.db"), storage.Profile)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	_, err = catalog.New(catalog.Deps{
		DB: db, Universes: universe.New(db, fixedClock, universe.Hooks{}),
		Characters: character.New(db, fixedClock, character.Hooks{}),
		Lorebooks:  lorebook.New(db, fixedClock, lorebook.Hooks{}),
		Promptbook: promptbook.New(db, fixedClock, promptbook.Hooks{}),
		Clock:      fixedClock, DefaultsRoot: root,
	})
	return err
}

func TestTemplateCatalogMalformed(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "universes"), 0o755); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(root, "universes", "bad.json"), `{"name":"Bad","data":{"promptbook":["x"]}}`)
	err := newServiceExpectErr(t, root)
	if err == nil || !strings.Contains(err.Error(), "universes/bad.json") || !strings.Contains(err.Error(), "promptbook") {
		t.Fatalf("unknown field err = %v", err)
	}
	writeFile(t, filepath.Join(root, "universes", "bad.json"), `{"name":"Bad","data":{"instructions":[{"name":"i"}]}}`)
	err = newServiceExpectErr(t, root)
	if err == nil || !strings.Contains(err.Error(), "universes/bad.json") || !strings.Contains(err.Error(), "instructions") {
		t.Fatalf("missing required key err = %v", err)
	}
	if err := os.MkdirAll(filepath.Join(root, "characters"), 0o755); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(root, "characters", "bad.json"), `{"name":"Bad","extra":true}`)
	writeFile(t, filepath.Join(root, "universes", "bad.json"), `{"name":"Ok","data":{}}`)
	err = newServiceExpectErr(t, root)
	if err == nil || !strings.Contains(err.Error(), "characters/bad.json") || !strings.Contains(err.Error(), "extra") {
		t.Fatalf("character template err = %v", err)
	}
	writeFile(t, filepath.Join(root, "characters", "bad.json"), `{"name":"Fine"}`)
	if err := os.MkdirAll(filepath.Join(root, "characters", "lost", "media"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err = newServiceExpectErr(t, root); err == nil || !strings.Contains(err.Error(), "characters/lost") {
		t.Fatalf("pictures without a card err = %v", err)
	}
}

func TestImportDecisionMatrix(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newFixture(t, "", nil)

	v1 := universe.CardInput{Name: "Mira", CreatedBy: "Alice", Version: "1.0", Data: universe.CardData{Note: "v1"}}
	res, err := f.service.ImportBundle(ctx, universeBundle(t, v1), library.ModeSkip, catalog.Source{})
	if err != nil || len(res.Results) != 1 || res.Results[0].Action != library.ActionAdded || res.Results[0].Name != "7L7_Mira" || res.Results[0].ID == "" || res.Tally.Added != 1 {
		t.Fatalf("added = %+v, %v", res, err)
	}
	firstID := res.Results[0].ID
	for _, mode := range []library.Mode{library.ModeSkip, library.ModeCopy, library.ModeOverwrite} {
		res, err = f.service.ImportBundle(ctx, universeBundle(t, v1), mode, catalog.Source{})
		if err != nil || res.Results[0].Action != library.ActionDuplicate || res.Results[0].ID != firstID || res.Tally.Duplicate != 1 {
			t.Fatalf("duplicate %s = %+v, %v", mode, res, err)
		}
	}
	if cards, _ := f.universes.List(ctx); len(cards) != 1 {
		t.Fatalf("duplicate created row: %d", len(cards))
	}

	v2 := v1
	v2.Data = universe.CardData{Note: "v2"}
	res, err = f.service.ImportBundle(ctx, universeBundle(t, v2), library.ModeSkip, catalog.Source{})
	if err != nil || res.Results[0].Action != library.ActionSkipped || res.Tally.Skipped != 1 || res.Results[0].ID != firstID {
		t.Fatalf("skip = %+v, %v", res, err)
	}
	res, err = f.service.ImportBundle(ctx, universeBundle(t, v2), library.ModeCopy, catalog.Source{})
	if err != nil || res.Results[0].Action != library.ActionRenamed || res.Results[0].Name != "7L70_Mira" || res.Tally.Renamed != 1 {
		t.Fatalf("copy = %+v, %v", res, err)
	}
	if got, _ := f.universes.GetByName(ctx, "7L70_Mira"); got.Data.Note != "v2" {
		t.Fatalf("copy content = %+v", got)
	}
	res, err = f.service.ImportBundle(ctx, universeBundle(t, v2), library.ModeOverwrite, catalog.Source{})
	if err != nil || res.Results[0].Action != library.ActionOverwritten || res.Results[0].ID != firstID || res.Tally.Overwritten != 1 {
		t.Fatalf("overwrite = %+v, %v", res, err)
	}
	if got, _ := f.universes.Get(ctx, firstID); got.Data.Note != "v2" {
		t.Fatalf("overwritten content = %+v", got)
	}

	v3 := v2
	v3.CreatedBy = "Alice"
	v3.Version = "2.0"
	v3.Data = universe.CardData{Note: "v3"}
	res, err = f.service.ImportBundle(ctx, universeBundle(t, v3), library.ModeOverwrite, catalog.Source{})
	if err != nil || res.Results[0].Action != library.ActionOverwritten || res.Results[0].ID != firstID || res.Tally.Overwritten != 1 {
		t.Fatalf("update = %+v, %v", res, err)
	}
	got, _ := f.universes.Get(ctx, firstID)
	if got.Data.Note != "v3" || got.Version != "2.0" {
		t.Fatalf("updated card = %+v", got)
	}

	v4 := universe.CardInput{Name: "Mira", CreatedBy: "Bob", Version: "9.0", Data: universe.CardData{Note: "bob"}}
	res, err = f.service.ImportBundle(ctx, universeBundle(t, v4), library.ModeSkip, catalog.Source{})
	if err != nil || res.Results[0].Action != library.ActionSkipped {
		t.Fatalf("creator mismatch = %+v, %v", res, err)
	}
	res, err = f.service.ImportBundle(ctx, universeBundle(t, v4), library.ModeOverwrite, catalog.Source{})
	if err != nil || res.Results[0].Action != library.ActionOverwritten || res.Results[0].ID != firstID {
		t.Fatalf("creator overwrite = %+v, %v", res, err)
	}
	got, _ = f.universes.Get(ctx, firstID)
	if got.CreatedBy != "Bob" || got.Version != "9.0" || got.Data.Note != "bob" {
		t.Fatalf("overwritten creator = %+v", got)
	}
}

func TestImportPromptbookLorebookNamesAndEntries(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newFixture(t, "", nil)

	pb1, err := bundle.EncodeJSON(bundle.KindPromptbook, []json.RawMessage{mustRaw(t, promptbook.Input{
		Name: "Style", Placement: "instruction", Text: "Terse.",
	})})
	if err != nil {
		t.Fatal(err)
	}
	res, err := f.service.ImportBundle(ctx, pb1, library.ModeSkip, catalog.Source{})
	if err != nil || res.Results[0].Action != library.ActionAdded || res.Results[0].Name != "7L7_Style" {
		t.Fatalf("promptbook added = %+v, %v", res, err)
	}
	pb2, _ := bundle.EncodeJSON(bundle.KindPromptbook, []json.RawMessage{mustRaw(t, promptbook.Input{
		Name: "Style", Placement: "post", Text: "Different.",
	})})
	res, err = f.service.ImportBundle(ctx, pb2, library.ModeSkip, catalog.Source{})
	if err != nil || res.Results[0].Action != library.ActionSkipped {
		t.Fatalf("promptbook skip = %+v, %v", res, err)
	}
	res, err = f.service.ImportBundle(ctx, pb2, library.ModeCopy, catalog.Source{})
	if err != nil || res.Results[0].Action != library.ActionRenamed || res.Results[0].Name != "7L70_Style" {
		t.Fatalf("promptbook copy = %+v, %v", res, err)
	}

	book := lorebook.BundleItem{Name: "Lore", Entries: []lorebook.EntryInput{
		{Key: "k1", Spec: json.RawMessage(`{"description":"one"}`)},
	}}
	lb1, _ := bundle.EncodeJSON(bundle.KindLorebook, []json.RawMessage{mustRaw(t, book)})
	res, err = f.service.ImportBundle(ctx, lb1, library.ModeSkip, catalog.Source{})
	if err != nil || res.Results[0].Action != library.ActionAdded || res.Results[0].Name != "7L7_Lore" {
		t.Fatalf("lorebook added = %+v, %v", res, err)
	}
	book2 := lorebook.BundleItem{Name: "Lore", Entries: []lorebook.EntryInput{
		{Key: "k2", Spec: json.RawMessage(`{"description":"two"}`)},
	}}
	lb2, _ := bundle.EncodeJSON(bundle.KindLorebook, []json.RawMessage{mustRaw(t, book2)})
	res, err = f.service.ImportBundle(ctx, lb2, library.ModeCopy, catalog.Source{})
	if err != nil || res.Results[0].Action != library.ActionRenamed || res.Results[0].Name != "7L70_Lore" {
		t.Fatalf("lorebook copy = %+v, %v", res, err)
	}
	res, err = f.service.ImportBundle(ctx, lb2, library.ModeOverwrite, catalog.Source{})
	if err != nil || res.Results[0].Action != library.ActionOverwritten || res.Results[0].ID == "" {
		t.Fatalf("lorebook overwrite = %+v, %v", res, err)
	}
	books, _ := f.lorebooks.ListBooks(ctx)
	var original lorebook.Book
	for _, b := range books {
		if b.Name == "7L7_Lore" {
			original = b
		}
	}
	entries, err := f.lorebooks.ListEntries(ctx, original.ID)
	if err != nil || len(entries) != 1 || entries[0].Key != "k2" {
		t.Fatalf("lorebook entries after overwrite = %+v, %v", entries, err)
	}
}

func TestImportValidationAndAtomicPreValidation(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newFixture(t, "", nil)

	good := mustRaw(t, universe.CardInput{Name: "Mira", Data: universe.CardData{Note: "ok"}})
	bad := json.RawMessage(`{"name":"Bad","data":{"promptbook":["x"]}}`)
	b, err := bundle.EncodeJSON(bundle.KindUniverse, []json.RawMessage{good, bad})
	if err != nil {
		t.Fatal(err)
	}
	_, err = f.service.ImportBundle(ctx, b, library.ModeSkip, catalog.Source{})
	if !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown field import = %v", err)
	}
	if !strings.Contains(library.ErrorText(err), "items[1]") || !strings.Contains(library.ErrorText(err), "promptbook") {
		t.Fatalf("error detail = %s", library.ErrorText(err))
	}
	if cards, _ := f.universes.List(ctx); len(cards) != 0 {
		t.Fatalf("pre-validation failure wrote rows: %d", len(cards))
	}
	badKind := bundle.JSONBundle{Format: bundle.JSONFormat, Version: bundle.JSONVersion, Kind: "widget", Items: []json.RawMessage{good}}
	if _, err := f.service.ImportBundle(ctx, badKind, library.ModeSkip, catalog.Source{}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown kind = %v", err)
	}
	b2, _ := bundle.EncodeJSON(bundle.KindUniverse, []json.RawMessage{json.RawMessage(`{"name":""}`)})
	if _, err := f.service.ImportBundle(ctx, b2, library.ModeSkip, catalog.Source{}); !apperr.Is(err, apperr.CodeValidation) || !strings.Contains(library.ErrorText(err), "items[0]") {
		t.Fatalf("invalid item = %v", err)
	}
}

func TestExportImportRoundTripAllKinds(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	src := newFixture(t, "", nil)
	universeCard, err := src.universes.Create(ctx, universe.CardInput{
		Name: "Mira", CreatedBy: "Alice", Version: "1.2", Tags: []string{"scout", "Narrative", "Free-form party"},
		Data: universe.CardData{
			Note:         "note",
			Example:      "ex",
			Instructions: []universe.InstructionSet{{Name: "base", Instructions: "Speak.", DefaultToggle: true}},
			Scenarios:    []universe.Scenario{{Name: "night", Greetings: []string{"Hello"}}},
			Lorebook:     []universe.LoreEntry{{Key: "k", Position: 2, Spec: json.RawMessage(`{"description":"lore"}`)}},
		},
	})
	if err != nil {
		t.Fatalf("universe Create: %v", err)
	}
	sheet, err := src.characters.Create(ctx, character.SheetInput{
		Name: "Rowan", CreatedBy: "Alice", Version: "1.1", Tags: []string{"healer"}, Persona: true,
		Data: character.SheetData{
			Description: character.Entry{Spec: lore.Spec{Description: "A healer."}},
			Entries:     []character.LoreEntry{{Key: "gear", Position: 1, Spec: json.RawMessage(`{"description":"kit"}`)}},
			Personality: "warm", Example: "hi",
		},
	})
	if err != nil {
		t.Fatalf("character Create: %v", err)
	}
	pb, err := src.promptbook.Create(ctx, promptbook.Input{
		Name: "Style", Placement: "instruction", Text: "Terse.", Scope: []string{"user"}, CreatedBy: "Alice", Version: "1.0", Tags: []string{"t"}, Note: "For short replies",
	})
	if err != nil {
		t.Fatalf("promptbook Create: %v", err)
	}
	book, err := src.lorebooks.CreateBook(ctx, lorebook.BookInput{Name: "Lore", CreatedBy: "Alice", Version: "1.0", Tags: []string{"t"}, Note: "The harbor towns"})
	if err != nil {
		t.Fatalf("lorebook CreateBook: %v", err)
	}
	if _, err := src.lorebooks.CreateEntry(ctx, book.ID, lorebook.EntryInput{Key: "k", Position: intPtr(3), Spec: json.RawMessage(`{"description":"entry"}`)}); err != nil {
		t.Fatalf("lorebook CreateEntry: %v", err)
	}

	dst := newFixture(t, "", nil)
	for _, kindID := range []struct{ kind, id string }{
		{bundle.KindUniverse, universeCard.ID},
		{bundle.KindCharacter, sheet.ID},
		{bundle.KindPromptbook, pb.ID},
		{bundle.KindLorebook, book.ID},
	} {
		exported, _, err := src.service.ExportJSON(ctx, kindID.kind, kindID.id)
		if err != nil {
			t.Fatalf("ExportJSON %s: %v", kindID.kind, err)
		}
		if exported.Format != bundle.JSONFormat || exported.Version != bundle.JSONVersion || exported.Kind != kindID.kind || len(exported.Items) != 1 {
			t.Fatalf("export %s = %+v", kindID.kind, exported)
		}
		// Re-encode/decode the envelope strictly.
		raw, err := json.Marshal(exported)
		if err != nil {
			t.Fatal(err)
		}
		decoded, err := bundle.DecodeJSON(raw, kindID.kind)
		if err != nil {
			t.Fatalf("DecodeJSON %s: %v", kindID.kind, err)
		}
		res, err := dst.service.ImportBundle(ctx, decoded, library.ModeSkip, catalog.Source{})
		if err != nil || len(res.Results) != 1 || res.Results[0].Action != library.ActionAdded {
			t.Fatalf("import %s = %+v, %v", kindID.kind, res, err)
		}
	}

	gotCard, err := dst.universes.GetByName(ctx, universeCard.Name)
	if err != nil {
		t.Fatalf("dst universe: %v", err)
	}
	if gotCard.CreatedBy != "Alice" || gotCard.Version != "1.2" || gotCard.Data.Note != "note" || len(gotCard.Data.Scenarios) != 1 || gotCard.Data.Scenarios[0].Greetings[0] != "Hello" || len(gotCard.Data.Lorebook) != 1 || string(gotCard.Data.Lorebook[0].Spec) != `{"description":"lore"}` {
		t.Fatalf("dst card = %+v", gotCard)
	}
	// The first style tag is the one a card leans to.
	if got := strings.Join(gotCard.Tags, ","); got != "scout,Narrative,Free-form party" {
		t.Fatalf("dst card tags = %s, want them in the order given", got)
	}
	gotSheet, err := dst.characters.GetByName(ctx, sheet.Name)
	if err != nil {
		t.Fatalf("dst character: %v", err)
	}
	if !gotSheet.Persona || gotSheet.Data.Description.Description != "A healer." || len(gotSheet.Data.Entries) != 1 || gotSheet.Data.Entries[0].Position != 1 {
		t.Fatalf("dst sheet = %+v", gotSheet)
	}
	gotPB, err := dst.promptbook.GetByName(ctx, pb.Name)
	if err != nil {
		t.Fatalf("dst promptbook: %v", err)
	}
	if gotPB.Placement != "instruction" || gotPB.Text != "Terse." || gotPB.Note != "For short replies" || len(gotPB.Scope) != 1 || gotPB.Scope[0] != "user" {
		t.Fatalf("dst promptbook = %+v", gotPB)
	}
	gotBook, err := dst.lorebooks.GetBookByName(ctx, book.Name)
	if err != nil {
		t.Fatalf("dst lorebook: %v", err)
	}
	if gotBook.Note != "The harbor towns" {
		t.Fatalf("dst lorebook note = %q", gotBook.Note)
	}
	entries, err := dst.lorebooks.ListEntries(ctx, gotBook.ID)
	if err != nil || len(entries) != 1 || entries[0].Key != "k" || entries[0].Position != 3 || string(entries[0].Spec) != `{"description":"entry"}` {
		t.Fatalf("dst entries = %+v, %v", entries, err)
	}
	if _, _, err := src.service.ExportJSON(ctx, bundle.KindUniverse, "missing"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing export = %v", err)
	}
	if _, _, err := src.service.ExportJSON(ctx, "bad", "x"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("bad kind export = %v", err)
	}
}

// archiveOf packs an item and its files.
func archiveOf(t *testing.T, kind string, item any, files ...bundle.File) []byte {
	t.Helper()
	card, err := bundle.CardFile(kind, item)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := bundle.WriteArchive(append(files, card), fixedClock())
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestArchiveExportImportAndAssets(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	src := newFixture(t, "", nil)
	card, err := src.universes.Create(ctx, universe.CardInput{
		Name: "Mira", CreatedBy: "Alice", Version: "1.0", Data: universe.CardData{Note: "note"},
	})
	if err != nil {
		t.Fatal(err)
	}
	sheet, err := src.characters.Create(ctx, character.SheetInput{
		Name: "Rowan", Persona: true, Data: character.SheetData{Description: character.Entry{Spec: lore.Spec{Description: "healer"}}},
	})
	if err != nil {
		t.Fatal(err)
	}
	first, _, err := src.service.ExportArchive(ctx, bundle.KindUniverse, card.ID)
	if err != nil {
		t.Fatalf("ExportArchive: %v", err)
	}
	second, _, err := src.service.ExportArchive(ctx, bundle.KindUniverse, card.ID)
	if err != nil || string(first) != string(second) {
		t.Fatalf("archive bytes not deterministic: %v", err)
	}
	archive, err := bundle.ReadArchive(first, bundle.DefaultLimits())
	if err != nil || archive.Kind != bundle.KindUniverse || len(archive.Files) != 0 || !strings.Contains(string(archive.Item), card.Name) {
		t.Fatalf("archive = %+v, %v", archive, err)
	}

	dst := newFixture(t, "", nil)
	res, err := dst.service.ImportArchive(ctx, first, library.ModeSkip, catalog.Source{})
	if err != nil || len(res.Results) != 1 || res.Results[0].Action != library.ActionAdded || res.Tally.Added != 1 {
		t.Fatalf("ImportArchive = %+v, %v", res, err)
	}
	got, err := dst.universes.GetByName(ctx, card.Name)
	if err != nil || got.Data.Note != "note" || got.CreatedBy != "Alice" {
		t.Fatalf("imported card = %+v, %v", got, err)
	}
	res, err = dst.service.ImportArchive(ctx, first, library.ModeSkip, catalog.Source{})
	if err != nil || res.Results[0].Action != library.ActionDuplicate || res.Results[0].ID != got.ID {
		t.Fatalf("duplicate archive = %+v, %v", res, err)
	}

	// Character archive round trip.
	rawSheet, _, err := src.service.ExportArchive(ctx, bundle.KindCharacter, sheet.ID)
	if err != nil {
		t.Fatalf("ExportArchive character: %v", err)
	}
	res, err = dst.service.ImportArchive(ctx, rawSheet, library.ModeSkip, catalog.Source{})
	if err != nil || res.Results[0].Action != library.ActionAdded {
		t.Fatalf("ImportArchive character = %+v, %v", res, err)
	}
	if got, err := dst.characters.GetByName(ctx, sheet.Name); err != nil || !got.Persona || got.Data.Description.Description != "healer" {
		t.Fatalf("imported sheet = %+v, %v", got, err)
	}

	// Unsupported archive kind.
	if _, _, err := src.service.ExportArchive(ctx, bundle.KindPromptbook, "x"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("bad archive kind = %v", err)
	}

	// Asset-bearing archive without a media port returns explicit not_configured.
	withAsset := archiveOf(t, bundle.KindUniverse, universe.CardInput{Name: "Mira"}, bundle.File{Path: "media/map.png", Data: []byte("map")})
	fresh := newFixture(t, "", nil)
	if _, err := fresh.service.ImportArchive(ctx, withAsset, library.ModeSkip, catalog.Source{}); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("asset archive without port = %v", err)
	}
	if cards, _ := fresh.universes.List(ctx); len(cards) != 0 {
		t.Fatalf("not_configured still wrote rows: %d", len(cards))
	}

	// With an asset port, export includes asset files and import passes relative paths.
	port := &fakeAssets{files: []bundle.File{{Path: "assets/map.txt", Data: []byte("map")}}}
	withPort := serviceOn(t, src, "", port)
	assetRaw, _, err := withPort.ExportArchive(ctx, bundle.KindUniverse, card.ID)
	if err != nil {
		t.Fatalf("asset ExportArchive: %v", err)
	}
	if archive, err = bundle.ReadArchive(assetRaw, bundle.DefaultLimits()); err != nil || len(archive.Files) != 1 {
		t.Fatalf("asset archive = %+v, %v", archive, err)
	}
	importPort := &fakeAssets{}
	target := newFixture(t, "", importPort)
	res, err = target.service.ImportArchive(ctx, assetRaw, library.ModeSkip, catalog.Source{})
	if err != nil || res.Results[0].Action != library.ActionAdded {
		t.Fatalf("asset import = %+v, %v", res, err)
	}
	if len(importPort.imported) != 1 || importPort.imported[0].Path != "assets/map.txt" || string(importPort.imported[0].Data) != "map" {
		t.Fatalf("import port files = %+v", importPort.imported)
	}
	if !importPort.gotTx {
		t.Fatal("ImportAssetsTx did not receive the profile transaction")
	}

	// A failing asset port aborts the entity write (transaction rollback).
	failing := &fakeAssets{importErr: errors.New("asset failure")}
	rollback := newFixture(t, "", failing)
	if _, err := rollback.service.ImportArchive(ctx, assetRaw, library.ModeSkip, catalog.Source{}); err == nil {
		t.Fatal("expected asset import failure")
	}
	if cards, _ := rollback.universes.List(ctx); len(cards) != 0 {
		t.Fatalf("asset failure left entity rows: %d", len(cards))
	}
}

type fakeAssets struct {
	files     []bundle.File
	imported  []bundle.File
	importErr error
	gotTx     bool
}

func (f *fakeAssets) FirstPicture(files []bundle.File) ([]byte, string, error) {
	return files[0].Data, "image/webp", nil
}

func (f *fakeAssets) ExportAssets(ctx context.Context, kind, id string, _ bool) ([]bundle.File, error) {
	return f.files, nil
}

func (f *fakeAssets) HasAssetsTx(context.Context, storage.Tx, string, string, []bundle.File) (bool, error) {
	return len(f.imported) > 0, nil
}

func (f *fakeAssets) ImportAssetsTx(ctx context.Context, tx storage.Tx, kind, id string, files []bundle.File) error {
	if f.importErr != nil {
		return f.importErr
	}
	f.gotTx = f.gotTx || tx != nil
	f.imported = append(f.imported, files...)
	return nil
}

func intPtr(v int) *int { return &v }

var testMediaPNG = []byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01")

func newMediaFixture(t *testing.T) (*fixture, *media.Manager, *media.Store) {
	t.Helper()
	ctx := context.Background()
	db, err := storage.Open(ctx, filepath.Join(t.TempDir(), "profile.db"), storage.Profile)
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	f := &fixture{
		db:         db,
		universes:  universe.New(db, fixedClock, universe.Hooks{}),
		characters: character.New(db, fixedClock, character.Hooks{}),
		lorebooks:  lorebook.New(db, fixedClock, lorebook.Hooks{}),
		promptbook: promptbook.New(db, fixedClock, promptbook.Hooks{}),
	}
	store := media.NewStore(t.TempDir())
	mgr := media.NewManager(db, store, fixedClock, media.Hooks{
		EntityExists: func(ctx context.Context, kind, id string) error {
			switch kind {
			case "character":
				_, err := f.characters.Get(ctx, id)
				return err
			case "universe":
				cardID, _ := universe.SplitMediaID(id)
				_, err := f.universes.Get(ctx, cardID)
				return err
			default:
				return apperr.Validation("invalid entity kind", kind)
			}
		},
	})
	svc, err := catalog.New(catalog.Deps{
		DB: db, Universes: f.universes, Characters: f.characters, Lorebooks: f.lorebooks,
		Promptbook: f.promptbook, Clock: fixedClock, DefaultsRoot: "", Assets: mgr,
	})
	if err != nil {
		t.Fatalf("catalog.New: %v", err)
	}
	f.service = svc
	return f, mgr, store
}

func countFiles(t *testing.T, root string) int {
	t.Helper()
	count := 0
	err := filepath.Walk(root, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			if os.IsNotExist(err) {
				return nil
			}
			return err
		}
		if !info.IsDir() {
			count++
		}
		return nil
	})
	if err != nil && !os.IsNotExist(err) {
		t.Fatalf("walk %s: %v", root, err)
	}
	return count
}

type failAfterImport struct{ *media.Manager }

func (p failAfterImport) ImportAssetsTx(ctx context.Context, tx storage.Tx, kind, id string, files []bundle.File) error {
	if err := p.Manager.ImportAssetsTx(ctx, tx, kind, id, files); err != nil {
		return err
	}
	return apperr.Conflict("late failure", nil)
}

func TestMediaAssetPortArchiveRoundTripAndRollback(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	src, srcMedia, _ := newMediaFixture(t)
	card, err := src.universes.Create(ctx, universe.CardInput{
		Name: "Mira", CreatedBy: "Alice", Version: "1.0", Data: universe.CardData{Note: "note"},
	})
	if err != nil {
		t.Fatal(err)
	}
	asset, err := srcMedia.Add(ctx, "universe", card.ID, testMediaPNG, []string{" cover ", "art"}, "  Hero portrait  ")
	if err != nil {
		t.Fatalf("media Add: %v", err)
	}
	if len(asset.Tags) != 2 || asset.Tags[0] != "cover" || asset.Note != "Hero portrait" {
		t.Fatalf("asset normalization = %+v", asset)
	}
	raw, _, err := src.service.ExportArchive(ctx, bundle.KindUniverse, card.ID)
	if err != nil {
		t.Fatalf("ExportArchive: %v", err)
	}
	archive, err := bundle.ReadArchive(raw, bundle.DefaultLimits())
	if err != nil {
		t.Fatalf("ReadArchive: %v", err)
	}
	if len(archive.Files) != 2 || archive.Files[0].Path != "media/cover-1.png" || !bytes.Equal(archive.Files[0].Data, testMediaPNG) ||
		archive.Files[1].Path != "media/manifest.json" || !strings.Contains(string(archive.Files[1].Data), asset.ID) {
		t.Fatalf("archive entries = %+v", archive.Files)
	}

	dst, dstMedia, dstStore := newMediaFixture(t)
	res, err := dst.service.ImportArchive(ctx, raw, library.ModeSkip, catalog.Source{})
	if err != nil || len(res.Results) != 1 || res.Results[0].Action != library.ActionAdded {
		t.Fatalf("ImportArchive = %+v, %v", res, err)
	}
	got, err := dst.universes.GetByName(ctx, card.Name)
	if err != nil {
		t.Fatalf("imported universe: %v", err)
	}
	list, err := dstMedia.List(ctx, "universe", got.ID)
	if err != nil || len(list) != 1 {
		t.Fatalf("imported media list = %+v, %v", list, err)
	}
	if list[0].ID != asset.ID || list[0].MIME != "image/png" || list[0].Note != "Hero portrait" ||
		len(list[0].Tags) != 2 || list[0].Tags[0] != "cover" || list[0].Tags[1] != "art" {
		t.Fatalf("imported asset = %+v", list[0])
	}
	if data, err := dstStore.Read(ctx, list[0].StoragePath); err != nil || !bytes.Equal(data, testMediaPNG) {
		t.Fatalf("imported bytes = %v", err)
	}

	// A manifest-invalid archive fails inside ImportAssetsTx after the entity
	// write and rolls the entity back with no files left behind.
	badArchive := archiveOf(t, bundle.KindUniverse, universe.CardInput{Name: "Broken", Data: universe.CardData{Note: "broken"}},
		bundle.File{Path: "media/manifest.json", Data: []byte(`{"version":1,"assets":[{"file":"missing.png","tags":[]}]}`)})
	if _, err := dst.service.ImportArchive(ctx, badArchive, library.ModeSkip, catalog.Source{}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("bad archive import = %v", err)
	}
	if _, err := dst.universes.GetByName(ctx, "7L7_Broken"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("bad archive left universe: %v", err)
	}
	if got := countFiles(t, dstStore.Root()); got != 1 {
		t.Fatalf("files after bad archive = %d want 1", got)
	}

	// A failure after the gallery is written compensates the new files and
	// rolls the entity back.
	secondArchive := archiveOf(t, bundle.KindUniverse, universe.CardInput{Name: "Second", Data: universe.CardData{Note: "second"}},
		bundle.File{Path: "media/cover-1.png", Data: []byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x02\x00\x00\x00\x02")},
		bundle.File{Path: "media/manifest.json", Data: []byte(`{"version":1,"assets":[{"id":"` + asset.ID + `","file":"cover-1.png","tags":[]}]}`)})
	failing, err := catalog.New(catalog.Deps{
		DB: dst.db, Universes: dst.universes, Characters: dst.characters, Lorebooks: dst.lorebooks,
		Promptbook: dst.promptbook, Clock: fixedClock, Assets: failAfterImport{dstMedia},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := failing.ImportArchive(ctx, secondArchive, library.ModeSkip, catalog.Source{}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("failing archive import = %v", err)
	}
	if _, err := dst.universes.GetByName(ctx, "7L7_Second"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("colliding archive left universe: %v", err)
	}
	if got := countFiles(t, dstStore.Root()); got != 1 {
		t.Fatalf("files after colliding archive = %d want 1", got)
	}
}

func TestDuplicateCopiesContentAndGallery(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f, mgr, _ := newMediaFixture(t)
	card, err := f.universes.Create(ctx, universe.CardInput{Name: "Mira", Data: universe.CardData{Note: "note"}})
	if err != nil {
		t.Fatal(err)
	}
	asset, err := mgr.Add(ctx, "universe", card.ID, testMediaPNG, []string{"art"}, "portrait")
	if err != nil {
		t.Fatal(err)
	}
	id, err := f.service.Duplicate(ctx, bundle.KindUniverse, card.ID)
	if err != nil {
		t.Fatalf("Duplicate: %v", err)
	}
	got, err := f.universes.Get(ctx, id)
	if err != nil || id == card.ID || got.Name == card.Name || got.DisplayName != card.DisplayName || got.Data.Note != "note" {
		t.Fatalf("copy = %+v, %v", got, err)
	}
	list, err := mgr.List(ctx, "universe", id)
	if err != nil || len(list) != 1 || list[0].ID == asset.ID || list[0].Note != "portrait" {
		t.Fatalf("copied gallery = %+v, %v", list, err)
	}
	if orig, err := mgr.List(ctx, "universe", card.ID); err != nil || len(orig) != 1 {
		t.Fatalf("source gallery = %+v, %v", orig, err)
	}

	book, err := f.lorebooks.CreateBook(ctx, lorebook.BookInput{Name: "Atlas"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.lorebooks.CreateEntry(ctx, book.ID, lorebook.EntryInput{
		Key: "north", Spec: json.RawMessage(`{"description":"cold","constant":true}`),
	}); err != nil {
		t.Fatal(err)
	}
	bookCopy, err := f.service.Duplicate(ctx, bundle.KindLorebook, book.ID)
	if err != nil {
		t.Fatalf("Duplicate lorebook: %v", err)
	}
	if entries, err := f.lorebooks.ListEntries(ctx, bookCopy); err != nil || len(entries) != 1 || entries[0].Key != "north" {
		t.Fatalf("copied entries = %+v, %v", entries, err)
	}
}

// A gallery card imported as a copy next to its source takes fresh asset ids
// and leaves the source gallery untouched.
func TestArchiveCopyImportNextToSource(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f, mgr, _ := newMediaFixture(t)
	card, err := f.universes.Create(ctx, universe.CardInput{Name: "Mira", Data: universe.CardData{Note: "note"}})
	if err != nil {
		t.Fatal(err)
	}
	asset, err := mgr.Add(ctx, "universe", card.ID, testMediaPNG, []string{"art"}, "portrait")
	if err != nil {
		t.Fatal(err)
	}
	raw, _, err := f.service.ExportArchive(ctx, bundle.KindUniverse, card.ID)
	if err != nil {
		t.Fatal(err)
	}
	// Edit the source so the archive is no longer an identical duplicate.
	if _, err := f.universes.Update(ctx, card.ID, card.Revision, universe.CardInput{Name: card.Name, Data: universe.CardData{Note: "edited"}}); err != nil {
		t.Fatal(err)
	}
	res, err := f.service.ImportArchive(ctx, raw, library.ModeCopy, catalog.Source{})
	if err != nil || len(res.Results) != 1 || res.Results[0].ID == card.ID {
		t.Fatalf("ImportArchive copy = %+v, %v", res, err)
	}
	list, err := mgr.List(ctx, "universe", res.Results[0].ID)
	if err != nil || len(list) != 1 || list[0].ID == asset.ID || list[0].Note != "portrait" {
		t.Fatalf("copied gallery = %+v, %v", list, err)
	}
	if orig, err := mgr.List(ctx, "universe", card.ID); err != nil || len(orig) != 1 || orig[0].ID != asset.ID {
		t.Fatalf("source gallery = %+v, %v", orig, err)
	}
}

// starterMark is the marker the seed manager stores in the profile.
type starterMark struct{ chosen bool }

func (m *starterMark) StarterChosen(context.Context) (bool, error) { return m.chosen, nil }

func (m *starterMark) MarkStarterChosenTx(context.Context, storage.Tx) error {
	m.chosen = true
	return nil
}

func TestTemplateListDescribesAndWaitsForTheChoice(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	for _, dir := range []string{"universes", "characters"} {
		if err := os.MkdirAll(filepath.Join(root, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	writeFile(t, filepath.Join(root, "universes", "mira.json"), `{"name":"7L7_Mira","created_by":"Alice","version":"1.0","data":{"note":" A harbor. ","scenarios":[{"name":"Docks","greetings":["Hi"]}],"characters":[{"key":"tom","name":"Tom"}]}}`)
	writeFile(t, filepath.Join(root, "characters", "me.json"), `{"name":"7L7_Me","created_by":"Alice","version":"1.0","persona":true,"data":{"description":{"description":"Me."}}}`)
	f := newFixture(t, "", nil)
	svc, err := catalog.New(catalog.Deps{
		DB: f.db, Universes: f.universes, Characters: f.characters, Lorebooks: f.lorebooks,
		Promptbook: f.promptbook, Clock: fixedClock, DefaultsRoot: root, Starter: &starterMark{},
	})
	if err != nil {
		t.Fatal(err)
	}
	list, err := svc.ListTemplates(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if u := list.Universes[0]; !list.ChoicePending || u.Description != "A harbor." || u.Scenarios != 1 || u.Characters != 1 || u.Lore != 0 || u.Imported {
		t.Errorf("new profile = %+v", list)
	}
	if c := list.Characters[0]; !c.Persona || c.Description != "Me." {
		t.Errorf("character = %+v", c)
	}

	if _, err := svc.ImportTemplates(ctx, catalog.TemplateImportRequest{Universes: []string{"7L7_None"}}); err == nil {
		t.Fatal("unknown template imported")
	}
	if list, _ := svc.ListTemplates(ctx); !list.ChoicePending {
		t.Error("a refused import answered the choice")
	}
	if _, err := svc.ImportTemplates(ctx, catalog.TemplateImportRequest{}); err != nil {
		t.Fatal(err)
	}
	if list, _ := svc.ListTemplates(ctx); list.ChoicePending || list.Universes[0].Imported {
		t.Errorf("after choosing nothing = %+v", list)
	}
}

func TestTemplateCatalogTellsNewerFromEdited(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "universes"), 0o755); err != nil {
		t.Fatal(err)
	}
	f := newFixture(t, "", nil)
	ship := func(note string) *catalog.Service {
		t.Helper()
		writeFile(t, filepath.Join(root, "universes", "mira.json"), `{"name":"7L7_Mira","created_by":"Alice","version":"1.0","data":{"note":"`+note+`"}}`)
		svc, err := catalog.New(catalog.Deps{
			DB: f.db, Universes: f.universes, Characters: f.characters, Lorebooks: f.lorebooks,
			Promptbook: f.promptbook, Clock: fixedClock, DefaultsRoot: root, Starter: &starterMark{},
		})
		if err != nil {
			t.Fatal(err)
		}
		return svc
	}
	check := func(svc *catalog.Service, when string, newer, edited bool) {
		t.Helper()
		list, err := svc.ListTemplates(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if got := list.Universes[0]; !got.Imported || got.Newer != newer || got.Edited != edited {
			t.Errorf("%s = %+v, want newer %v, edited %v", when, got, newer, edited)
		}
	}
	take := func(svc *catalog.Service, mode library.Mode) {
		t.Helper()
		if _, err := svc.ImportTemplates(ctx, catalog.TemplateImportRequest{Universes: []string{"7L7_Mira"}, Mode: mode}); err != nil {
			t.Fatal(err)
		}
	}
	edit := func(note string) {
		t.Helper()
		card, err := f.universes.GetByName(ctx, "7L7_Mira")
		if err != nil {
			t.Fatal(err)
		}
		in := universe.CardInput{Name: card.Name, CreatedBy: card.CreatedBy, Version: card.Version, Tags: card.Tags, Data: card.Data}
		in.Data.Note = note
		if _, err := f.universes.Update(ctx, card.ID, card.Revision, in); err != nil {
			t.Fatal(err)
		}
	}

	text := func(want string) {
		t.Helper()
		if card, err := f.universes.GetByName(ctx, "7L7_Mira"); err != nil || card.Data.Note != want {
			t.Fatalf("note = %q, %v, want %q", card.Data.Note, err, want)
		}
	}

	first := ship("one")
	take(first, library.ModeSkip)
	check(first, "as shipped", false, false)
	second := ship("two")
	check(second, "newer shipped", true, false)
	take(second, library.ModeCopy)
	check(second, "after a copy", true, false)
	take(second, library.ModeSkip)
	check(second, "untouched, updated", false, false)
	text("two")
	edit("mine")
	check(second, "edited", false, true)
	third := ship("three")
	check(third, "edited, newer shipped", true, true)
	take(third, library.ModeSkip)
	take(third, library.ModeCopy)
	check(third, "after skipping and copying", true, true)
	text("mine")
	take(third, library.ModeOverwrite)
	check(third, "after overwriting", false, false)
	text("three")
	ship("four")
	edit("four")
	check(ship("four"), "edited into the shipped text", false, false)

	edit("mine again")
	card, err := f.universes.GetByName(ctx, "7L7_Mira")
	if err != nil {
		t.Fatal(err)
	}
	fifth := ship("five")
	if src, err := fifth.Source(ctx, "universe", card.ID); err != nil || src.Origin != catalog.OriginShipped || !src.Edited || !src.Newer {
		t.Fatalf("source = %+v, %v", src, err)
	}
	if src, err := fifth.ResetToSource(ctx, "universe", card.ID, card.Revision); err != nil || src.Edited || src.Newer {
		t.Fatalf("reset = %+v, %v", src, err)
	}
	text("five")
}

// Cards that came in before profile migration 29 have a fingerprint made with
// the former default surfaces. That alone is no new version, a new text is.
func TestFormerDefaultSurfacesAreNoNewVersion(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	for _, dir := range []string{"universes", "characters"} {
		if err := os.MkdirAll(filepath.Join(root, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	f := newFixture(t, "", nil)
	ship := func(text, surfaces string) *catalog.Service {
		t.Helper()
		data := `"data":{"description":{"description":"` + text + `"` + surfaces + `}}`
		writeFile(t, filepath.Join(root, "universes", "mira.json"), `{"name":"7L7_Mira","created_by":"Alice","version":"1.0","data":{"characters":[{"key":"tom","name":"Tom",`+data+`}]}}`)
		writeFile(t, filepath.Join(root, "characters", "me.json"), `{"name":"7L7_Me","created_by":"Alice","version":"1.0",`+data+`}`)
		svc, err := catalog.New(catalog.Deps{
			DB: f.db, Universes: f.universes, Characters: f.characters, Lorebooks: f.lorebooks,
			Promptbook: f.promptbook, Clock: fixedClock, DefaultsRoot: root, Starter: &starterMark{},
		})
		if err != nil {
			t.Fatal(err)
		}
		return svc
	}
	check := func(svc *catalog.Service, when string, newer, edited bool) {
		t.Helper()
		list, err := svc.ListTemplates(ctx)
		if err != nil {
			t.Fatal(err)
		}
		for _, got := range append(list.Universes, list.Characters...) {
			if !got.Imported || got.Newer != newer || got.Edited != edited {
				t.Errorf("%s = %+v, want newer %v, edited %v", when, got, newer, edited)
			}
		}
	}

	former := ship("One.", `,"surfaces":["user","party"]`)
	if _, err := former.ImportTemplates(ctx, catalog.TemplateImportRequest{Universes: []string{"7L7_Mira"}, Characters: []string{"7L7_Me"}}); err != nil {
		t.Fatal(err)
	}
	check(ship("One.", ""), "only the default differs", false, false)
	check(ship("Two.", ""), "another text", true, false)
	check(ship("One.", `,"surfaces":["user"]`), "surfaces of its own", true, false)

	card, err := f.universes.GetByName(ctx, "7L7_Mira")
	if err != nil {
		t.Fatal(err)
	}
	in := universe.CardInput{Name: card.Name, CreatedBy: card.CreatedBy, Version: card.Version, Tags: card.Tags, Data: card.Data}
	in.Data.Note = "mine"
	if _, err := f.universes.Update(ctx, card.ID, card.Revision, in); err != nil {
		t.Fatal(err)
	}
	sheet, err := f.characters.GetByName(ctx, "7L7_Me")
	if err != nil {
		t.Fatal(err)
	}
	mine := character.SheetInput{Name: sheet.Name, CreatedBy: sheet.CreatedBy, Version: sheet.Version, Tags: sheet.Tags, Data: sheet.Data}
	mine.Data.Note = "mine"
	if _, err := f.characters.Update(ctx, sheet.ID, sheet.Revision, mine); err != nil {
		t.Fatal(err)
	}
	check(ship("One.", ""), "edited, only the default differs", false, true)
	check(ship("Two.", ""), "edited, another text", true, true)
}

// A newer card from the same file changes the text; pictures somebody added
// stay unless they ask for an overwrite.
func TestSkipKeepsPicturesAddedHere(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f, mgr, _ := newMediaFixture(t)
	bring := func(note string, mode library.Mode) catalog.Result {
		t.Helper()
		raw := archiveOf(t, bundle.KindUniverse, universe.CardInput{Name: "Mira", Data: universe.CardData{Note: note}}, bundle.File{Path: "media/portrait.png", Data: testMediaPNG})
		res, err := f.service.ImportArchive(ctx, raw, mode, catalog.FileSource("mira.zip"))
		if err != nil {
			t.Fatal(err)
		}
		return res.Results[0]
	}
	id := bring("one", library.ModeSkip).ID
	added, err := mgr.Add(ctx, "universe", id, testMediaPNG, nil, "mine")
	if err != nil {
		t.Fatal(err)
	}
	holds := func() (int, bool) {
		list, err := mgr.List(ctx, "universe", id)
		if err != nil {
			t.Fatal(err)
		}
		return len(list), slices.ContainsFunc(list, func(a media.Asset) bool { return a.ID == added.ID })
	}
	if got := bring("two", library.ModeSkip); got.Action != library.ActionUpdated {
		t.Fatalf("second version = %s", got.Action)
	}
	if n, mine := holds(); n != 2 || !mine {
		t.Fatalf("after skip: %d pictures, mine %v", n, mine)
	}
	bring("three", library.ModeOverwrite)
	if n, mine := holds(); n != 1 || mine {
		t.Fatalf("after overwrite: %d pictures, mine %v", n, mine)
	}
}
