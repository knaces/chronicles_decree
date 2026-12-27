package catalog_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/catalog"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/universe"
)

// An imported file can be told from an edited one and goes back to what it was.
func TestSourceOfAnImportedFile(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newFixture(t, "", nil)
	file := catalog.FileSource(`C:\cards\mira.json`)
	bring := func(note string, mode library.Mode, src catalog.Source) catalog.Result {
		t.Helper()
		b, err := bundle.EncodeJSON(bundle.KindUniverse, []json.RawMessage{json.RawMessage(`{"name":"Mira","created_by":"Alice","data":{"note":"` + note + `"}}`)})
		if err != nil {
			t.Fatal(err)
		}
		res, err := f.service.ImportBundle(ctx, b, mode, src)
		if err != nil {
			t.Fatal(err)
		}
		return res.Results[0]
	}
	edit := func(id, name, note string) {
		t.Helper()
		card, err := f.universes.Get(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := f.universes.Update(ctx, id, card.Revision, universe.CardInput{Name: name, CreatedBy: "Alice", Version: card.Version, Data: universe.CardData{Note: note}}); err != nil {
			t.Fatal(err)
		}
	}
	source := func(id string) catalog.EntitySource {
		t.Helper()
		src, err := f.service.Source(ctx, bundle.KindUniverse, id)
		if err != nil {
			t.Fatal(err)
		}
		return src
	}

	id := bring("one", library.ModeSkip, file).ID
	if got := source(id); got.Origin != catalog.OriginFile || got.Name != "mira.json" || got.Edited || !got.Resettable {
		t.Fatalf("after import = %+v", got)
	}
	if got := bring("other", library.ModeSkip, catalog.FileSource("else.json")); got.Action != library.ActionSkipped {
		t.Errorf("another file with the same card name = %s, want skipped", got.Action)
	}
	if got := bring("two", library.ModeSkip, file); got.Action != library.ActionUpdated {
		t.Errorf("the same file, card untouched = %s, want updated", got.Action)
	}
	edit(id, "Renamed", "mine")
	edit(id, "Mira", "mine")
	if got := source(id); !got.Edited {
		t.Errorf("after an edit = %+v", got)
	}
	if got := bring("three", library.ModeSkip, file); got.Action != library.ActionSkipped {
		t.Errorf("the same file, card edited = %s, want skipped", got.Action)
	}

	edit(id, "Renamed", "mine")
	card, err := f.universes.Get(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.service.ResetToSource(ctx, bundle.KindUniverse, id, card.Revision-1); !apperr.Is(err, apperr.CodeConflict) {
		t.Errorf("reset with an old revision = %v, want a conflict", err)
	}
	got, err := f.service.ResetToSource(ctx, bundle.KindUniverse, id, card.Revision)
	if err != nil || got.Edited || got.Name != "mira.json" {
		t.Fatalf("reset = %+v, %v", got, err)
	}
	if card, err = f.universes.Get(ctx, id); err != nil || card.DisplayName != "Mira" || card.Data.Note != "two" {
		t.Errorf("after the reset = %q %q, %v", card.DisplayName, card.Data.Note, err)
	}

	// The source stays out of exports and goes with the card.
	out, _, err := f.service.ExportJSON(ctx, bundle.KindUniverse, id)
	if err != nil || strings.Contains(string(out.Items[0]), "mira.json") {
		t.Errorf("export = %s, %v", out.Items[0], err)
	}
	copied := bring("four", library.ModeCopy, file).ID
	if got := source(copied); copied == id || got.Origin != catalog.OriginFile || got.Edited {
		t.Errorf("an imported copy = %+v", got)
	}
	duplicate, err := f.service.Duplicate(ctx, bundle.KindUniverse, id)
	if err != nil {
		t.Fatal(err)
	}
	if got := source(duplicate); got.Origin != "" || got.Resettable {
		t.Errorf("a duplicate = %+v, want made here", got)
	}
	if _, err := f.service.ResetToSource(ctx, bundle.KindUniverse, duplicate, 1); !apperr.Is(err, apperr.CodeConflict) {
		t.Errorf("reset without a source = %v, want a conflict", err)
	}
}

func TestSourceOfALorebookSeesItsEntries(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := newFixture(t, "", nil)
	b, err := bundle.EncodeJSON(bundle.KindLorebook, []json.RawMessage{json.RawMessage(`{"name":"Atlas","entries":[{"key":"north","spec":{"description":"cold"}}]}`)})
	if err != nil {
		t.Fatal(err)
	}
	res, err := f.service.ImportBundle(ctx, b, library.ModeSkip, catalog.FileSource("atlas.json"))
	if err != nil {
		t.Fatal(err)
	}
	id := res.Results[0].ID
	if _, err := f.lorebooks.CreateEntry(ctx, id, lorebook.EntryInput{Key: "south", Spec: json.RawMessage(`{"description":"warm"}`)}); err != nil {
		t.Fatal(err)
	}
	src, err := f.service.Source(ctx, bundle.KindLorebook, id)
	if err != nil || !src.Edited {
		t.Fatalf("source = %+v, %v, want edited", src, err)
	}
	book, err := f.lorebooks.GetBook(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	if src, err = f.service.ResetToSource(ctx, bundle.KindLorebook, id, book.Revision); err != nil || src.Edited {
		t.Fatalf("reset = %+v, %v", src, err)
	}
	if entries, err := f.lorebooks.ListEntries(ctx, id); err != nil || len(entries) != 1 || entries[0].Key != "north" {
		t.Errorf("entries = %+v, %v", entries, err)
	}
}
