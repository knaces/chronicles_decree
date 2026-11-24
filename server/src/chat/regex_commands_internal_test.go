package chat

import (
	"testing"

	"chronicles-decree/server/src/regex"
	"chronicles-decree/server/src/storage"
)

// TestParseImageCommand pins the server-side mirror of the composer grammar.
func TestParseImageCommand(t *testing.T) {
	t.Parallel()
	cases := []struct {
		raw    string
		mode   string
		prompt string
		focus  string
		text   string
		ok     bool
	}{
		{"/image raw a red fox", "raw", "a red fox", "", "", true},
		{"image raw a red fox", "raw", "a red fox", "", "", true},
		{"/image a red fox", "raw", "a red fox", "", "", true},
		{"/image scene the harbour", "raw", "scene the harbour", "", "", true},
		{"/image", "", "", "", "", false},
		{"/image raw", "", "", "", "", false},
		{"/images foo", "", "", "", "", false},
		{"/img", "", "", "free", "", true},
		{"/img npc", "", "", "npc", "", true},
		{"/img participant", "", "", "active", "", true},
		{"/img a quiet harbor at night", "", "", "", "a quiet harbor at night", true},
		{"/img env a quiet harbor", "", "", "", "env a quiet harbor", true},
	}
	for _, c := range cases {
		req, ok := parseImageCommand(c.raw)
		if ok != c.ok {
			t.Fatalf("%q ok = %v, want %v", c.raw, ok, c.ok)
		}
		if !ok {
			continue
		}
		if req.Mode != c.mode || req.Prompt != c.prompt || req.Focus != c.focus || req.FocusText != c.text {
			t.Fatalf("%q request = %+v", c.raw, req)
		}
	}
}

// TestResponseTargetMapping pins the from-provider target used by every
// reply/regeneration path.
func TestResponseTargetMapping(t *testing.T) {
	t.Parallel()
	cases := map[string]string{
		"reply":             regex.TargetToUserResponse,
		"party":             regex.TargetToPartyGeneration,
		"universe_reaction": regex.TargetToPartyResponse,
	}
	for kind, want := range cases {
		if got := draftResponseTarget(kind); got != want {
			t.Fatalf("draft %q = %q, want %q", kind, got, want)
		}
	}
	if got := targetResponseTarget(storage.ChatTurn{Meta: storage.TurnMeta{OwnerKind: "party"}}); got != regex.TargetToPartyGeneration {
		t.Fatalf("party turn = %q", got)
	}
	reaction := storage.ChatTurn{Meta: storage.TurnMeta{OwnerKind: "universe", TargetKind: "party"}}
	if got := targetResponseTarget(reaction); got != regex.TargetToPartyResponse {
		t.Fatalf("reaction turn = %q", got)
	}
	if got := targetResponseTarget(storage.ChatTurn{Meta: storage.TurnMeta{OwnerKind: "universe"}}); got != regex.TargetToUserResponse {
		t.Fatalf("user turn = %q", got)
	}
}
