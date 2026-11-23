package chat

import (
	"testing"

	"chronicles-decree/server/src/storage"
)

func alwaysZero() float64 { return 0 }

// TestPartyTriggerFires pins the concurrent trigger OR: any enabled trigger
// can make a member speak, and turn counters honor their basis.
func TestPartyTriggerFires(t *testing.T) {
	t.Parallel()
	counts := partyTurnCounts{Universe: 3, Round: 5, Any: 9}
	cfg := PartyConfig{Triggers: &PartyTriggers{Turn: &PartyTurnTrigger{Every: 1}}}
	if !partyTriggerFires(cfg, counts, "", alwaysZero) {
		t.Fatal("every=1 must fire")
	}
	cfg.Triggers.Turn.Every = 2
	if partyTriggerFires(cfg, partyTurnCounts{Any: 3}, "", alwaysZero) {
		t.Fatal("every=2 fired on turn 3")
	}
	if !partyTriggerFires(cfg, partyTurnCounts{Any: 4}, "", alwaysZero) {
		t.Fatal("every=2 did not fire on turn 4")
	}
	cfg.Triggers.Turn.Basis = PartyTurnBasisUniverse
	if !partyTriggerFires(cfg, partyTurnCounts{Universe: 4, Any: 9}, "", alwaysZero) {
		t.Fatal("universe basis did not fire")
	}
	if partyTriggerFires(cfg, partyTurnCounts{Universe: 3, Any: 9}, "", alwaysZero) {
		t.Fatal("universe basis fired on a non-multiple")
	}

	cfg.Triggers = &PartyTriggers{Probability: &PartyProbabilityTrigger{Chance: 0.5}}
	if !partyTriggerFires(cfg, counts, "", alwaysZero) {
		t.Fatal("probability 0.5 did not fire at rand 0")
	}
	cfg.Triggers.Probability.Chance = 0
	if partyTriggerFires(cfg, counts, "", alwaysZero) {
		t.Fatal("probability 0 fired")
	}

	cfg.Triggers = &PartyTriggers{Keywords: &PartyKeywordTrigger{Keywords: []string{"Mira"}}}
	if !partyTriggerFires(cfg, counts, "mira steps forward", alwaysZero) {
		t.Fatal("single-turn keyword did not fire")
	}
	if partyTriggerFires(cfg, counts, "jax steps forward", alwaysZero) {
		t.Fatal("unrelated keyword fired")
	}

	cfg.Triggers = &PartyTriggers{Toggle: &PartyToggleTrigger{Keywords: []string{"Mira"}, Active: true}}
	if !partyTriggerFires(cfg, counts, "", alwaysZero) {
		t.Fatal("active toggle did not fire")
	}
	cfg.Triggers.Toggle.Active = false
	if partyTriggerFires(cfg, counts, "", alwaysZero) {
		t.Fatal("inactive toggle fired")
	}
	if !resolvePartyToggle(&cfg, "mira enters") || !cfg.Triggers.Toggle.Active {
		t.Fatal("toggle keyword did not activate")
	}
}

func TestPartyEntersSceneModes(t *testing.T) {
	t.Parallel()
	offstage := func() PartyConfig {
		return PartyConfig{
			State: map[string]any{"present": false},
			Triggers: &PartyTriggers{
				Keywords: &PartyKeywordTrigger{Keywords: []string{"Mira"}},
			},
		}
	}

	// Normal mode has no onstage/offstage concept: presence is ignored.
	cfg := offstage()
	if ok, changed := partyEntersScene(PartyTriggerModeNormal, &cfg, ""); !ok || changed {
		t.Fatalf("normal mode gated presence: ok=%v changed=%v", ok, changed)
	}

	// Sticky mode without a keyword keeps an offstage member out.
	cfg = offstage()
	if ok, changed := partyEntersScene(PartyTriggerModeSticky, &cfg, "jax speaks"); ok || changed {
		t.Fatalf("sticky offstage member entered: ok=%v changed=%v", ok, changed)
	}
	if partyPresent(cfg) {
		t.Fatal("presence changed without a keyword")
	}

	// A keyword match brings the member back onstage.
	cfg = offstage()
	if ok, changed := partyEntersScene(PartyTriggerModeSticky, &cfg, "mira enters"); !ok || !changed {
		t.Fatalf("sticky keyword did not enter: ok=%v changed=%v", ok, changed)
	}
	if !partyPresent(cfg) {
		t.Fatal("keyword did not set present")
	}

	// An already-toggled member is also onstage.
	cfg = PartyConfig{
		State:    map[string]any{"present": false},
		Triggers: &PartyTriggers{Toggle: &PartyToggleTrigger{Keywords: []string{"Mira"}, Active: true}},
	}
	if ok, changed := partyEntersScene(PartyTriggerModeSticky, &cfg, ""); !ok || !changed {
		t.Fatalf("active toggle did not enter: ok=%v changed=%v", ok, changed)
	}
	if !partyPresent(cfg) {
		t.Fatal("active toggle did not set present")
	}
}

func TestPartyTurnCountsFor(t *testing.T) {
	t.Parallel()
	member := int64(2)
	counts := partyTurnCountsFor([]storage.ChatTurn{
		{Role: "user"},
		{Role: "assistant"},
		{Role: "assistant", Origin: "universe"},
		{Role: "assistant", Member: &member, Origin: "party"},
	})
	if counts.Any != 4 || counts.Round != 1 || counts.Universe != 2 {
		t.Fatalf("counts = %+v", counts)
	}
	if counts.basis(PartyTurnBasisRound) != 1 || counts.basis(PartyTurnBasisUniverse) != 2 || counts.basis(PartyTurnBasisAny) != 4 {
		t.Fatalf("basis counts = %+v", counts)
	}
}
