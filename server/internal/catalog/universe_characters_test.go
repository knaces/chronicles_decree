package catalog_test

import (
	"context"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/catalog"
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

	raw, _, err := src.service.ExportArchive(ctx, bundle.KindUniverse, card.ID)
	if err != nil {
		t.Fatal(err)
	}
	dst, dstGallery, _ := newMediaFixture(t)
	res, err := dst.service.ImportArchive(ctx, raw, library.ModeSkip, catalog.Source{})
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

	// Somebody who has the card without pictures gets them, once.
	plain, _, err := src.service.ExportJSON(ctx, bundle.KindUniverse, card.ID)
	if err != nil {
		t.Fatal(err)
	}
	late, lateGallery, _ := newMediaFixture(t)
	if res, err = late.service.ImportBundle(ctx, plain, library.ModeSkip, catalog.Source{}); err != nil {
		t.Fatal(err)
	}
	id := res.Results[0].ID
	for _, want := range []library.Action{library.ActionUpdated, library.ActionDuplicate} {
		res, err := late.service.ImportArchive(ctx, raw, library.ModeSkip, catalog.Source{})
		if err != nil || res.Results[0].ID != id || res.Results[0].Action != want {
			t.Fatalf("import with pictures = %+v, %v, want %s", res, err, want)
		}
		wantPictures(t, lateGallery, "universe", universe.CharacterMediaID(id, "mira"), 1)
	}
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

// Adding a bundled character with a newer version must not rewrite the library
// character the user edited (and its pictures).
func TestAddNewerBundledKeepsEditedLibraryCharacter(t *testing.T) {
	ctx := context.Background()
	f, gallery, _ := newMediaFixture(t)
	mk := func(version, text string) universe.Card {
		card, err := f.universes.Create(ctx, universe.CardInput{Name: "World " + version, Data: universe.CardData{Characters: []universe.Character{
			{Key: "mira", SheetInput: character.SheetInput{Name: "Mira", CreatedBy: "Ann", Version: version, Data: character.SheetData{Personality: text}}}}}})
		if err != nil {
			t.Fatal(err)
		}
		return card
	}
	one, two := mk("1.0", "calm"), mk("1.1", "stern")
	if _, err := gallery.Add(ctx, "universe", universe.CharacterMediaID(two.ID, "mira"), testMediaPNG, nil, "two"); err != nil {
		t.Fatal(err)
	}
	res, err := f.service.AddUniverseCharacters(ctx, one.ID, []string{"mira"})
	if err != nil {
		t.Fatal(err)
	}
	id := res.Results[0].ID
	mira, _ := f.characters.Get(ctx, id)
	if _, err := f.characters.Update(ctx, id, mira.Revision, character.SheetInput{Name: mira.Name, CreatedBy: "Ann", Version: "1.0",
		Data: character.SheetData{Personality: "MY EDIT"}}); err != nil {
		t.Fatal(err)
	}
	if _, err := gallery.Add(ctx, "character", id, testMediaPNG, nil, "my picture"); err != nil {
		t.Fatal(err)
	}
	res, err = f.service.AddUniverseCharacters(ctx, two.ID, []string{"mira"})
	if err != nil {
		t.Fatal(err)
	}
	got, _ := f.characters.Get(ctx, id)
	pics, _ := gallery.List(ctx, "character", id)
	note := ""
	if len(pics) > 0 {
		note = pics[0].Note
	}
	if got.Data.Personality != "MY EDIT" || note != "my picture" {
		t.Fatalf("action %s: edited character now %q, picture %q", res.Results[0].Action, got.Data.Personality, note)
	}
}

// editingAssets runs edit once, when the first files are asked for.
type editingAssets struct {
	catalog.AssetPort
	edit func()
}

func (a *editingAssets) ExportAssets(ctx context.Context, kind, id string, withMusic bool) ([]bundle.File, error) {
	if edit := a.edit; edit != nil {
		a.edit = nil
		edit()
	}
	return a.AssetPort.ExportAssets(ctx, kind, id, withMusic)
}

// A character added while the card is exported is not in the card, so its
// pictures are not in the archive either, and the archive can be imported.
func TestExportDuringAnEditFitsItsCard(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	src, gallery, _ := newMediaFixture(t)
	card := worldWithMira(t, src, gallery)
	assets := &editingAssets{AssetPort: gallery}
	service, err := catalog.New(catalog.Deps{
		DB: src.db, Universes: src.universes, Characters: src.characters, Lorebooks: src.lorebooks,
		Promptbook: src.promptbook, Clock: fixedClock, Assets: assets,
	})
	if err != nil {
		t.Fatal(err)
	}
	addCharacter := func(key string) func() {
		return func() {
			now, err := src.universes.Get(ctx, card.ID)
			if err != nil {
				t.Fatal(err)
			}
			now.Data.Characters = append(now.Data.Characters, universe.Character{Key: key, SheetInput: character.SheetInput{Name: key}})
			if _, err := src.universes.Update(ctx, card.ID, now.Revision, universe.CardInput{Name: now.Name, Data: now.Data}); err != nil {
				t.Fatal(err)
			}
			if _, err := gallery.Add(ctx, "universe", universe.CharacterMediaID(card.ID, key), testMediaPNG, nil, ""); err != nil {
				t.Fatal(err)
			}
		}
	}

	assets.edit = addCharacter("late")
	raw, _, err := service.ExportArchive(ctx, bundle.KindUniverse, card.ID)
	if err != nil {
		t.Fatal(err)
	}
	dst, dstGallery, _ := newMediaFixture(t)
	res, err := dst.service.ImportArchive(ctx, raw, library.ModeSkip, catalog.Source{})
	if err != nil {
		t.Fatalf("import of the archive: %v", err)
	}
	wantPictures(t, dstGallery, "universe", universe.CharacterMediaID(res.Results[0].ID, "mira"), 1)

	assets.edit = addCharacter("later")
	if _, err := service.Duplicate(ctx, bundle.KindUniverse, card.ID); err != nil {
		t.Fatalf("duplicate: %v", err)
	}
}

// A file that came in before brings back nothing where music was added since.
func TestImportAgainKeepsAddedTracks(t *testing.T) {
	ctx := context.Background()
	f, m, _ := newMediaFixture(t)
	card, err := f.universes.Create(ctx, universe.CardInput{Name: "Mira", Data: universe.CardData{Note: "n"}})
	if err != nil {
		t.Fatal(err)
	}
	add := func(name, data string) {
		t.Helper()
		if _, err := m.AddTracks(ctx, "universe", card.ID, []media.TrackFile{{Name: name, Data: []byte(data)}}, nil); err != nil {
			t.Fatal(err)
		}
	}
	add("mood calm.mp3", "ID3aaaa")
	raw, _, err := f.service.ExportArchiveWith(ctx, bundle.KindUniverse, card.ID, catalog.ArchiveExport{Music: true})
	if err != nil {
		t.Fatal(err)
	}
	add("mood tense.mp3", "ID3bbbb")
	if _, err := f.service.ImportArchive(ctx, raw, library.ModeSkip, catalog.Source{}); err != nil {
		t.Fatal(err)
	}
	if left, err := m.Tracks(ctx, "universe", card.ID); err != nil || len(left) != 2 {
		t.Errorf("tracks = %+v, %v, want both", left, err)
	}
}
