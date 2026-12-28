package space

import (
	"bytes"
	"context"
	"slices"
	"testing"

	"chronicles-decree/server/internal/catalog"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/seed"
	"chronicles-decree/server/internal/universe"
)

// Every shipped card brings its picture when it is imported, also into a
// library that has the card without one, and never replaces somebody's own.
func TestShippedCardsBringTheirPictures(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	list, err := sp.Catalog.ListTemplates(ctx)
	if err != nil || len(list.Universes) == 0 || len(list.Characters) == 0 {
		t.Fatalf("templates = %+v, %v", list, err)
	}
	var req catalog.TemplateImportRequest
	for _, item := range append(slices.Clone(list.Universes), list.Characters...) {
		if !item.Picture {
			t.Errorf("%s ships without a picture", item.Name)
		}
	}
	if data, mime, err := sp.Catalog.TemplatePicture("universe", list.Universes[0].Name); err != nil || mime != "image/webp" || len(data) == 0 {
		t.Errorf("template picture: %d bytes, %q, %v", len(data), mime, err)
	}
	if _, _, err := sp.Catalog.TemplatePicture("character", list.Universes[0].Name); err == nil {
		t.Error("a picture under the wrong kind")
	}
	for _, item := range list.Universes {
		req.Universes = append(req.Universes, item.Name)
	}
	for _, item := range list.Characters {
		req.Characters = append(req.Characters, item.Name)
	}
	take := func(mode library.Mode) {
		t.Helper()
		req.Mode = mode
		if _, err := sp.Catalog.ImportTemplates(ctx, req); err != nil {
			t.Fatal(err)
		}
	}
	take(library.ModeSkip)
	check := func(kind, id, name, want string) string {
		t.Helper()
		assets, err := sp.Media.List(ctx, kind, id)
		if err != nil {
			t.Fatal(err)
		}
		if len(assets) != 1 || assets[0].ShortID != want {
			t.Fatalf("%s has %+v, want one picture %q", name, assets, want)
		}
		return assets[0].ID
	}
	for _, name := range req.Universes {
		card, err := sp.Universes.GetByName(ctx, name)
		if err != nil {
			t.Fatal(err)
		}
		check("universe", card.ID, name, "cover")
	}
	for _, name := range req.Characters {
		sheet, err := sp.Characters.GetByName(ctx, name)
		if err != nil {
			t.Fatal(err)
		}
		check("character", sheet.ID, name, "avatar")
	}

	card, err := sp.Universes.GetByName(ctx, req.Universes[0])
	if err != nil {
		t.Fatal(err)
	}
	shipped := check("universe", card.ID, card.Name, "cover")
	if err := sp.Media.Delete(ctx, "universe", card.ID, shipped, 1); err != nil {
		t.Fatal(err)
	}
	take(library.ModeSkip)
	shipped = check("universe", card.ID, card.Name, "cover")
	png := append([]byte("\x89PNG\r\n\x1a\n"), bytes.Repeat([]byte{0}, 64)...)
	own, err := sp.Media.Add(ctx, "universe", card.ID, png, []string{"mine"}, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := sp.Media.Delete(ctx, "universe", card.ID, shipped, 1); err != nil {
		t.Fatal(err)
	}
	in := universe.CardInput{Name: card.Name, CreatedBy: card.CreatedBy, Version: card.Version, Tags: card.Tags, Data: card.Data}
	in.Data.Note = "changed"
	if _, err := sp.Universes.Update(ctx, card.ID, card.Revision, in); err != nil {
		t.Fatal(err)
	}
	take(library.ModeOverwrite)
	if card, err = sp.Universes.Get(ctx, card.ID); err != nil || card.Data.Note == "changed" {
		t.Fatalf("not overwritten: %q, %v", card.Data.Note, err)
	}
	if got := check("universe", card.ID, card.Name, own.ShortID); got != own.ID {
		t.Errorf("the own picture was replaced")
	}

	if err := sp.Seeds.ResetProfile(ctx, seed.ResetOptions{}); err != nil {
		t.Fatal(err)
	}
	take(library.ModeSkip)
	if card, err = sp.Universes.GetByName(ctx, card.Name); err != nil {
		t.Fatal(err)
	}
	id := check("universe", card.ID, card.Name, "cover")
	file, _, err := sp.Media.OpenAsset(ctx, "universe", card.ID, id)
	if err != nil {
		t.Fatalf("the picture after a reset: %v", err)
	}
	_ = file.Close()
}
