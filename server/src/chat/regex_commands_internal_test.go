package chat

import (
	"strings"
	"testing"

	"chronicles-decree/server/src/regex"
	"chronicles-decree/server/src/storage"
)

// TestImageFocusTable pins the one focus table: every base term and alias,
// however cased, resolves to the same canonical term in both the command
// parser and the prompt focus slot.
func TestImageFocusTable(t *testing.T) {
	t.Parallel()
	want := map[string]string{
		"free": "free", "freefocus": "free", " FREE ": "free",
		"blank": "blank", "none": "blank",
		"env": "env", "environment": "env",
		"user": "user", "npc": "npc",
		"active": "active", "participant": "active", "target": "active",
	}
	for raw, term := range want {
		if got := canonicalFocus(raw); got != term {
			t.Errorf("canonicalFocus(%q) = %q, want %q", raw, got, term)
		}
		req, ok := parseImageCommand("/img " + strings.TrimSpace(raw))
		if !ok || req.Focus != term || req.FocusText != "" {
			t.Errorf("parseImageCommand(/img %s) = %+v ok=%v, want focus %q", raw, req, ok, term)
		}
	}
	if canonicalFocus("") != "free" {
		t.Fatal("empty focus must stay free")
	}
	if canonicalFocus("a quiet harbor") != "" {
		t.Fatal("custom text must not resolve to a focus term")
	}
}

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
