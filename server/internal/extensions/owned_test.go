package extensions

import (
	"encoding/json"
	"testing"
)

// A character and the universe may use one ext_uid for different namespaces.
func TestSharedExtUIDKeepsBothNamespaces(t *testing.T) {
	ann := Owner{CharacterID: "c1", Name: "Ann"}
	defs := []Definition{
		{ExtUID: "stats", CardUID: "stats", Namespaces: []Namespace{{Name: "world"}}},
		{ExtUID: "stats@c1", CardUID: "stats", Owner: ann, Namespaces: []Namespace{{Name: "hero"}}},
	}
	records := []Record{
		{ExtUID: "stats", Namespace: "world", Entry: "now", ValueJSON: `"rain"`},
		{ExtUID: "stats@c1", Namespace: "hero", Entry: "now", ValueJSON: `"calm"`},
	}
	for character, short := range map[string]string{"": "world", "c1": "hero"} {
		got, err := recordValues(defs, records, character)
		if err != nil {
			t.Fatal(err)
		}
		if text, _ := json.Marshal([]any{got["world"], got["hero"]}); string(text) != `[{"now":"rain"},{"now":"calm"}]` {
			t.Errorf("for %q = %s", character, text)
		}
		if _, ok := got["store"].(map[string]any)["stats"].(map[string]any)[short]; !ok {
			t.Errorf("for %q store.stats is not its own: %v", character, got["store"])
		}
	}
}
