package catalog_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"hash/crc32"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/catalog"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/sillytavern"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/universe"
)

func stJSON(t *testing.T, v any) []byte {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func stCard(description string, version string, extra map[string]any) map[string]any {
	card := map[string]any{
		"name": "Mira", "description": description, "creator": "Alice",
		"character_version": version, "tags": []any{"scout"},
	}
	for k, v := range extra {
		card[k] = v
	}
	return card
}

func attachNotifiers(f *fixture) (universeCount *int, lorebookCount *int) {
	var uc, lc int
	f.universes.SetNotifier(func(kind, id string) {
		if kind == "universe" && id != "" {
			uc++
		}
	})
	f.lorebooks.SetNotifier(func(kind, id string) {
		if kind == "lorebook" && id != "" {
			lc++
		}
	})
	return &uc, &lc
}

func TestSillyTavernPreviewReadOnlyAndApplyModes(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newFixture(t, "", nil)
	uc, lc := attachNotifiers(f)

	raw := stJSON(t, stCard("Scout.", "1.0", map[string]any{
		"character_book": map[string]any{
			"entries": []any{
				map[string]any{"comment": "Lore", "keys": []any{"sword"}, "content": "Sword lore", "insertion_order": 1},
			},
		},
	}))
	preview, err := f.service.PreviewSillyTavern(ctx, raw, sillytavern.Options{}, library.ModeSkip, catalog.Source{})
	if err != nil {
		t.Fatalf("PreviewSillyTavern: %v", err)
	}
	if preview.Source.Format != "json" || preview.Source.Spec != "v1" || preview.Source.Kind != "character_card" {
		t.Fatalf("preview source = %+v", preview.Source)
	}
	if preview.DisplayName != "Mira" || preview.CanonicalName != "7L7_Mira" {
		t.Fatalf("preview names = %q/%q", preview.DisplayName, preview.CanonicalName)
	}
	if preview.Universe == nil || preview.Universe.Name != "7L7_Mira" || preview.Lorebook != nil {
		t.Fatalf("preview inputs = universe %+v lorebook %+v", preview.Universe, preview.Lorebook)
	}
	if preview.Existing == nil || len(preview.Existing) != 0 || preview.Warnings == nil || preview.Unresolved == nil {
		t.Fatalf("preview slices = existing %#v warnings %#v unresolved %#v", preview.Existing, preview.Warnings, preview.Unresolved)
	}
	if cards, _ := f.universes.List(ctx); len(cards) != 0 {
		t.Fatalf("preview wrote cards: %d", len(cards))
	}
	if books, _ := f.lorebooks.ListBooks(ctx); len(books) != 0 {
		t.Fatalf("preview wrote books: %d", len(books))
	}
	if *uc != 0 || *lc != 0 {
		t.Fatalf("preview notified: %d/%d", *uc, *lc)
	}

	// First apply adds one card (embedded lore).
	res, err := f.service.ImportSillyTavern(ctx, raw, sillytavern.Options{}, library.ModeSkip, catalog.Source{})
	if err != nil {
		t.Fatalf("ImportSillyTavern: %v", err)
	}
	if len(res.Results) != 1 || res.Results[0].Index != 0 || res.Results[0].Action != library.ActionAdded ||
		res.Results[0].Name != "7L7_Mira" || res.Results[0].ID == "" || res.Tally.Added != 1 || res.Tally.Imported() != 1 {
		t.Fatalf("first import = %+v", res)
	}
	if res.Warnings == nil || res.Unresolved == nil || len(res.Unresolved) != 0 {
		t.Fatalf("result slices = warnings %#v unresolved %#v", res.Warnings, res.Unresolved)
	}
	if *uc != 1 || *lc != 0 {
		t.Fatalf("first import notified %d/%d", *uc, *lc)
	}
	card, err := f.universes.GetByName(ctx, "7L7_Mira")
	if err != nil {
		t.Fatalf("stored card: %v", err)
	}
	if card.CreatedBy != "Alice" || card.Version != "1.0" || len(card.Tags) != 1 || card.Tags[0] != "scout" {
		t.Fatalf("stored metadata = %+v", card)
	}
	if len(card.Data.Lorebook) != 1 || card.Data.Lorebook[0].Key != "Lore" || card.Data.Lorebook[0].Position != 0 {
		t.Fatalf("stored lore = %+v", card.Data.Lorebook)
	}

	// Identical content previews and applies as duplicate under every mode.
	for _, mode := range []library.Mode{library.ModeSkip, library.ModeCopy, library.ModeOverwrite} {
		preview, err = f.service.PreviewSillyTavern(ctx, raw, sillytavern.Options{}, mode, catalog.Source{})
		if err != nil || len(preview.Existing) != 1 || preview.Existing[0].Kind != "universe" ||
			preview.Existing[0].ID != card.ID || preview.Existing[0].Name != card.Name ||
			preview.Existing[0].Revision != card.Revision || preview.Existing[0].Action != library.ActionDuplicate {
			t.Fatalf("duplicate preview %s = %+v, %v", mode, preview.Existing, err)
		}
		res, err = f.service.ImportSillyTavern(ctx, raw, sillytavern.Options{}, mode, catalog.Source{})
		if err != nil || len(res.Results) != 1 || res.Results[0].Action != library.ActionDuplicate ||
			res.Results[0].ID != card.ID || res.Tally.Duplicate != 1 {
			t.Fatalf("duplicate import %s = %+v, %v", mode, res, err)
		}
	}
	if cards, _ := f.universes.List(ctx); len(cards) != 1 {
		t.Fatalf("duplicates created cards: %d", len(cards))
	}
	if *uc != 1 {
		t.Fatalf("duplicate notified: %d", *uc)
	}

	// Changed content same name/version/creator is skipped/renamed/overwritten.
	changedRaw := stJSON(t, stCard("Changed scout.", "1.0", map[string]any{
		"character_book": map[string]any{
			"entries": []any{map[string]any{"comment": "Lore", "keys": []any{"sword"}, "content": "New sword lore"}},
		},
	}))
	preview, err = f.service.PreviewSillyTavern(ctx, changedRaw, sillytavern.Options{}, library.ModeCopy, catalog.Source{})
	if err != nil || len(preview.Existing) != 1 || preview.Existing[0].Action != library.ActionRenamed {
		t.Fatalf("copy preview = %+v, %v", preview.Existing, err)
	}
	if cards, _ := f.universes.List(ctx); len(cards) != 1 || *uc != 1 {
		t.Fatalf("copy preview mutated: cards=%d notified=%d", len(cards), *uc)
	}
	res, err = f.service.ImportSillyTavern(ctx, changedRaw, sillytavern.Options{}, library.ModeCopy, catalog.Source{})
	if err != nil || len(res.Results) != 1 || res.Results[0].Action != library.ActionRenamed ||
		res.Results[0].Name != "7L70_Mira" || res.Tally.Renamed != 1 {
		t.Fatalf("copy import = %+v, %v", res, err)
	}
	if *uc != 2 {
		t.Fatalf("copy notified = %d", *uc)
	}

	// Skip cannot create/update.
	res, err = f.service.ImportSillyTavern(ctx, changedRaw, sillytavern.Options{}, library.ModeSkip, catalog.Source{})
	if err != nil || res.Results[0].Action != library.ActionSkipped || res.Results[0].ID != card.ID || res.Tally.Skipped != 1 {
		t.Fatalf("skip import = %+v, %v", res, err)
	}
	if *uc != 2 {
		t.Fatalf("skip notified = %d", *uc)
	}

	// Overwrite keeps the id and updates content.
	res, err = f.service.ImportSillyTavern(ctx, changedRaw, sillytavern.Options{}, library.ModeOverwrite, catalog.Source{})
	if err != nil || res.Results[0].Action != library.ActionOverwritten || res.Results[0].ID != card.ID || res.Tally.Overwritten != 1 {
		t.Fatalf("overwrite import = %+v, %v", res, err)
	}
	overwritten, err := f.universes.Get(ctx, card.ID)
	if err != nil || overwritten.Name != "7L7_Mira" || overwritten.Data.Lorebook[0].Spec == nil {
		t.Fatalf("overwritten card = %+v, %v", overwritten, err)
	}
	if *uc != 3 {
		t.Fatalf("overwrite notified = %d", *uc)
	}

	// A newer version by the same creator still follows the mode.
	upgradeRaw := stJSON(t, stCard("Version two scout.", "2.0", nil))
	preview, err = f.service.PreviewSillyTavern(ctx, upgradeRaw, sillytavern.Options{}, library.ModeOverwrite, catalog.Source{})
	if err != nil || len(preview.Existing) != 1 || preview.Existing[0].Action != library.ActionOverwritten {
		t.Fatalf("upgrade preview = %+v, %v", preview.Existing, err)
	}
	res, err = f.service.ImportSillyTavern(ctx, upgradeRaw, sillytavern.Options{}, library.ModeOverwrite, catalog.Source{})
	if err != nil || res.Results[0].Action != library.ActionOverwritten || res.Results[0].ID != card.ID || res.Tally.Overwritten != 1 {
		t.Fatalf("upgrade import = %+v, %v", res, err)
	}
	upgraded, err := f.universes.Get(ctx, card.ID)
	if err != nil || upgraded.Version != "2.0" || len(upgraded.Data.Lorebook) != 0 || upgraded.Data.Instructions[0].Instructions != "Version two scout." {
		t.Fatalf("upgraded card = %+v, %v", upgraded, err)
	}
	if *uc != 4 {
		t.Fatalf("upgrade notified = %d", *uc)
	}

	// Invalid mode is validation.
	if _, err := f.service.PreviewSillyTavern(ctx, raw, sillytavern.Options{}, library.Mode("bogus"), catalog.Source{}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("invalid preview mode err = %v", err)
	}
	if _, err := f.service.ImportSillyTavern(ctx, raw, sillytavern.Options{}, library.Mode("bogus"), catalog.Source{}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("invalid import mode err = %v", err)
	}
	// Invalid input errors are validation and write nothing.
	if _, err := f.service.ImportSillyTavern(ctx, []byte("not json"), sillytavern.Options{}, library.ModeSkip, catalog.Source{}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("invalid input err = %v", err)
	}
}

func TestSillyTavernLorebookTargetsAndResultsOrder(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	cardWithBook := func(name, bookName string) []byte {
		book := map[string]any{
			"description": "Places of the coast",
			"entries": []any{
				map[string]any{"comment": "Lore", "keys": []any{"key"}, "content": "content"},
			},
		}
		if bookName != "" {
			book["name"] = bookName
		}
		return stJSON(t, map[string]any{
			"name": name, "description": "desc", "creator": "Alice", "character_version": "1.0",
			"character_book": book,
		})
	}

	// Embedded (default) yields one item and univerbook entries.
	fEmbed := newFixture(t, "", nil)
	uc, lc := attachNotifiers(fEmbed)
	res, err := fEmbed.service.ImportSillyTavern(ctx, cardWithBook("Embed", ""), sillytavern.Options{}, library.ModeSkip, catalog.Source{})
	if err != nil || len(res.Results) != 1 || res.Results[0].Index != 0 || res.Results[0].Name != "7L7_Embed" {
		t.Fatalf("embedded import = %+v, %v", res, err)
	}
	if cards, _ := fEmbed.universes.List(ctx); len(cards) != 1 || len(cards[0].Data.Lorebook) != 1 {
		t.Fatalf("embedded cards = %+v", cards)
	}
	if books, _ := fEmbed.lorebooks.ListBooks(ctx); len(books) != 0 {
		t.Fatalf("embedded created books = %+v", books)
	}
	if *uc != 1 || *lc != 0 {
		t.Fatalf("embedded notified %d/%d", *uc, *lc)
	}

	// User target creates two ordered items: universe index 0, lorebook index 1.
	fUser := newFixture(t, "", nil)
	uc, lc = attachNotifiers(fUser)
	rawUser := cardWithBook("User", "")
	preview, err := fUser.service.PreviewSillyTavern(ctx, rawUser, sillytavern.Options{Lorebook: sillytavern.LorebookUser}, library.ModeSkip, catalog.Source{})
	if err != nil || preview.Universe == nil || preview.Lorebook == nil ||
		preview.CanonicalName != "7L7_User" || preview.Lorebook.Name != "7L7_User Lorebook" {
		t.Fatalf("user preview = %+v, %v", preview, err)
	}
	if books, _ := fUser.lorebooks.ListBooks(ctx); len(books) != 0 {
		t.Fatalf("user preview wrote books: %+v", books)
	}
	res, err = fUser.service.ImportSillyTavern(ctx, rawUser, sillytavern.Options{Lorebook: sillytavern.LorebookUser}, library.ModeSkip, catalog.Source{})
	if err != nil || len(res.Results) != 2 ||
		res.Results[0].Index != 0 || res.Results[0].Action != library.ActionAdded || res.Results[0].Name != "7L7_User" ||
		res.Results[1].Index != 1 || res.Results[1].Action != library.ActionAdded || res.Results[1].Name != "7L7_User Lorebook" ||
		res.Tally.Added != 2 {
		t.Fatalf("user import = %+v, %v", res, err)
	}
	if *uc != 1 || *lc != 1 {
		t.Fatalf("user notified %d/%d", *uc, *lc)
	}
	storedCard, err := fUser.universes.GetByName(ctx, "7L7_User")
	if err != nil || len(storedCard.Data.Lorebook) != 0 {
		t.Fatalf("user card = %+v, %v", storedCard, err)
	}
	storedBook, err := fUser.lorebooks.GetBookByName(ctx, "7L7_User Lorebook")
	if err != nil {
		t.Fatalf("user book: %v", err)
	}
	if storedBook.Note != "Places of the coast" {
		t.Fatalf("user book note = %q", storedBook.Note)
	}
	entries, err := fUser.lorebooks.ListEntries(ctx, storedBook.ID)
	if err != nil || len(entries) != 1 || entries[0].Key != "Lore" || entries[0].Position != 0 {
		t.Fatalf("user entries = %+v, %v", entries, err)
	}
	// Re-preview reports both existing collisions with actions.
	preview, err = fUser.service.PreviewSillyTavern(ctx, rawUser, sillytavern.Options{Lorebook: sillytavern.LorebookUser}, library.ModeSkip, catalog.Source{})
	if err != nil || len(preview.Existing) != 2 ||
		preview.Existing[0].Kind != "universe" || preview.Existing[1].Kind != "lorebook" ||
		preview.Existing[0].Action != library.ActionDuplicate || preview.Existing[1].Action != library.ActionDuplicate {
		t.Fatalf("user existing preview = %+v, %v", preview.Existing, err)
	}

	// None drops the book with a warning.
	fNone := newFixture(t, "", nil)
	uc, lc = attachNotifiers(fNone)
	rawNone := cardWithBook("None", "Dropped Book")
	res, err = fNone.service.ImportSillyTavern(ctx, rawNone, sillytavern.Options{Lorebook: sillytavern.LorebookNone}, library.ModeSkip, catalog.Source{})
	if err != nil || len(res.Results) != 1 || !hasSTWarning(res.Warnings, "none") {
		t.Fatalf("none import = %+v, %v", res, err)
	}
	if cards, _ := fNone.universes.List(ctx); len(cards) != 1 || len(cards[0].Data.Lorebook) != 0 {
		t.Fatalf("none cards = %+v", cards)
	}
	if books, _ := fNone.lorebooks.ListBooks(ctx); len(books) != 0 || *uc != 1 || *lc != 0 {
		t.Fatalf("none books/notify = %+v %d/%d", books, *uc, *lc)
	}

	// Custom book name is used verbatim.
	fCustom := newFixture(t, "", nil)
	res, err = fCustom.service.ImportSillyTavern(ctx, cardWithBook("Custom", "My Book"), sillytavern.Options{Lorebook: sillytavern.LorebookUser}, library.ModeSkip, catalog.Source{})
	if err != nil || len(res.Results) != 2 || res.Results[1].Name != "7L7_My Book" {
		t.Fatalf("custom book import = %+v, %v", res, err)
	}
}

func hasSTWarning(warnings []string, sub string) bool {
	for _, warning := range warnings {
		if strings.Contains(warning, sub) {
			return true
		}
	}
	return false
}

func TestSillyTavernWorldInfoStandalone(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newFixture(t, "", nil)
	uc, lc := attachNotifiers(f)
	raw := stJSON(t, map[string]any{
		"name": "WInfo",
		"entries": map[string]any{
			"0": map[string]any{"comment": "One", "key": []any{"k1"}, "content": "first body", "order": 10},
			"1": map[string]any{"comment": "Two", "key": []any{"k2"}, "content": "second body", "order": -1},
		},
	})
	preview, err := f.service.PreviewSillyTavern(ctx, raw, sillytavern.Options{}, library.ModeSkip, catalog.Source{})
	if err != nil {
		t.Fatalf("world preview: %v", err)
	}
	if preview.Source.Spec != "world_info" || preview.Source.Kind != "world_info" ||
		preview.Universe != nil || preview.Lorebook == nil ||
		preview.DisplayName != "WInfo" || preview.CanonicalName != "7L7_WInfo" {
		t.Fatalf("world preview = %+v", preview)
	}
	if cards, _ := f.universes.List(ctx); len(cards) != 0 || *uc != 0 || *lc != 0 {
		t.Fatalf("world preview mutated: cards=%d notified=%d/%d", len(cards), *uc, *lc)
	}
	res, err := f.service.ImportSillyTavern(ctx, raw, sillytavern.Options{}, library.ModeSkip, catalog.Source{})
	if err != nil || len(res.Results) != 1 || res.Results[0].Index != 0 ||
		res.Results[0].Action != library.ActionAdded || res.Results[0].Name != "7L7_WInfo" || res.Tally.Added != 1 {
		t.Fatalf("world import = %+v, %v", res, err)
	}
	if *uc != 0 || *lc != 1 {
		t.Fatalf("world notified %d/%d", *uc, *lc)
	}
	book, err := f.lorebooks.GetBookByName(ctx, "7L7_WInfo")
	if err != nil {
		t.Fatalf("stored world book: %v", err)
	}
	entries, err := f.lorebooks.ListEntries(ctx, book.ID)
	if err != nil || len(entries) != 2 || entries[0].Key != "Two" || entries[1].Key != "One" {
		t.Fatalf("world entries = %+v, %v", entries, err)
	}
	if entries[0].Position != 0 || entries[1].Position != 1 {
		t.Fatalf("world positions = %d/%d", entries[0].Position, entries[1].Position)
	}

	// Name hint fallback for nameless world-info; embedded target still user.
	hintRaw := stJSON(t, map[string]any{
		"entries": []any{map[string]any{"keys": []any{"k"}, "content": "body"}},
	})
	preview, err = f.service.PreviewSillyTavern(ctx, hintRaw, sillytavern.Options{
		Lorebook: sillytavern.LorebookEmbedded, NameHint: " Hinted ",
	}, library.ModeSkip, catalog.Source{})
	if err != nil || preview.Lorebook == nil || preview.CanonicalName != "7L7_Hinted" {
		t.Fatalf("hint preview = %+v, %v", preview, err)
	}

	// Empty world-info yields no item and a warning.
	emptyRaw := stJSON(t, map[string]any{"entries": map[string]any{}})
	preview, err = f.service.PreviewSillyTavern(ctx, emptyRaw, sillytavern.Options{NameHint: "Empty"}, library.ModeSkip, catalog.Source{})
	if err != nil || preview.Lorebook != nil || preview.Universe != nil || !hasSTWarning(preview.Warnings, "no importable entries") {
		t.Fatalf("empty world preview = %+v, %v", preview, err)
	}
	res, err = f.service.ImportSillyTavern(ctx, emptyRaw, sillytavern.Options{}, library.ModeSkip, catalog.Source{})
	if err != nil || len(res.Results) != 0 || res.Tally.Imported() != 0 || !hasSTWarning(res.Warnings, "no importable entries") {
		t.Fatalf("empty world import = %+v, %v", res, err)
	}
	if books, _ := f.lorebooks.ListBooks(ctx); len(books) != 1 {
		t.Fatalf("empty world wrote books: %+v", books)
	}
}

func TestSillyTavernAtomicValidationNoWrites(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newFixture(t, "", nil)
	f.lorebooks = lorebook.New(f.db, fixedClock, lorebook.Hooks{
		NormalizeLoreSpec: func(string, json.RawMessage) (json.RawMessage, error) {
			return nil, apperr.Validation("rejected", "spec")
		},
	})
	f.service = serviceOn(t, f, "", nil)
	uc, lc := attachNotifiers(f)
	// A lore spec the book owner rejects fails the book after the card
	// prepares; neither entity may be written and no notification fires.
	raw := stJSON(t, map[string]any{
		"name": "Atomic", "description": "desc", "creator": "Alice", "character_version": "1.0",
		"character_book": map[string]any{
			"name": "Rejected",
			"entries": []any{
				map[string]any{"comment": "Lore", "keys": []any{"k"}, "content": "body"},
			},
		},
	})
	if _, err := f.service.PreviewSillyTavern(ctx, raw, sillytavern.Options{Lorebook: sillytavern.LorebookUser}, library.ModeSkip, catalog.Source{}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("preview invalid book err = %v", err)
	}
	if _, err := f.service.ImportSillyTavern(ctx, raw, sillytavern.Options{Lorebook: sillytavern.LorebookUser}, library.ModeSkip, catalog.Source{}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("import invalid book err = %v", err)
	}
	if cards, _ := f.universes.List(ctx); len(cards) != 0 {
		t.Fatalf("invalid import wrote cards: %d", len(cards))
	}
	if books, _ := f.lorebooks.ListBooks(ctx); len(books) != 0 {
		t.Fatalf("invalid import wrote books: %d", len(books))
	}
	if *uc != 0 || *lc != 0 {
		t.Fatalf("invalid import notified: %d/%d", *uc, *lc)
	}
	// Invalid card input errors before any write too.
	if _, err := f.service.ImportSillyTavern(ctx, []byte(`{"spec":"chara_card_v2","data":{"description":"x"}}`), sillytavern.Options{}, library.ModeSkip, catalog.Source{}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("missing name err = %v", err)
	}
	if cards, _ := f.universes.List(ctx); len(cards) != 0 {
		t.Fatalf("missing name wrote cards: %d", len(cards))
	}
}

func TestSillyTavernReimportOnLaterDayMatchesDisplayName(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newFixture(t, "", nil)
	raw := stJSON(t, stCard("Scout.", "1.0", nil))
	first, err := f.service.ImportSillyTavern(ctx, raw, sillytavern.Options{}, library.ModeSkip, catalog.Source{})
	if err != nil {
		t.Fatal(err)
	}
	later := func() time.Time { return testNow.AddDate(0, 0, 3) }
	f.universes = universe.New(f.db, later, universe.Hooks{})
	f.service = serviceOn(t, f, "", nil)
	for _, tc := range []struct {
		raw    []byte
		mode   library.Mode
		action library.Action
	}{
		{raw, library.ModeSkip, library.ActionDuplicate},
		{stJSON(t, stCard("Changed.", "1.0", nil)), library.ModeSkip, library.ActionSkipped},
		{stJSON(t, stCard("Changed.", "1.0", nil)), library.ModeOverwrite, library.ActionOverwritten},
	} {
		res, err := f.service.ImportSillyTavern(ctx, tc.raw, sillytavern.Options{}, tc.mode, catalog.Source{})
		if err != nil || res.Results[0].Action != tc.action || res.Results[0].ID != first.Results[0].ID {
			t.Fatalf("%s = %+v, %v", tc.action, res, err)
		}
	}
}

func TestSillyTavernNamesAreNeverStripped(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newFixture(t, "", nil)
	for _, name := range []string{"SCP_173", "7L7_Typed"} {
		res, err := f.service.ImportSillyTavern(ctx, stJSON(t, map[string]any{"name": name, "description": "d"}), sillytavern.Options{}, library.ModeSkip, catalog.Source{})
		if err != nil {
			t.Fatal(err)
		}
		card, err := f.universes.Get(ctx, res.Results[0].ID)
		if err != nil || card.DisplayName != name || card.Name != "7L7_"+name {
			t.Fatalf("card = %q/%q, %v", card.Name, card.DisplayName, err)
		}
	}
}

type recordingAssets struct{ files [][]bundle.File }

func (*recordingAssets) FirstPicture([]bundle.File) ([]byte, string, error) { return nil, "", nil }

func (r *recordingAssets) ExportAssets(context.Context, string, string, bool) ([]bundle.File, error) {
	return nil, nil
}

func (r *recordingAssets) HasAssetsTx(context.Context, storage.Tx, string, string, []bundle.File) (bool, error) {
	return len(r.files) > 0, nil
}

func (r *recordingAssets) ImportAssetsTx(_ context.Context, _ storage.Tx, _, _ string, files []bundle.File) error {
	r.files = append(r.files, files)
	return nil
}

func TestSillyTavernPNGPortraitAttachedOnCreateOnly(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	assets := &recordingAssets{}
	f := newFixture(t, "", assets)
	png := func(description string) []byte {
		out := []byte{0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a}
		chunk := func(typ string, data []byte) {
			out = binary.BigEndian.AppendUint32(out, uint32(len(data)))
			body := append([]byte(typ), data...)
			out = binary.BigEndian.AppendUint32(append(out, body...), crc32.ChecksumIEEE(body))
		}
		card := base64.StdEncoding.EncodeToString(stJSON(t, stCard(description, "1.0", nil)))
		chunk("tEXt", append([]byte("chara\x00"), card...))
		chunk("IEND", nil)
		return out
	}
	raw := png("Scout.")
	if _, err := f.service.ImportSillyTavern(ctx, raw, sillytavern.Options{}, library.ModeSkip, catalog.Source{}); err != nil {
		t.Fatal(err)
	}
	if len(assets.files) != 1 || !bytes.Equal(assets.files[0][0].Data, raw) || assets.files[0][0].Path != "media/portrait.png" {
		t.Fatalf("assets = %d", len(assets.files))
	}
	res, err := f.service.ImportSillyTavern(ctx, png("Changed."), sillytavern.Options{}, library.ModeOverwrite, catalog.Source{})
	if err != nil || len(assets.files) != 1 || !hasSTWarning(res.Warnings, "gallery is kept") {
		t.Fatalf("overwrite = %+v, %d, %v", res, len(assets.files), err)
	}
	// The same card without pictures takes the portrait, and both answers say so.
	assets.files = nil
	raw = png("Changed.")
	preview, err := f.service.PreviewSillyTavern(ctx, raw, sillytavern.Options{}, library.ModeSkip, catalog.Source{})
	if err != nil || len(preview.Existing) != 1 || preview.Existing[0].Action != library.ActionUpdated || hasSTWarning(preview.Warnings, "gallery is kept") {
		t.Fatalf("preview = %+v, %v", preview, err)
	}
	res, err = f.service.ImportSillyTavern(ctx, raw, sillytavern.Options{}, library.ModeSkip, catalog.Source{})
	if err != nil || len(assets.files) != 1 || res.Results[0].Action != library.ActionUpdated || hasSTWarning(res.Warnings, "gallery is kept") {
		t.Fatalf("filled = %+v, %d, %v", res, len(assets.files), err)
	}
}

func TestSillyTavernCodeLikeNameSurvivesArchiveRoundTrip(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newFixture(t, "", nil)
	raw := stJSON(t, map[string]any{"name": "2077_City", "description": "d"})
	res, err := f.service.ImportSillyTavern(ctx, raw, sillytavern.Options{}, library.ModeSkip, catalog.Source{})
	if err != nil {
		t.Fatal(err)
	}
	archive, _, err := f.service.ExportArchive(ctx, "universe", res.Results[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	again, err := f.service.ImportArchive(ctx, archive, library.ModeSkip, catalog.Source{})
	if err != nil || again.Results[0].Action != library.ActionDuplicate {
		t.Fatalf("reimport = %+v, %v", again, err)
	}
}

func TestSillyTavernPlainNameNeverPicksTheWrongNamesake(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newFixture(t, "", nil)
	day := 0
	importCard := func(description, creator string, mode library.Mode) sillyResult {
		t.Helper()
		day++
		now := testNow.AddDate(0, 0, day)
		f.universes = universe.New(f.db, func() time.Time { return now }, universe.Hooks{})
		f.service = serviceOn(t, f, "", nil)
		raw := stJSON(t, stCard(description, "1.0", map[string]any{"creator": creator}))
		res, err := f.service.ImportSillyTavern(ctx, raw, sillytavern.Options{}, mode, catalog.Source{})
		if err != nil {
			t.Fatal(err)
		}
		return sillyResult{res.Results[0].Action, res.Results[0].ID}
	}
	alice := importCard("Alice's.", "Alice", library.ModeSkip)
	bob := importCard("Bob's.", "Bob", library.ModeOverwrite)
	if bob.action != library.ActionAdded || bob.id == alice.id {
		t.Fatalf("other creator's namesake = %+v", bob)
	}
	if got := importCard("Bob's edit.", "Bob", library.ModeOverwrite); got != (sillyResult{library.ActionOverwritten, bob.id}) {
		t.Fatalf("same creator = %+v, want overwrite of %s", got, bob.id)
	}
	if got := importCard("Alice's.", "Alice", library.ModeOverwrite); got != (sillyResult{library.ActionDuplicate, alice.id}) {
		t.Fatalf("identical = %+v, want duplicate of %s", got, alice.id)
	}
}

type sillyResult struct {
	action library.Action
	id     string
}

func (r *recordingAssets) ExportAssetsForCopy(context.Context, string, string) ([]bundle.File, error) {
	return nil, nil
}
