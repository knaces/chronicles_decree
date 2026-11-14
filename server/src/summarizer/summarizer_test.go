package summarizer_test

import (
	"strings"
	"testing"

	"chronicles-decree/server/src/summarizer"
)

// TestExtract pins the <preplan> contract: block contents become the
// summary and disappear from the visible text.
func TestExtract(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name    string
		in      string
		summary string
		visible string
	}{
		{
			name:    "single block",
			in:      "<preplan>LOC: lab ACTORS: Knace</preplan>\nHello there.",
			summary: "LOC: lab ACTORS: Knace",
			visible: "Hello there.",
		},
		{
			name:    "no block",
			in:      "Just a reply.",
			summary: "",
			visible: "Just a reply.",
		},
		{
			name:    "multiple blocks join",
			in:      "<preplan>one</preplan> text <preplan>two</preplan>",
			summary: "one\ntwo",
			visible: "text",
		},
		{
			name:    "case insensitive",
			in:      "<PREPLAN>LOC: x</PREPLAN>visible",
			summary: "LOC: x",
			visible: "visible",
		},
	}
	for _, tc := range cases {
		summary, visible := summarizer.Extract(tc.in)
		if summary != tc.summary {
			t.Errorf("%s: summary = %q, want %q", tc.name, summary, tc.summary)
		}
		if visible != tc.visible {
			t.Errorf("%s: visible = %q, want %q", tc.name, visible, tc.visible)
		}
		if strings.Contains(visible, "<preplan>") || strings.Contains(visible, "</preplan>") {
			t.Errorf("%s: tags left in visible text: %q", tc.name, visible)
		}
	}
}
