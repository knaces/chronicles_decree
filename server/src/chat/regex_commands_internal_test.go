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
		ok     bool
	}{
		{"/image raw a red fox", "raw", "a red fox", "", true},
		{"image raw a red fox", "raw", "a red fox", "", true},
		{"/image a red fox", "raw", "a red fox", "", true},
		{"/image scene the harbour", "", "", "the harbour", true},
		{"/image npc Mira", "", "", "Mira", true},
		{"/image", "", "", "", true},
		{"/image raw", "", "", "", false},
		{"/images foo", "", "", "", false},
	}
	for _, c := range cases {
		req, ok := parseImageCommand(c.raw)
		if ok != c.ok {
			t.Fatalf("%q ok = %v, want %v", c.raw, ok, c.ok)
		}
		if !ok {
			continue
		}
		if req.Mode != c.mode || req.Prompt != c.prompt || req.FocusText != c.focus {
			t.Fatalf("%q request = %+v", c.raw, req)
		}
	}
}

// TestOutboundChannelMapping pins the flow used by every reply/regeneration
// path.
func TestOutboundChannelMapping(t *testing.T) {
	t.Parallel()
	cases := map[string]string{
		"reply":             regex.OutboundUser,
		"party":             regex.OutboundParty,
		"universe_reaction": regex.OutboundUniverseToParty,
	}
	for kind, want := range cases {
		if got := draftOutboundChannel(kind); got != want {
			t.Fatalf("draft %q = %q, want %q", kind, got, want)
		}
	}
	if got := targetOutboundChannel(storage.ChatTurn{Meta: storage.TurnMeta{OwnerKind: "party"}}); got != regex.OutboundParty {
		t.Fatalf("party turn = %q", got)
	}
	reaction := storage.ChatTurn{Meta: storage.TurnMeta{OwnerKind: "universe", TargetKind: "party"}}
	if got := targetOutboundChannel(reaction); got != regex.OutboundUniverseToParty {
		t.Fatalf("reaction turn = %q", got)
	}
	if got := targetOutboundChannel(storage.ChatTurn{Meta: storage.TurnMeta{OwnerKind: "universe"}}); got != regex.OutboundUser {
		t.Fatalf("user turn = %q", got)
	}
}
