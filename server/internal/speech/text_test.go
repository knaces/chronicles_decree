package speech

import (
	"slices"
	"strings"
	"testing"
)

func TestSplitSpeaksPlainText(t *testing.T) {
	text := "# Dawn\n\n*She* smiles at **you**.<br>\n```\ncode\n```\n![map](a.png) See [the gate](http://x) for a snake_case _word_.\n\n---\n- One"
	got := Split(text, ReadAll, "ana", "")
	want := []Part{{"ana", "Dawn\nShe smiles at you.\nSee the gate for a snake_case word.\nOne"}}
	if !slices.Equal(got, want) {
		t.Fatalf("parts = %q", got)
	}
	if got := Split("*** ... ***", ReadAll, "ana", ""); len(got) != 0 {
		t.Fatalf("nothing to say gave %q", got)
	}
}

func TestSplitVoicesDialogueAndNarration(t *testing.T) {
	text := "She turns. \"Who's there?\" A pause. “Show yourself!”\n\"Left open\nThe wind answers."
	if got, want := Split(text, ReadAll, "ana", "nar"), []Part{
		{"nar", "She turns."}, {"ana", "\"Who's there?\""}, {"nar", "A pause."},
		{"ana", "“Show yourself!”\n\"Left open"}, {"nar", "The wind answers."},
	}; !slices.Equal(got, want) {
		t.Fatalf("with a narrator = %q", got)
	}
	if got, want := Split(text, ReadDialogue, "ana", "nar"), []Part{
		{"ana", "\"Who's there?\" “Show yourself!”\n\"Left open"},
	}; !slices.Equal(got, want) {
		t.Fatalf("dialogue only = %q", got)
	}
}

func TestSplitCutsLongTextAtSentencesAndLosesNothing(t *testing.T) {
	text := strings.TrimSpace(strings.Repeat("The road went on past the mill. ", 40)) + " " + strings.TrimSpace(strings.Repeat("word ", 200)) + strings.Repeat("字", 900)
	parts := Split(text, ReadAll, "", "")
	var joined string
	for i, p := range parts {
		n := len([]rune(p.Text))
		if n > partChars || i == 0 && (n > firstPartChars || !strings.HasSuffix(p.Text, "mill.")) {
			t.Fatalf("part %d has %d characters: %q", i, n, p.Text)
		}
		joined += p.Text
	}
	if strings.ReplaceAll(joined, " ", "") != strings.ReplaceAll(text, " ", "") {
		t.Fatal("the parts do not hold the whole text")
	}
}
