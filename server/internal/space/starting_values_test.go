package space

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/catalog"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/library"
)

// A shared file fills the stored values of a new chat, for a card and for a
// character: every type, and pictures that came in the same file. A link is
// text; as a picture it finds none and is not loaded.
func TestCardStartsWithValuesAndPictures(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	bring := func(kind, uid, item string) string {
		t.Helper()
		definition := `{"ext_uid":"` + uid + `","namespaces":[{"name":"start","fields":[
			{"name":"text","type":"string"},{"name":"count","type":"integer","default":3},{"name":"part","type":"number"},{"name":"on","type":"boolean"},
			{"name":"list","type":"array"},{"name":"more","type":"object"},
			{"name":"look","type":"image","default":"calm"},{"name":"places","type":"images"},{"name":"web","type":"image"}]}],
			"displays":[{"name":"all","data":"start","layout":"<img src=\"{{= value.look }}\"><img src=\"{{= value.places }}\"><img src=\"{{= value.web }}\">"}],
			"init":{"start":{"now":{"text":"https://example.com/map","part":0.5,"on":true,"list":["rope","https://example.com/a"],"more":{"a":{"b":1}},
				"places":["harbor-2","harbor, night"],"web":"https://example.com/a.png"}}}}`
		raw, err := bundle.WriteArchive([]bundle.File{
			{Path: "any name.jsonc", Data: []byte(`{"format":"chronicles-decree","version":1,"kind":"` + kind + `","items":[` + strings.Replace(item, "EXT", definition, 1) + `]}`)},
			{Path: "media/calm.png", Data: uniTestPNG},
			{Path: "media/harbor, night.png", Data: uniTestPNG},
			{Path: "media/harbor-2.png", Data: uniTestPNG},
		}, time.Now())
		if err != nil {
			t.Fatal(err)
		}
		res, err := sp.Catalog.ImportArchive(ctx, raw, library.ModeSkip, catalog.Source{})
		if err != nil || res.Tally.Added != 1 {
			t.Fatalf("%s: %+v, %v", kind, res, err)
		}
		return res.Results[0].ID
	}
	card := bring(bundle.KindUniverse, "test.world", `{"name":"World","data":{"extensions":[EXT]}}`)
	mira := bring(bundle.KindCharacter, "test.mira", `{"name":"Mira","data":{"extensions":[EXT]}}`)
	created, err := sp.CreateChat(ctx, chat.CreateInput{Name: "Start", UniverseID: card, PartyCharacterIDs: []string{mira}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	layouts := drawLayouts(t, sp, created.ID)
	if len(layouts) != 2 {
		t.Fatalf("layouts = %+v", layouts)
	}
	for _, layout := range layouts {
		raw, _ := json.Marshal(layout)
		if strings.HasPrefix(layout.ExtUID, "test.mira") && strings.Contains(string(raw), card) {
			t.Errorf("a character shows pictures of the card: %s", raw)
		}
		if layout.Error != "" || strings.Count(string(raw), `"media_id"`) != 3 || !strings.Contains(string(raw), `{"text":"https://example.com/a.png"}`) {
			t.Errorf("drawn: %s", raw)
		}
	}
	want := `{"count":3,"list":["rope","https://example.com/a"],"look":"calm","more":{"a":{"b":1}},"on":true,"part":0.5,"places":["harbor-2","harbor, night"],"text":"https://example.com/map","web":"https://example.com/a.png"}`
	for _, character := range []string{"", mira} {
		values, err := sp.Extensions.StoreValues(ctx, created.ID, character)
		if err != nil {
			t.Fatal(err)
		}
		if got, _ := json.Marshal(values["start"].(map[string]any)["now"]); string(got) != want {
			t.Errorf("values = %s", got)
		}
	}
}
