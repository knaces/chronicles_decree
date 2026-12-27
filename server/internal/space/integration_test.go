package space_test

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/catalog"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/promptbook"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/quickreply"
	"chronicles-decree/server/internal/seed"
	"chronicles-decree/server/internal/space"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/uistate"
	"chronicles-decree/server/internal/universe"
)

type spaceFixtures struct {
	apiID      string
	connID     string
	universeID string
	uiKey      string
}

func seedSpaceFixtures(t *testing.T, sp *space.Space) spaceFixtures {
	t.Helper()
	ctx := context.Background()
	var fx spaceFixtures

	if _, err := sp.Secrets.Set(ctx, "secret1", "plaintext", ""); err != nil {
		t.Fatalf("Secrets.Set: %v", err)
	}
	apiRow, err := sp.Providers.CreateAPI(ctx, provider.APIInput{
		Name:           "Seed API",
		Protocol:       "openai",
		BaseURL:        "http://127.0.0.1:9999/v1",
		EndpointMode:   "api",
		AuthMode:       "bearer",
		SecretName:     "secret1",
		MaxConcurrency: 1,
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	fx.apiID = apiRow.ID
	conn, err := sp.Providers.CreateConnection(ctx, provider.ConnectionInput{
		Name:           "conn1",
		Type:           "chat",
		APIID:          apiRow.ID,
		Model:          "gpt-test",
		ContextSize:    4096,
		MaxConcurrency: 1,
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	fx.connID = conn.ID

	card, err := sp.Universes.Create(ctx, universe.CardInput{
		Name: "Reset World",
		Data: universe.CardData{},
	})
	if err != nil {
		t.Fatalf("Universes.Create: %v", err)
	}
	fx.universeID = card.ID
	if _, err := sp.Characters.Create(ctx, character.SheetInput{
		Name: "Reset Hero",
		Data: character.SheetData{
			Description: character.Entry{Spec: lore.Spec{Description: "desc"}},
			Notes:       character.Entry{Spec: lore.Spec{Description: "notes"}},
		},
	}); err != nil {
		t.Fatalf("Characters.Create: %v", err)
	}
	if _, err := sp.Lorebooks.CreateBook(ctx, lorebook.BookInput{Name: "Reset Book"}); err != nil {
		t.Fatalf("Lorebooks.CreateBook: %v", err)
	}
	if _, err := sp.Promptbook.Create(ctx, promptbook.Input{
		Name:      "Reset Prompt",
		Placement: "instruction",
		Text:      "hello",
	}); err != nil {
		t.Fatalf("Promptbook.Create: %v", err)
	}
	if _, err := sp.QuickReplies.Create(ctx, quickreply.Input{Name: "Reset Reply", Text: "hi"}); err != nil {
		t.Fatalf("QuickReplies.Create: %v", err)
	}
	fx.uiKey = "panel"
	value := json.RawMessage(`{"open":true}`)
	if _, err := sp.UIState.Put(ctx, "ui1", "layout", fx.uiKey, uistate.PutRequest{Revision: 0, Value: &value}); err != nil {
		t.Fatalf("UIState.Put: %v", err)
	}
	return fx
}

func TestSpaceOpensManagersAndResetHooksRespectKeepFlags(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	clk := newTestClock()
	m := space.NewManager(dataDir, loadShippedDefaults(t), clk.Now, space.Options{IdleTTL: time.Hour})
	t.Cleanup(func() { _ = m.Close(ctx) })

	const accountID = "acct-w2w6"
	sp, release, err := m.BeginUse(ctx, accountID)
	if err != nil {
		t.Fatalf("BeginUse: %v", err)
	}
	defer release()

	if sp.Secrets == nil || sp.Providers == nil || sp.Universes == nil || sp.Characters == nil ||
		sp.Lorebooks == nil || sp.Promptbook == nil || sp.QuickReplies == nil || sp.Catalog == nil ||
		sp.Sharing == nil || sp.UIState == nil {
		t.Fatal("space did not populate the provider, library, and UI-state managers")
	}

	// Shipped promptbook seeds are materialized on open and tracked in
	// provenance under the promptbook unit.
	seededEntries, err := sp.Promptbook.List(ctx)
	if err != nil {
		t.Fatalf("Promptbook.List: %v", err)
	}
	seededIDs := map[string]bool{}
	for _, entry := range seededEntries {
		seededIDs[entry.ID] = true
	}
	for _, id := range []string{"user_agency", "image_trigger"} {
		if !seededIDs[id] {
			t.Fatalf("shipped promptbook seed %q missing from %v", id, seededEntries)
		}
	}
	prov, err := sp.Seeds.Provenance(ctx)
	if err != nil {
		t.Fatalf("Seeds.Provenance: %v", err)
	}
	seededPromptbookPaths := map[string]bool{}
	for _, item := range prov {
		if item.Unit == "promptbook" && item.Status == "seeded" {
			seededPromptbookPaths[item.Path] = true
		}
	}
	for _, path := range []string{"promptbook.user_agency", "promptbook.image_trigger"} {
		if !seededPromptbookPaths[path] {
			t.Fatalf("promptbook provenance seed %q missing: %+v", path, prov)
		}
	}

	assertSeedResetApplied := func() {
		t.Helper()
		snap, err := sp.Profile.Get(ctx)
		if err != nil {
			t.Fatalf("Profile.Get: %v", err)
		}
		if _, ok := config.GetPath(snap.Values, "generation.api_slots"); !ok {
			t.Fatalf("seeds not reapplied after reset: %v", snap.Values)
		}
	}
	assertLibrariesCleared := func() {
		t.Helper()
		templates, err := sp.Catalog.ListTemplates(ctx)
		if err != nil {
			t.Fatalf("ListTemplates after reset: %v", err)
		}
		cards, err := sp.Universes.List(ctx)
		if err != nil || len(cards) != len(templates.Universes) {
			t.Fatalf("universes after reset = %d cards, err %v; want %d shipped templates", len(cards), err, len(templates.Universes))
		}
		cardNames := map[string]bool{}
		for _, card := range cards {
			cardNames[card.Name] = true
			if card.DisplayName == "Reset World" {
				t.Fatalf("user universe survived reset: %+v", card)
			}
		}
		for _, tpl := range templates.Universes {
			if !tpl.Imported || !cardNames[tpl.Name] {
				t.Fatalf("shipped universe template %q missing after reset: %+v", tpl.Name, templates.Universes)
			}
		}
		sheets, err := sp.Characters.List(ctx)
		if err != nil || len(sheets) != len(templates.Characters) {
			t.Fatalf("characters after reset = %d sheets, err %v; want %d shipped templates", len(sheets), err, len(templates.Characters))
		}
		sheetNames := map[string]bool{}
		for _, sheet := range sheets {
			sheetNames[sheet.Name] = true
			if sheet.DisplayName == "Reset Hero" {
				t.Fatalf("user character survived reset: %+v", sheet)
			}
		}
		for _, tpl := range templates.Characters {
			if !tpl.Imported || !sheetNames[tpl.Name] {
				t.Fatalf("shipped character template %q missing after reset: %+v", tpl.Name, templates.Characters)
			}
		}
		if books, err := sp.Lorebooks.ListBooks(ctx); err != nil || len(books) != 0 {
			t.Fatalf("lorebooks after reset = %v, err %v", books, err)
		}
		entries, err := sp.Promptbook.List(ctx)
		if err != nil {
			t.Fatalf("promptbook after reset: %v", err)
		}
		resetIDs := map[string]bool{}
		for _, entry := range entries {
			resetIDs[entry.ID] = true
			if entry.Name == "Reset Prompt" {
				t.Fatalf("user promptbook survived reset: %+v", entries)
			}
		}
		if len(entries) != 3 || !resetIDs["choices"] || !resetIDs["user_agency"] || !resetIDs["image_trigger"] {
			t.Fatalf("promptbook after reset = %v, want shipped seeds only", entries)
		}
		if replies, err := sp.QuickReplies.List(ctx); err != nil || len(replies) != 0 {
			t.Fatalf("quick replies after reset = %v, err %v", replies, err)
		}
	}
	assertUIStateCleared := func() {
		t.Helper()
		if _, err := sp.UIState.Get(ctx, "ui1", "layout", "panel", ""); !apperr.Is(err, apperr.CodeNotFound) {
			t.Fatalf("ui-state after reset err = %v, want not_found", err)
		}
	}

	// Default reset opts: providers, libraries, and ui-state clear.
	seedSpaceFixtures(t, sp)
	if err := sp.Seeds.ResetProfile(ctx, seed.ResetOptions{DropConnections: true, DropSecrets: true}); err != nil {
		t.Fatalf("ResetProfile(drop all): %v", err)
	}
	if secrets, err := sp.Secrets.List(ctx); err != nil || len(secrets) != 0 {
		t.Fatalf("secrets after full reset = %v, err %v", secrets, err)
	}
	if apis, err := sp.Providers.ListAPIs(ctx); err != nil || len(apis) != 0 {
		t.Fatalf("apis after full reset = %v, err %v", apis, err)
	}
	if conns, err := sp.Providers.ListConnections(ctx, ""); err != nil || len(conns) != 0 {
		t.Fatalf("connections after full reset = %v, err %v", conns, err)
	}
	assertLibrariesCleared()
	assertUIStateCleared()
	assertSeedResetApplied()

	// Zero-value reset options (the default): providers survive; libraries and
	// ui-state still clear.
	seedSpaceFixtures(t, sp)
	if err := sp.Seeds.ResetProfile(ctx, seed.ResetOptions{}); err != nil {
		t.Fatalf("ResetProfile(default): %v", err)
	}
	if secrets, err := sp.Secrets.List(ctx); err != nil || len(secrets) != 1 {
		t.Fatalf("secrets after keep reset = %v, err %v", secrets, err)
	}
	if apis, err := sp.Providers.ListAPIs(ctx); err != nil || len(apis) != 1 {
		t.Fatalf("apis after keep reset = %v, err %v", apis, err)
	}
	if conns, err := sp.Providers.ListConnections(ctx, ""); err != nil || len(conns) != 1 {
		t.Fatalf("connections after keep reset = %v, err %v", conns, err)
	}
	assertLibrariesCleared()
	assertUIStateCleared()
	assertSeedResetApplied()

	// Explicitly drop secrets while keeping connections/APIs.
	if err := sp.Seeds.ResetProfile(ctx, seed.ResetOptions{DropSecrets: true}); err != nil {
		t.Fatalf("ResetProfile(drop secrets): %v", err)
	}
	if apis, err := sp.Providers.ListAPIs(ctx); err != nil || len(apis) != 1 {
		t.Fatalf("apis after keep-connections reset = %v, err %v", apis, err)
	}
	if conns, err := sp.Providers.ListConnections(ctx, ""); err != nil || len(conns) != 1 {
		t.Fatalf("connections after keep-connections reset = %v, err %v", conns, err)
	}
	if secrets, err := sp.Secrets.List(ctx); err != nil || len(secrets) != 0 {
		t.Fatalf("secrets after drop-secrets reset = %v, err %v", secrets, err)
	}

	// Explicitly drop connections while keeping the secret.
	if _, err := sp.Secrets.Set(ctx, "secret1", "plaintext", ""); err != nil {
		t.Fatalf("Secrets.Set (recreate): %v", err)
	}
	if err := sp.Seeds.ResetProfile(ctx, seed.ResetOptions{DropConnections: true}); err != nil {
		t.Fatalf("ResetProfile(drop connections): %v", err)
	}
	if apis, err := sp.Providers.ListAPIs(ctx); err != nil || len(apis) != 0 {
		t.Fatalf("apis after drop-connections reset = %v, err %v", apis, err)
	}
	if conns, err := sp.Providers.ListConnections(ctx, ""); err != nil || len(conns) != 0 {
		t.Fatalf("connections after drop-connections reset = %v, err %v", conns, err)
	}
	if secrets, err := sp.Secrets.List(ctx); err != nil || len(secrets) != 1 {
		t.Fatalf("secrets after drop-connections reset = %v, err %v", secrets, err)
	}
}

func TestShippedTemplatesLoadAndImport(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	clk := newTestClock()
	m := space.NewManager(dataDir, loadShippedDefaults(t), clk.Now, space.Options{IdleTTL: time.Hour})
	t.Cleanup(func() { _ = m.Close(ctx) })

	sp, release, err := m.BeginUse(ctx, "acct-templates")
	if err != nil {
		t.Fatalf("BeginUse: %v", err)
	}
	defer release()

	list, err := sp.Catalog.ListTemplates(ctx)
	if err != nil {
		t.Fatalf("ListTemplates: %v", err)
	}
	hasUniverse := false
	for _, item := range list.Universes {
		if item.Name == "7L7_Direct Chat" {
			hasUniverse = item.Imported
		}
	}
	hasCharacter := false
	for _, item := range list.Characters {
		if item.Name == "7L7_Sherlock Holmes" {
			hasCharacter = item.Imported
		}
	}
	if !hasUniverse || !hasCharacter {
		t.Fatalf("shipped templates missing/marked imported: universes=%d characters=%d", len(list.Universes), len(list.Characters))
	}

	// Explicit admin import still works after deleting seeded shipped cards.
	seededCard, err := sp.Universes.GetByName(ctx, "7L7_Direct Chat")
	if err != nil {
		t.Fatalf("seeded universe: %v", err)
	}
	if err := sp.Universes.Delete(ctx, seededCard.ID, seededCard.Revision); err != nil {
		t.Fatalf("delete seeded universe: %v", err)
	}
	seededSheet, err := sp.Characters.GetByName(ctx, "7L7_Sherlock Holmes")
	if err != nil {
		t.Fatalf("seeded character: %v", err)
	}
	if err := sp.Characters.Delete(ctx, seededSheet.ID, seededSheet.Revision); err != nil {
		t.Fatalf("delete seeded character: %v", err)
	}
	res, err := sp.Catalog.ImportTemplates(ctx, catalog.TemplateImportRequest{
		Universes:  []string{"7L7_Direct Chat"},
		Characters: []string{"7L7_Sherlock Holmes"},
	})
	if err != nil {
		t.Fatalf("ImportTemplates: %v", err)
	}
	if res.Tally.Imported() != 2 {
		t.Fatalf("ImportTemplates tally = %+v, want 2 imported", res.Tally)
	}
	card, err := sp.Universes.GetByName(ctx, "7L7_Direct Chat")
	if err != nil {
		t.Fatalf("imported universe: %v", err)
	}
	if len(card.Data.Scenarios) == 0 || len(card.Data.Scenarios[0].Greetings) == 0 || len(card.Data.Regex) == 0 {
		t.Fatalf("converted universe lost scenarios/greetings/regex: %+v", card.Data)
	}
	if _, err := sp.Characters.GetByName(ctx, "7L7_Sherlock Holmes"); err != nil {
		t.Fatalf("imported character: %v", err)
	}
}

func TestSpaceSeedsShippedTemplatesOnceAndRestoresOnReset(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	clk := newTestClock()
	defs := loadShippedDefaults(t)
	m := space.NewManager(dataDir, defs, clk.Now, space.Options{IdleTTL: time.Hour})

	sp, release, err := m.BeginUse(ctx, "acct-shipped")
	if err != nil {
		t.Fatalf("BeginUse: %v", err)
	}
	list, err := sp.Catalog.ListTemplates(ctx)
	if err != nil {
		t.Fatalf("ListTemplates: %v", err)
	}
	cards, err := sp.Universes.List(ctx)
	if err != nil || len(cards) != len(list.Universes) {
		t.Fatalf("new space universes = %d, err %v; want %d shipped", len(cards), err, len(list.Universes))
	}
	sheets, err := sp.Characters.List(ctx)
	if err != nil || len(sheets) != len(list.Characters) {
		t.Fatalf("new space characters = %d, err %v; want %d shipped", len(sheets), err, len(list.Characters))
	}
	for _, tpl := range list.Universes {
		if !tpl.Imported {
			t.Fatalf("new space shipped universe %q not imported", tpl.Name)
		}
	}
	for _, tpl := range list.Characters {
		if !tpl.Imported {
			t.Fatalf("new space shipped character %q not imported", tpl.Name)
		}
	}

	deleteCard, err := sp.Universes.GetByName(ctx, "7L7_Direct Chat")
	if err != nil {
		t.Fatalf("get seeded universe: %v", err)
	}
	if err := sp.Universes.Delete(ctx, deleteCard.ID, deleteCard.Revision); err != nil {
		t.Fatalf("delete seeded universe: %v", err)
	}
	deleteSheet, err := sp.Characters.GetByName(ctx, "7L7_Sherlock Holmes")
	if err != nil {
		t.Fatalf("get seeded character: %v", err)
	}
	if err := sp.Characters.Delete(ctx, deleteSheet.ID, deleteSheet.Revision); err != nil {
		t.Fatalf("delete seeded character: %v", err)
	}
	release()
	if err := m.Close(ctx); err != nil {
		t.Fatalf("Close: %v", err)
	}

	// Reopen the same profile: deleted shipped templates stay deleted.
	m = space.NewManager(dataDir, defs, clk.Now, space.Options{IdleTTL: time.Hour})
	t.Cleanup(func() { _ = m.Close(ctx) })
	sp, release, err = m.BeginUse(ctx, "acct-shipped")
	if err != nil {
		t.Fatalf("BeginUse reopen: %v", err)
	}
	if _, err := sp.Universes.GetByName(ctx, "7L7_Direct Chat"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("deleted shipped universe after reopen = %v, want not_found", err)
	}
	if _, err := sp.Characters.GetByName(ctx, "7L7_Sherlock Holmes"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("deleted shipped character after reopen = %v, want not_found", err)
	}
	reopenedCards, err := sp.Universes.List(ctx)
	if err != nil || len(reopenedCards) != len(list.Universes)-1 {
		t.Fatalf("reopened universes = %d, err %v; want %d", len(reopenedCards), err, len(list.Universes)-1)
	}
	reopenedSheets, err := sp.Characters.List(ctx)
	if err != nil || len(reopenedSheets) != len(list.Characters)-1 {
		t.Fatalf("reopened characters = %d, err %v; want %d", len(reopenedSheets), err, len(list.Characters)-1)
	}

	// Profile reset restores the full shipped template set.
	if err := sp.Seeds.ResetProfile(ctx, seed.ResetOptions{}); err != nil {
		t.Fatalf("ResetProfile: %v", err)
	}
	resetCards, err := sp.Universes.List(ctx)
	if err != nil || len(resetCards) != len(list.Universes) {
		t.Fatalf("reset universes = %d, err %v; want %d", len(resetCards), err, len(list.Universes))
	}
	resetSheets, err := sp.Characters.List(ctx)
	if err != nil || len(resetSheets) != len(list.Characters) {
		t.Fatalf("reset characters = %d, err %v; want %d", len(resetSheets), err, len(list.Characters))
	}
	for _, name := range []string{"7L7_Direct Chat"} {
		if _, err := sp.Universes.GetByName(ctx, name); err != nil {
			t.Fatalf("reset missing shipped universe %q: %v", name, err)
		}
	}
	if _, err := sp.Characters.GetByName(ctx, "7L7_Sherlock Holmes"); err != nil {
		t.Fatalf("reset missing shipped character: %v", err)
	}
	release()
}

func TestSpaceWiresW3EntityHooks(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	clk := newTestClock()
	m := space.NewManager(dataDir, loadShippedDefaults(t), clk.Now, space.Options{IdleTTL: time.Hour})
	t.Cleanup(func() { _ = m.Close(ctx) })

	sp, release, err := m.BeginUse(ctx, "acct-hooks")
	if err != nil {
		t.Fatalf("BeginUse: %v", err)
	}
	defer release()

	card, err := sp.Universes.Create(ctx, universe.CardInput{
		Name: "Hook World",
		Data: universe.CardData{
			Instructions: []universe.InstructionSet{{
				Name: "core", Instructions: "text", Scope: []string{"universe", " user ", "universe"},
			}},
			Lorebook: []universe.LoreEntry{{
				Key:  "ruin",
				Spec: json.RawMessage(`{"description":"old ruin","surfaces":["universe","user","user"],"match":{"keyword":{"list":["ruin"]}}}`),
			}},
			Regex: json.RawMessage(`{"request":[]}`),
		},
	})
	if err != nil {
		t.Fatalf("Universes.Create valid: %v", err)
	}
	if got := card.Data.Instructions[0].Scope; len(got) != 2 || got[0] != "user" || got[1] != "universe" {
		t.Fatalf("normalized card scope = %v", got)
	}
	if got := string(card.Data.Lorebook[0].Spec); !json.Valid([]byte(got)) || !strings.Contains(got, `"user","universe"`) {
		t.Fatalf("normalized lore spec = %s", got)
	}

	badCards := []universe.CardInput{
		{Name: "Bad Scope", Data: universe.CardData{
			Instructions: []universe.InstructionSet{{Name: "i", Instructions: "x", Scope: []string{"storyteller"}}},
		}},
		{Name: "Bad Regex", Data: universe.CardData{
			Regex: json.RawMessage(`{"request":[{"name":"r","find":"a","replace":"b","targets":["bad"]}]}`),
		}},
		{Name: "Bad Lore", Data: universe.CardData{
			Lorebook: []universe.LoreEntry{{Key: "k", Spec: json.RawMessage(`{"description":"x","bogus":1}`)}},
		}},
	}
	for i, in := range badCards {
		if _, err := sp.Universes.Create(ctx, in); !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("bad card[%d] err = %v, want validation", i, err)
		}
	}

	if _, err := sp.Characters.Create(ctx, character.SheetInput{
		Name: "Valid Sheet",
		Data: character.SheetData{Description: character.Entry{Spec: lore.Spec{Description: "desc", Scope: lore.ScopeSpec{Chat: func() *bool { v := true; return &v }()}}}},
	}); err != nil {
		t.Fatalf("Characters.Create valid: %v", err)
	}
	if _, err := sp.Characters.Create(ctx, character.SheetInput{
		Name: "Bad Sheet",
		Data: character.SheetData{Description: character.Entry{Spec: lore.Spec{Description: "desc", Surfaces: []string{"bogus"}}}},
	}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("character bad surfaces err = %v, want validation", err)
	}
	var badSheet character.SheetInput
	if err := library.DecodeStrictJSON([]byte(`{"name":"Strict Sheet","data":{"description":{"description":"desc","scope":{"bogus":true}}}}`), &badSheet); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("character unknown scope err = %v, want validation", err)
	}

	book, err := sp.Lorebooks.CreateBook(ctx, lorebook.BookInput{Name: "Hook Book"})
	if err != nil {
		t.Fatalf("Lorebooks.CreateBook: %v", err)
	}
	if _, err := sp.Lorebooks.CreateEntry(ctx, book.ID, lorebook.EntryInput{
		Key: "bad", Spec: json.RawMessage(`{"description":""}`),
	}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("lorebook bad spec err = %v, want validation", err)
	}

	if _, err := sp.Promptbook.Create(ctx, promptbook.Input{Name: "Valid", Placement: "post", Text: "x", Scope: []string{"party"}}); err != nil {
		t.Fatalf("Promptbook.Create valid: %v", err)
	}
	if _, err := sp.Promptbook.Create(ctx, promptbook.Input{Name: "Bad", Placement: "middle", Text: "x"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("promptbook bad placement err = %v, want validation", err)
	}
	if _, err := sp.QuickReplies.Create(ctx, quickreply.Input{Name: "Valid", Text: "hi", Shortcut: "/custom"}); err != nil {
		t.Fatalf("QuickReplies.Create valid: %v", err)
	}
	if _, err := sp.QuickReplies.Create(ctx, quickreply.Input{Name: "Reserved", Text: "hi", Shortcut: "/db"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("quickreply reserved shortcut err = %v, want validation", err)
	}
}

func TestSnapshotProfileOpenClosedAndMissing(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	clk := newTestClock()
	m := space.NewManager(dataDir, loadShippedDefaults(t), clk.Now, space.Options{IdleTTL: time.Hour})
	t.Cleanup(func() { _ = m.Close(ctx) })

	const accountID = "acct-snap"
	sp, release, err := m.BeginUse(ctx, accountID)
	if err != nil {
		t.Fatalf("BeginUse: %v", err)
	}
	card, err := sp.Universes.Create(ctx, universe.CardInput{Name: "Snapshot World", Data: universe.CardData{}})
	if err != nil {
		t.Fatalf("Universes.Create: %v", err)
	}

	verifySnapshot := func(path, wantUniverseID string) {
		t.Helper()
		if err := storage.CheckCompatible(ctx, path, storage.Profile); err != nil {
			t.Fatalf("CheckCompatible(%s): %v", path, err)
		}
		db, err := storage.Open(ctx, path, storage.Profile)
		if err != nil {
			t.Fatalf("storage.Open snapshot %s: %v", path, err)
		}
		defer db.Close()
		err = db.Read(ctx, func(tx storage.Tx) error {
			var id string
			return tx.QueryRow(ctx, `SELECT id FROM universe WHERE id = ?`, wantUniverseID).Scan(&id)
		})
		if err != nil {
			t.Fatalf("read snapshot universe row: %v", err)
		}
	}

	openSnap := filepath.Join(t.TempDir(), "open-snap", "profile.db")
	if err := m.SnapshotProfile(ctx, accountID, openSnap); err != nil {
		t.Fatalf("SnapshotProfile(open): %v", err)
	}
	verifySnapshot(openSnap, card.ID)
	release()

	if err := m.Close(ctx); err != nil {
		t.Fatalf("Manager.Close: %v", err)
	}
	closedSnap := filepath.Join(t.TempDir(), "closed-snap", "profile.db")
	if err := m.SnapshotProfile(ctx, accountID, closedSnap); err != nil {
		t.Fatalf("SnapshotProfile(closed): %v", err)
	}
	verifySnapshot(closedSnap, card.ID)

	missingSnap := filepath.Join(t.TempDir(), "missing-snap", "profile.db")
	if err := m.SnapshotProfile(ctx, "never-opened", missingSnap); err != nil {
		t.Fatalf("SnapshotProfile(missing) = %v, want nil", err)
	}
	if _, err := os.Stat(missingSnap); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("missing snapshot file stat = %v, want not exist", err)
	}
	if err := m.SnapshotProfile(ctx, "../bad", filepath.Join(t.TempDir(), "bad.db")); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("SnapshotProfile(invalid account) = %v, want validation", err)
	}
}
