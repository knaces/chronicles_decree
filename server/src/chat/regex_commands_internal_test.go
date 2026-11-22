package chat

import "testing"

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
