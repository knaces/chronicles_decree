package compressor

import (
	"context"
	"math"
	"strings"
	"testing"
)

func TestHeuristicRateEdges(t *testing.T) {
	text := "  The Dragon sleeps in 2042.  "
	for _, rate := range []float64{0, -0.5, 1, 1.5, math.NaN()} {
		out, err := (Heuristic{}).Compress(context.Background(), text, rate)
		if err != nil {
			t.Fatalf("rate %v err: %v", rate, err)
		}
		if out != text {
			t.Fatalf("rate %v changed text: %q", rate, out)
		}
	}
	for _, text := range []string{"", "   \n\t", "--- !!! ..."} {
		out, err := (Heuristic{}).Compress(context.Background(), text, 0.5)
		if err != nil || out != text {
			t.Fatalf("text %q changed to %q err=%v", text, out, err)
		}
	}
	if got := (Heuristic{}).Name(); got != "heuristic" {
		t.Fatalf("name = %q", got)
	}
}

func TestHeuristicPreservesOrderPunctuationNumbersCapTokens(t *testing.T) {
	text := "The Dragon sleeps in the 2042 cave, and Alice waits!"
	out, err := (Heuristic{}).Compress(context.Background(), text, 0.6)
	if err != nil {
		t.Fatalf("Compress: %v", err)
	}
	if out == text || len([]rune(out)) >= len([]rune(text)) {
		t.Fatalf("text was not compressed: %q", out)
	}
	for _, want := range []string{"Dragon", "sleeps", "2042", "cave,", "waits!"} {
		if !strings.Contains(out, want) {
			t.Fatalf("output missing %q: %q", want, out)
		}
	}
	order := []string{"Dragon", "sleeps", "2042", "cave", "Alice", "waits"}
	last := -1
	for _, token := range order {
		idx := strings.Index(out, token)
		if idx <= last {
			t.Fatalf("token %q out of order in %q", token, out)
		}
		last = idx
	}
	for _, dropped := range []string{"The", " the ", " and ", " in "} {
		if strings.Contains(out, dropped) {
			t.Fatalf("stopword %q not dropped: %q", dropped, out)
		}
	}
}

func TestHeuristicKeepsMinimumOneWordAndUnchangedWhole(t *testing.T) {
	out, err := (Heuristic{}).Compress(context.Background(), "a b c d e", 0.01)
	if err != nil {
		t.Fatalf("Compress: %v", err)
	}
	if out == "" || len([]rune(out)) >= len([]rune("a b c d e")) {
		t.Fatalf("tiny rate output = %q", out)
	}
	out, err = (Heuristic{}).Compress(context.Background(), "one", 0.5)
	if err != nil || out != "one" {
		t.Fatalf("single word = %q err=%v", out, err)
	}
}
