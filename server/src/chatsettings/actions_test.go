package chatsettings_test

import (
	"testing"

	"chronicles-decree/server/src/chatsettings"
)

// TestActionToggles pins the chat-level action map: absent/empty/garbage is
// off, and each action is an explicit opt-in.
func TestActionToggles(t *testing.T) {
	t.Parallel()
	if got := chatsettings.ParseActions(""); len(got) != 0 {
		t.Fatalf("empty parse = %#v", got)
	}
	if got := chatsettings.ParseActions("not json"); len(got) != 0 {
		t.Fatalf("garbage parse = %#v", got)
	}
	settings := map[string]string{chatsettings.Actions: `{"db":true,"other":false}`}
	if !chatsettings.ActionEnabled(settings, chatsettings.ActionDB) {
		t.Fatal("db action should be on")
	}
	if chatsettings.ActionEnabled(settings, "other") {
		t.Fatal("other action should be off")
	}
	if chatsettings.ActionEnabled(map[string]string{}, chatsettings.ActionDB) {
		t.Fatal("missing key should default off")
	}
}
