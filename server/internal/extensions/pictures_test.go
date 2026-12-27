package extensions

import (
	"encoding/json"
	"testing"

	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/pictures"
)

func TestImageFields(t *testing.T) {
	def, err := ValidateDefinition(json.RawMessage(`{"ext_uid":"demo","namespaces":[{"name":"people","fields":[
		{"name":"look","type":"image"},{"name":"album","type":"images"},{"name":"items","type":"array"}]}],
		"displays":[{"name":"p","data":"people","layout":"<img src=\"{{= value.look }}\"><img src=\"{{= value.album }}\" class=\"big\"><img src=\"mill\">"}]}`))
	if err != nil {
		t.Fatal(err)
	}
	defs := []Definition{def}
	galleries := []pictures.Gallery{
		{Kind: "universe", ID: "u", Assets: []media.Asset{{ID: "p1", Tags: []string{"mill"}}}},
		{Kind: "character", ID: "ada", Name: "Ada", Character: true, Assets: []media.Asset{{ID: "p2", Tags: []string{"joy"}}}},
	}
	records := []Record{{ExtUID: "demo", Namespace: "people", Entry: "Ada", ValueJSON: `{"look":"joy","album":["mill","lost"]}`}}
	found, err := Pictures(defs, records, galleries)
	if err != nil || len(found) != 2 || found[0].MediaID != "p2" || found[1].MediaID != "p1" || found[1].Name != "mill" {
		t.Fatalf("%+v, %v", found, err)
	}
	layouts, err := Layouts(defs, records, galleries)
	if err != nil || layouts[0].Error != "" {
		t.Fatalf("%+v, %v", layouts, err)
	}
	got, _ := json.Marshal(layouts[0].Entries[0].Nodes)
	want := `[{"tag":"img","text":"joy","picture":{"entity_kind":"character","entity_id":"ada","media_id":"p2"}},` +
		`{"tag":"img","class":["big"],"text":"mill","picture":{"entity_kind":"universe","entity_id":"u","media_id":"p1"}},{"text":"lost"},` +
		`{"tag":"img","text":"mill","picture":{"entity_kind":"universe","entity_id":"u","media_id":"p1"}}]`
	if string(got) != want {
		t.Errorf("got  %s\nwant %s", got, want)
	}
	for value, want := range map[string]string{
		`{"look":"joy","items":["rope"],"album":[]}`: `{"items":["rope"]}`,
		`{"look":"joy"}`:  "",
		`{"items":[ 1 ]}`: `{"items":[ 1 ]}`,
		`"text"`:          `"text"`,
	} {
		if got, err := withoutPictures(defs, Record{ExtUID: "demo", Namespace: "people", ValueJSON: value}); err != nil || got != want {
			t.Errorf("a model gets %q for %s, %v", got, value, err)
		}
	}

	held := `{"look":"joy","album":["Mill"],"items":["rope"]}`
	value, err := amendValue(&def.Namespaces[0], commands.StoreActionAdd, &held,
		json.RawMessage(`{"look":"sad","album":["+ mill","+ old_mill","mills"],"items":"+ rope"}`))
	if err != nil || string(value) != `{"album":["Mill","old_mill","mills"],"items":["rope x2"],"look":"sad"}` {
		t.Errorf("add: %s, %v", value, err)
	}
	held = string(value)
	value, err = amendValue(&def.Namespaces[0], commands.StoreActionAdd, &held, json.RawMessage(`{"look":"- sad","album":"- mill"}`))
	if err != nil || string(value) != `{"album":["old_mill","mills"],"items":["rope x2"]}` {
		t.Errorf("remove: %s, %v", value, err)
	}
}
