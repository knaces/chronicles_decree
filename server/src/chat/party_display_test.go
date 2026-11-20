package chat_test

import (
	"errors"
	"testing"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chat"
)

func TestPartyDisplaySetting(t *testing.T) {
	t.Parallel()
	base := chat.DefaultPartySettings()
	if base.Display != chat.PartyDisplayBoth {
		t.Fatalf("default display = %q, want both", base.Display)
	}

	panel := chat.PartyDisplayPanel
	next := base.Apply(&chat.PartySettingsPatch{Display: &panel})
	if next.Display != chat.PartyDisplayPanel {
		t.Fatalf("patched display = %q", next.Display)
	}
	if err := next.Validate(); err != nil {
		t.Fatalf("validate panel: %v", err)
	}

	empty := ""
	if got := base.Apply(&chat.PartySettingsPatch{Display: &empty}); got.Display != chat.PartyDisplayBoth {
		t.Fatalf("empty patch should inherit, got %q", got.Display)
	}

	bogus := "sidebar"
	bad := base.Apply(&chat.PartySettingsPatch{Display: &bogus})
	if err := bad.Validate(); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("bogus display error = %v, want validation", err)
	}
}
