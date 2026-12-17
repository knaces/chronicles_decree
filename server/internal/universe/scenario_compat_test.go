package universe_test

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/universe"
)

func TestStoredScenarioScopeAndPartyExampleIgnored(t *testing.T) {
	ctx := context.Background()
	db := openDB(t)
	m := universe.New(db, func() time.Time { return testNow }, universe.Hooks{})
	card, err := m.Create(ctx, universe.CardInput{
		Name: "Legacy World",
		Data: universe.CardData{
			Scenarios: []universe.Scenario{{
				Name: "night", Instruction: "Night rules", ImageStyle: "neon",
				Greetings: []string{"Hello"},
			}},
		},
	})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	legacyJSON := `{"scenarios":[{"name":"night","instruction":"Night rules","image_style":"neon","scope":["user"],"greetings":["Hello"]}],"party_example":"legacy party example"}`
	if err := storageUpdateData(ctx, db, card.ID, legacyJSON); err != nil {
		t.Fatalf("update stored data: %v", err)
	}
	got, err := m.Get(ctx, card.ID)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if len(got.Data.Scenarios) != 1 || got.Data.Scenarios[0].Name != "night" ||
		got.Data.Scenarios[0].Instruction != "Night rules" ||
		got.Data.Scenarios[0].ImageStyle != "neon" ||
		len(got.Data.Scenarios[0].Greetings) != 1 {
		t.Fatalf("stored scenario = %+v", got.Data.Scenarios)
	}

	// Decoding a stored card ignores removed fields instead of failing.
	var data universe.CardData
	if err := json.Unmarshal([]byte(legacyJSON), &data); err != nil {
		t.Fatalf("decode stored card data: %v", err)
	}
	if len(data.Scenarios) != 1 || data.Scenarios[0].ImageStyle != "neon" {
		t.Fatalf("decoded scenario = %+v", data.Scenarios)
	}

	// Write shapes are strict: removed fields no longer pass input decoding.
	for _, raw := range []string{
		`{"name":"M","data":{"party_example":"x"}}`,
		`{"name":"M","data":{"scenarios":[{"name":"s","scope":["user"]}]}}`,
	} {
		var input universe.CardInput
		if err := library.DecodeStrictJSON([]byte(raw), &input); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("strict decode %s err = %v, want validation", raw, err)
		}
	}
}
