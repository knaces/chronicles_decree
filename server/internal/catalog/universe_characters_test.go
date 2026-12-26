package catalog_test

import (
	"context"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/universe"
)

func worldWithMira(t *testing.T, f *fixture, gallery *media.Manager) universe.Card {
	t.Helper()
	ctx := context.Background()
	mira := universe.Character{Key: "mira", SheetInput: character.SheetInput{Name: "Mira", Data: character.SheetData{Personality: "calm"}}}
	jax := universe.Character{Key: "jax", SheetInput: character.SheetInput{Name: "Jax"}}
	card, err := f.universes.Create(ctx, universe.CardInput{Name: "World", Data: universe.CardData{
		Characters: []universe.Character{mira, jax},
	}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := gallery.Add(ctx, "universe", universe.CharacterMediaID(card.ID, "mira"), testMediaPNG, nil, "portrait"); err != nil {
		t.Fatal(err)
	}
	return card
}

func wantPictures(t *testing.T, gallery *media.Manager, kind, id string, want int) {
	t.Helper()
	list, err := gallery.List(context.Background(), kind, id)
	if err != nil || len(list) != want {
		t.Fatalf("%s %s pictures = %+v, %v, want %d", kind, id, list, err, want)
	}
}

// Pictures of bundled characters travel with the universe.
func TestUniverseCharactersArchiveAndDuplicate(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	src, gallery, _ := newMediaFixture(t)
	card := worldWithMira(t, src, gallery)

	copyID, err := src.service.Duplicate(ctx, bundle.KindUniverse, card.ID)
	if err != nil {
		t.Fatal(err)
	}
	wantPictures(t, gallery, "universe", universe.CharacterMediaID(copyID, "mira"), 1)
	wantPictures(t, gallery, "universe", copyID, 0)

	raw, _, err := src.service.ExportArchive(ctx, bundle.KindUniverse, card.ID, "9.9.9")
	if err != nil {
		t.Fatal(err)
	}
	dst, dstGallery, _ := newMediaFixture(t)
	res, err := dst.service.ImportArchive(ctx, raw, library.ModeSkip)
	if err != nil || len(res.Results) != 1 {
		t.Fatalf("ImportArchive = %+v, %v", res, err)
	}
	got, err := dst.universes.Get(ctx, res.Results[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	if mira, ok := got.Data.Character("mira"); !ok || mira.Data.Personality != "calm" || len(got.Data.Characters) != 2 {
		t.Fatalf("imported characters = %+v", got.Data.Characters)
	}
	wantPictures(t, dstGallery, "universe", universe.CharacterMediaID(got.ID, "mira"), 1)
	wantPictures(t, dstGallery, "universe", universe.CharacterMediaID(got.ID, "jax"), 0)
}

// Adding a bundled character makes one ordinary library character, however
// often it is added.
func TestAddUniverseCharacters(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f, gallery, _ := newMediaFixture(t)
	card := worldWithMira(t, f, gallery)
	add := func(keys ...string) []string {
		t.Helper()
		res, err := f.service.AddUniverseCharacters(ctx, card.ID, keys)
		if err != nil {
			t.Fatal(err)
		}
		ids := make([]string, len(res.Results))
		for i, item := range res.Results {
			ids[i] = item.ID
		}
		return ids
	}

	first := add("jax", "mira", "jax")
	if len(first) != 2 {
		t.Fatalf("added = %v", first)
	}
	mira, err := f.characters.Get(ctx, first[1])
	if err != nil || mira.DisplayName != "Mira" || mira.Data.Personality != "calm" {
		t.Fatalf("mira = %+v, %v", mira, err)
	}
	wantPictures(t, gallery, "character", mira.ID, 1)
	if again := add("mira"); again[0] != mira.ID {
		t.Fatalf("identical character copied again: %v", again)
	}

	// An edited copy stays as it is; the bundled one is copied once more, and
	// that copy is the one reused from then on.
	if _, err := f.characters.Update(ctx, mira.ID, mira.Revision, character.SheetInput{
		Name: mira.Name, Data: character.SheetData{Personality: "wild"},
	}); err != nil {
		t.Fatal(err)
	}
	fresh := add("mira")
	if fresh[0] == mira.ID {
		t.Fatal("edited character was reused")
	}
	if again := add("mira"); again[0] != fresh[0] {
		t.Fatalf("second copy not reused: %v, want %v", again, fresh)
	}
	if edited, err := f.characters.Get(ctx, mira.ID); err != nil || edited.Data.Personality != "wild" {
		t.Fatalf("edited character = %+v, %v", edited, err)
	}

	if _, err := f.service.AddUniverseCharacters(ctx, card.ID, []string{"ghost"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown key err = %v", err)
	}
}
