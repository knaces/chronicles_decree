package chat_test

import (
	"errors"
	"testing"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chat"
)

// TestPartyTriggerConfig pins validation/encoding for the concurrent trigger
// set, including the turn-counter basis and probability range.
func TestPartyTriggerConfig(t *testing.T) {
	t.Parallel()
	cfg := chat.ParsePartyConfig(`{"triggers":{"turn":{"every":2,"basis":"universe"},"probability":{"chance":0.25},"keywords":{"keywords":["Mira"]},"toggle":{"keywords":["Doc"],"active":true}}}`)
	encoded, err := chat.EncodePartyConfig(cfg)
	if err != nil {
		t.Fatalf("EncodePartyConfig: %v", err)
	}
	round := chat.ParsePartyConfig(encoded)
	if round.Triggers == nil || round.Triggers.Turn == nil || round.Triggers.Turn.Every != 2 {
		t.Fatalf("round trip = %+v", round)
	}
	if round.Triggers.Turn.Basis != chat.PartyTurnBasisUniverse || round.Triggers.Probability == nil ||
		round.Triggers.Probability.Chance != 0.25 || !round.Triggers.Toggle.Active {
		t.Fatalf("round trip details = %+v", round.Triggers)
	}

	badBasis := chat.ParsePartyConfig(`{"triggers":{"turn":{"basis":"chapter"}}}`)
	if _, err := chat.EncodePartyConfig(badBasis); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("bad basis = %v", err)
	}
	badChance := chat.ParsePartyConfig(`{"triggers":{"probability":{"chance":1.5}}}`)
	if _, err := chat.EncodePartyConfig(badChance); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("bad chance = %v", err)
	}
}
