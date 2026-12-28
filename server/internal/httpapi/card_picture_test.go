package httpapi_test

import (
	"net/http"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/images"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/space"
	"chronicles-decree/server/internal/universe"
)

// A picture made for a character bundled with a universe lands in that
// character's own gallery, and the first picture is its avatar.
func TestPictureOfABundledCharacter(t *testing.T) {
	f := newAutoImageFixture(t, nil)
	card, err := f.sp.Universes.Create(f.ctx, universe.CardInput{Name: "Harbor", Data: universe.CardData{
		Characters: []universe.Character{{Key: "mira", SheetInput: character.SheetInput{
			Name: "Mira", Data: character.SheetData{Appearance: "Gray braid, green coat."},
		}}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	owner := card.ID + ".mira"
	f.h.jsonReq(t, f.client, http.MethodPost, "/universes/"+card.ID+".nobody/actions",
		map[string]any{"type": "image.generate", "payload": map[string]any{}}, map[string]string{"Idempotency-Key": "nobody"}).expect(t, http.StatusNotFound)
	f.h.jsonReq(t, f.client, http.MethodPost, "/universes/"+owner+"/actions",
		map[string]any{"type": "image.generate", "payload": map[string]any{"tags": []string{"expression:joy"}}}, map[string]string{"Idempotency-Key": "mira"}).expect(t, http.StatusAccepted)

	var assets []media.Asset
	e2eWaitFor(t, 5*time.Second, "the picture", func() bool {
		assets, err = f.sp.Media.List(f.ctx, "universe", owner)
		return err != nil || len(assets) == 1
	})
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(assets[0].Tags, []string{"generated", "expression:joy"}) ||
		!strings.HasPrefix(assets[0].Note, "Portrait of Mira\nGray braid, green coat.") {
		t.Fatalf("asset = %+v", assets[0])
	}

	second, err := f.sp.Media.Add(f.ctx, "universe", owner, entityMediaTestPNG(t), nil, "")
	if err != nil {
		t.Fatal(err)
	}
	avatar := func() []media.Avatar {
		resp := f.h.jsonReq(t, f.client, http.MethodGet, "/media/avatars", nil)
		resp.expect(t, http.StatusOK)
		var out httpapi.EntityAvatarsResponse
		resp.decode(t, &out)
		// The shipped cards have theirs.
		return slices.DeleteFunc(out.Avatars, func(a media.Avatar) bool { return a.EntityID != owner })
	}
	if got, want := avatar(), []media.Avatar{{EntityKind: "universe", EntityID: owner, AssetID: assets[0].ID}}; !reflect.DeepEqual(got, want) {
		t.Fatalf("avatars = %+v, want %+v", got, want)
	}
	if _, err := f.sp.Media.Reorder(f.ctx, "universe", owner, []string{second.ID, assets[0].ID}); err != nil {
		t.Fatal(err)
	}
	if got := avatar()[0].AssetID; got != second.ID {
		t.Fatalf("avatar after reorder = %s, want %s", got, second.ID)
	}
}

// A scenario's cover names a picture of its card by id or tags; one that names
// nothing is left out.
func TestCoversOfScenarios(t *testing.T) {
	f := newAutoImageFixture(t, nil)
	card, err := f.sp.Universes.Create(f.ctx, universe.CardInput{Name: "Harbor", Data: universe.CardData{
		Scenarios: []universe.Scenario{
			{Name: "storm", Cover: " harbor, night "},
			{Name: "calm", Cover: "harbor-1"},
			{Name: "lost", Cover: "no such picture"},
			{Name: "plain"},
		},
	}})
	if err != nil {
		t.Fatal(err)
	}
	add := func(tags ...string) string {
		asset, err := f.sp.Media.Add(f.ctx, "universe", card.ID, entityMediaTestPNG(t), tags, "")
		if err != nil {
			t.Fatal(err)
		}
		return asset.ID
	}
	day, night := add("harbor", "day"), add("harbor", "night")
	resp := f.h.jsonReq(t, f.client, http.MethodGet, "/media/avatars", nil)
	resp.expect(t, http.StatusOK)
	var out httpapi.EntityAvatarsResponse
	resp.decode(t, &out)
	want := []space.ScenarioCover{
		{UniverseID: card.ID, Scenario: "storm", EntityKind: "universe", EntityID: card.ID, AssetID: night},
		{UniverseID: card.ID, Scenario: "calm", EntityKind: "universe", EntityID: card.ID, AssetID: day},
	}
	if !reflect.DeepEqual(out.Covers, want) {
		t.Fatalf("covers = %+v, want %+v", out.Covers, want)
	}
}

func TestPicturePromptOfAnUnsavedCard(t *testing.T) {
	f := newAutoImageFixture(t, nil)
	ask := func(body any) images.CardPrompt {
		resp := f.h.jsonReq(t, f.client, http.MethodPost, "/media/picture-prompt", body)
		resp.expect(t, http.StatusOK)
		var out images.CardPrompt
		resp.decode(t, &out)
		return out
	}
	got := ask(httpapi.CardPicturePromptRequest{Character: &character.SheetInput{Name: "7L7_Ada", Data: character.SheetData{Appearance: "Dark curls."}}})
	if !strings.HasPrefix(got.Prompt, "Portrait of Ada\nDark curls.") || got.Width <= 0 || got.Height <= 0 {
		t.Fatalf("character prompt = %+v", got)
	}

	got = ask(httpapi.CardPicturePromptRequest{Character: &character.SheetInput{Name: "Ada", Data: character.SheetData{Description: character.Entry{Description: "{{self}} counts twice."}}}})
	if got.Prompt != "Portrait of Ada\nAda counts twice." {
		t.Fatalf("prompt with a name in it = %q", got.Prompt)
	}

	world := universe.CardInput{Name: "Harbor", Data: universe.CardData{
		Note:         "Turn the temperature down for this card.",
		Instructions: []universe.InstructionSet{{Name: "narrator", Instructions: "You narrate."}},
		Scenarios: []universe.Scenario{{
			Name: "Dawn", ImageStyle: "Ink drawing.", Greetings: []string{"Hello."},
			Instruction: "A foggy port where {{user}} waits for Mira. " + strings.Repeat("The bell rings. ", 60),
		}},
		Characters: []universe.Character{{Key: "mira", SheetInput: character.SheetInput{Name: "Mira", Data: character.SheetData{Appearance: "Green coat."}}}},
	}}
	got = ask(httpapi.CardPicturePromptRequest{Universe: &world})
	for _, want := range []string{"Illustration of Harbor\nA foggy port where the main character waits for Mira.", "The bell rings.\nInk drawing.", "\nMira: Green coat."} {
		if !strings.Contains(got.Prompt, want) {
			t.Fatalf("universe prompt lacks %q: %q", want, got.Prompt)
		}
	}
	if len(got.Prompt) > 700 || strings.Contains(got.Prompt, "comma-separated") || strings.Contains(got.Prompt, "You narrate") || strings.Contains(got.Prompt, "temperature") {
		t.Fatalf("universe prompt = %q", got.Prompt)
	}
	world.Data.Scenarios = nil
	if got = ask(httpapi.CardPicturePromptRequest{Universe: &world}); !strings.Contains(got.Prompt, "You narrate.") {
		t.Fatalf("universe prompt without scenarios = %q", got.Prompt)
	}

	f.h.jsonReq(t, f.client, http.MethodPost, "/media/picture-prompt", map[string]any{}).expect(t, http.StatusBadRequest)
}
