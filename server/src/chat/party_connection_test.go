package chat_test

import (
	"testing"

	"chronicles-decree/server/src/chat"
)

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
