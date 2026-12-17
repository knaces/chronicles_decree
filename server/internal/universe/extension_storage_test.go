package universe_test

import (
	"context"
	"encoding/json"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/universe"
)

func TestMalformedStoredExtensionDefinitionsPreservedRaw(t *testing.T) {
	var data universe.CardData
	if err := json.Unmarshal([]byte(`{"extensions":[null,123,[],{"ext_uid":42},{"ext_uid":"ok","name":"Good"}]}`), &data); err != nil {
		t.Fatalf("decode stored card data: %v", err)
	}
	if len(data.Extensions) != 5 {
		t.Fatalf("extensions = %d, want 5", len(data.Extensions))
	}
	if data.Extensions[0].UID != "" || string(data.Extensions[0].Raw) != "null" {
		t.Fatalf("null definition = %+v", data.Extensions[0])
	}
	if string(data.Extensions[1].Raw) != "123" || string(data.Extensions[2].Raw) != "[]" {
		t.Fatalf("non-object definitions = %+v", data.Extensions[:3])
	}
	if data.Extensions[3].UID != "" || string(data.Extensions[3].Raw) != `{"ext_uid":42}` {
		t.Fatalf("non-string uid definition = %+v", data.Extensions[3])
	}
	if data.Extensions[4].UID != "ok" || string(data.Extensions[4].Raw) != `{"ext_uid":"ok","name":"Good"}` {
		t.Fatalf("valid definition = %+v", data.Extensions[4])
	}
	if raws := data.ExtensionRaws(); len(raws) != 5 || string(raws[0]) != "null" || string(raws[1]) != "123" {
		t.Fatalf("raws = %s", raws)
	}

	// Card writes still reject malformed stored definitions during validation.
	m := newManager(t, universe.Hooks{})
	_, err := m.Create(context.Background(), universe.CardInput{
		Name: "Bad", Data: universe.CardData{Extensions: []universe.ExtensionDefinition{{Raw: json.RawMessage("null")}}},
	})
	if !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("create malformed extension = %v, want validation", err)
	}

	// Nil-hook structural fallback rejects missing and duplicate ext_uid.
	for _, tc := range []struct {
		name string
		exts []universe.ExtensionDefinition
	}{
		{"missing uid", []universe.ExtensionDefinition{{UID: " "}}},
		{"duplicate uid", []universe.ExtensionDefinition{{UID: "dup"}, {UID: "dup"}}},
	} {
		if _, err := m.Create(context.Background(), universe.CardInput{
			Name: "Bad " + tc.name, Data: universe.CardData{Extensions: tc.exts},
		}); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("nil-hook %s = %v; want validation", tc.name, err)
		}
	}

	// A wired ValidateExtensions hook owns envelope/ext_uid checks; when it
	// accepts, the structural fallback does not run.
	hookCalled := false
	wired := newManager(t, universe.Hooks{
		ValidateExtensions: func(raws []json.RawMessage) error {
			hookCalled = true
			if len(raws) != 1 || string(raws[0]) != `{"ext_uid":"a"}` {
				return apperr.Validation("hook rejected", "test")
			}
			return nil
		},
	})
	card, err := wired.Create(context.Background(), universe.CardInput{
		Name: "Wired Ext",
		Data: universe.CardData{Extensions: []universe.ExtensionDefinition{
			{UID: "a", Raw: json.RawMessage(`{"ext_uid":"a"}`)},
		}},
	})
	if err != nil || !hookCalled || len(card.Data.Extensions) != 1 || card.Data.Extensions[0].UID != "a" {
		t.Fatalf("wired extension validation = %+v hook=%v err=%v", card, hookCalled, err)
	}
	if _, err := wired.Create(context.Background(), universe.CardInput{
		Name: "Wired Reject",
		Data: universe.CardData{Extensions: []universe.ExtensionDefinition{
			{UID: "dup", Raw: json.RawMessage(`{"ext_uid":"dup"}`)},
			{UID: "dup", Raw: json.RawMessage(`{"ext_uid":"dup"}`)},
		}},
	}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("wired hook rejection = %v; want validation", err)
	}
}
