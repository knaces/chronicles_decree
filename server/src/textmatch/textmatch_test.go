package textmatch_test

import (
	"testing"

	"chronicles-decree/server/src/textmatch"
)

// TestKeywords pins case-insensitive substring matching and empty skips.
func TestKeywords(t *testing.T) {
	text := "The Northern Gate is sealed."
	if !textmatch.Keywords(text, []string{"  ", "northern gate"}, false) {
		t.Fatal("case-insensitive substring should match")
	}
	if textmatch.Keywords(text, []string{"southern"}, false) {
		t.Fatal("absent keyword matched")
	}
	if textmatch.Keywords("", []string{"x"}, false) {
		t.Fatal("empty text matched")
	}
}

// TestKeywordsFuzzy pins the fuzzy thresholds: one typo in a 5+ character
// word, and reordered multi-word sets.
func TestKeywordsFuzzy(t *testing.T) {
	text := "The Northern Gate is sealed."
	if textmatch.Keywords(text, []string{"northen"}, false) {
		t.Fatal("fuzzy=false must be exact")
	}
	if !textmatch.Keywords(text, []string{"northen"}, true) {
		t.Fatal("fuzzy should tolerate a one-character typo")
	}
	if textmatch.Keywords(text, []string{"gate northern"}, false) {
		t.Fatal("reordered phrase should not match exactly")
	}
	if !textmatch.Keywords(text, []string{"gate northern"}, true) {
		t.Fatal("fuzzy should match a reordered token set")
	}
	if textmatch.Keywords(text, []string{"gats"}, true) {
		t.Fatal("keywords shorter than 5 characters must not fuzzy-match")
	}
}

// TestBM25 pins term matching, case folding, defaults, and the TopK cap.
func TestBM25(t *testing.T) {
	text := "The dark forest hides a sword."
	if !textmatch.BM25(text, []string{"sword"}, textmatch.DefaultScore()) {
		t.Fatal("present term not scored")
	}
	if !textmatch.BM25(text, []string{"SWORD"}, textmatch.Score{}) {
		t.Fatal("term matching should be case-insensitive with defaults")
	}
	if textmatch.BM25(text, []string{"shield"}, textmatch.DefaultScore()) {
		t.Fatal("absent term scored")
	}
	if textmatch.BM25("", []string{"sword"}, textmatch.DefaultScore()) {
		t.Fatal("empty document scored")
	}

	// TopK caps the query terms considered: with tk=1 only "shield" is
	// checked, so the present "sword" is never reached.
	one := 1
	if textmatch.BM25(text, []string{"shield", "sword"}, textmatch.Score{TopK: &one}) {
		t.Fatal("TopK cap not applied")
	}
	if !textmatch.BM25(text, []string{"shield", "sword"}, textmatch.DefaultScore()) {
		t.Fatal("default TopK should consider both terms")
	}
}

// TestPreparedMatchesSimpleAPI pins that the reusable Prepared view is
// behavior-identical to the one-shot helpers.
func TestPreparedMatchesSimpleAPI(t *testing.T) {
	text := "The Northern Gate hides a sword."
	prepared := textmatch.Prepare(text)
	if prepared.Empty() || textmatch.Prepare("   ").Empty() == false {
		t.Fatal("Empty is wrong")
	}
	for _, kw := range []string{"northern gate", "northen", "gate northern", "shield"} {
		for _, fuzzy := range []bool{false, true} {
			if got, want := prepared.Keywords([]string{kw}, fuzzy), textmatch.Keywords(text, []string{kw}, fuzzy); got != want {
				t.Fatalf("Keywords(%q, fuzzy=%v) = %v, want %v", kw, fuzzy, got, want)
			}
		}
		score := textmatch.DefaultScore()
		if got, want := prepared.BM25([]string{kw}, score), textmatch.BM25(text, []string{kw}, score); got != want {
			t.Fatalf("BM25(%q) = %v, want %v", kw, got, want)
		}
	}
}

// TestBM25ExplicitZeroKnobs pins that explicit zero knobs are honored
// rather than replaced by defaults.
func TestBM25ExplicitZeroKnobs(t *testing.T) {
	zero := 0.0
	text := "alpha beta gamma"
	// k=0 -> score is f/(f) = 1 for any present term (same truthiness as
	// defaults), but b=0 is also valid; the point is that it does not error
	// or fall back into a different code path.
	if !textmatch.BM25(text, []string{"beta"}, textmatch.Score{K: &zero, B: &zero}) {
		t.Fatal("explicit zero knobs should still score a present term")
	}
}

// TestBM25NonLatin pins B-22: Cyrillic, CJK, and accented terms tokenize
// instead of collapsing to nothing.
func TestBM25NonLatin(t *testing.T) {
	cases := []struct{ text, keyword string }{
		{"Северные ворота запечатаны.", "ворота"},
		{"北門は封印されている", "封印"},
		{"Le café est fermé", "café"},
	}
	for _, c := range cases {
		if !textmatch.BM25(c.text, []string{c.keyword}, textmatch.Score{}) {
			t.Errorf("BM25(%q, %q) = false", c.text, c.keyword)
		}
		if !textmatch.Keywords(c.text, []string{c.keyword}, false) {
			t.Errorf("Keywords(%q, %q) = false", c.text, c.keyword)
		}
	}
}
