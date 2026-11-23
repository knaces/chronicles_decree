package chat_test

import (
	"strings"
	"testing"

	"chronicles-decree/server/src/chat"
)

// TestPartyGenerationStickyAndPiggybackAppends pins the new instruction
// layers append over the base instead of replacing it.
func TestPartyGenerationStickyAndPiggybackAppends(t *testing.T) {
	t.Parallel()
	base := chat.DefaultPartySettings()
	base.PartyGeneration.SingleSticky = "BASE STICKY"
	base.PartyGeneration.GroupSticky = "BASE GROUP STICKY"
	base.PartyGeneration.PostInstructPiggyback = "BASE PIGGY"
	next := base.Apply(&chat.PartySettingsPatch{PartyGeneration: &chat.PartyGenerationPatch{
		SingleSticky:          strPtr("CHAT STICKY"),
		GroupSticky:           strPtr("CHAT GROUP STICKY"),
		PostInstructPiggyback: strPtr("CHAT PIGGY"),
	}})
	if !strings.Contains(next.PartyGeneration.SingleSticky, "BASE STICKY") ||
		!strings.Contains(next.PartyGeneration.SingleSticky, "CHAT STICKY") {
		t.Fatalf("single sticky = %q", next.PartyGeneration.SingleSticky)
	}
	if !strings.Contains(next.PartyGeneration.GroupSticky, "CHAT GROUP STICKY") {
		t.Fatalf("group sticky = %q", next.PartyGeneration.GroupSticky)
	}
	if !strings.Contains(next.PartyGeneration.PostInstructPiggyback, "CHAT PIGGY") {
		t.Fatalf("piggyback post = %q", next.PartyGeneration.PostInstructPiggyback)
	}
}

// TestPartyConnectionZeroClearsOverride pins the chat override semantics:
// an explicit 0 means "use the chat connection", while an omitted key keeps
// the inherited profile default.
func TestPartyConnectionZeroClearsOverride(t *testing.T) {
	t.Parallel()
	base := chat.DefaultPartySettings()
	base.PartyResponseConnectionID = 7
	base.PartyGenerationConnectionID = 8

	zero := int64(0)
	cleared := base.Apply(&chat.PartySettingsPatch{
		PartyResponseConnectionID:   &zero,
		PartyGenerationConnectionID: &zero,
	})
	if cleared.PartyResponseConnectionID != 0 || cleared.PartyGenerationConnectionID != 0 {
		t.Fatalf("zero should clear the override: %+v", cleared)
	}

	inherited := base.Apply(&chat.PartySettingsPatch{})
	if inherited.PartyResponseConnectionID != 7 || inherited.PartyGenerationConnectionID != 8 {
		t.Fatalf("omitted key should inherit: %+v", inherited)
	}
}
