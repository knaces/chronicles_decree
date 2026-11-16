package chat_test

import (
	"context"
	"testing"

	"chronicles-decree/server/src/chat"
)

// TestPartyOverrideMerges pins the sparse-override contract shared with
// image/history settings: a later PATCH keeps earlier party fields and
// `clear` returns a field to the inherited value.
func TestPartyOverrideMerges(t *testing.T) {
	t.Parallel()
	m, _, _, chatID := newReplyStack(t)
	ctx := context.Background()

	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		ChainLimit: intPtr(7),
	}}); err != nil {
		t.Fatalf("first party patch: %v", err)
	}
	// A second sparse patch must not drop chain_limit.
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse: strPtr(chat.PartyResponseIndividual),
	}}); err != nil {
		t.Fatalf("second party patch: %v", err)
	}
	eff, err := m.EffectivePartySettings(ctx, chatID)
	if err != nil {
		t.Fatalf("EffectivePartySettings: %v", err)
	}
	if eff.ChainLimit != 7 || eff.PartyResponse != chat.PartyResponseIndividual {
		t.Fatalf("merged party override = %+v", eff)
	}

	// clear returns a field to the inherited baseline.
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		Clear: []string{"chain_limit"},
	}}); err != nil {
		t.Fatalf("clear party chain_limit: %v", err)
	}
	eff, err = m.EffectivePartySettings(ctx, chatID)
	if err != nil {
		t.Fatalf("EffectivePartySettings: %v", err)
	}
	if eff.ChainLimit != chat.DefaultPartySettings().ChainLimit {
		t.Fatalf("chain_limit = %d, want inherited %d", eff.ChainLimit, chat.DefaultPartySettings().ChainLimit)
	}
	if eff.PartyResponse != chat.PartyResponseIndividual {
		t.Fatalf("clear dropped an unrelated field: %+v", eff)
	}

	// Unknown clear keys are validation errors, matching image/history.
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		Clear: []string{"nope"},
	}}); err == nil {
		t.Fatal("unknown party override key should fail")
	}
}
