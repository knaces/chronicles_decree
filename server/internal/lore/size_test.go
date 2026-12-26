package lore

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestSizerGroupsEntriesAndCountsEachTextOnce(t *testing.T) {
	counted := 0
	words := func(text string) int { counted++; return len(strings.Fields(text)) }
	sizer := NewSizer(func() CountFunc { return words })
	specs := []json.RawMessage{
		json.RawMessage(`{"description":"one two three"}`),
		json.RawMessage(`{"description":"one two","ignore_budget":true}`),
		json.RawMessage(`{"description":"one two three four","ignore_budget":true,"match":{"keyword":{"list":["a"]}}}`),
		json.RawMessage(`{"description":"off","enabled":false,"ignore_budget":true}`),
		json.RawMessage(`{"description":"chance","probability":0}`),
		json.RawMessage(`{"description":"every other","on_turn_count":2}`),
		json.RawMessage(`{"description":"pauses","transient":true,"cooldown":3}`),
		json.RawMessage(`{"description":`),
	}
	want := BookSize{
		Entries: 8, Tokens: 14,
		AlwaysEntries: 2, AlwaysTokens: 5,
		IgnoreBudgetEntries: 2, IgnoreBudgetTokens: 6,
	}
	for range 2 {
		if got := sizer.Size(specs); got != want {
			t.Fatalf("size = %+v, want %+v", got, want)
		}
	}
	if counted != 7 {
		t.Fatalf("counted %d texts, want each readable one once (7)", counted)
	}
	specs[0] = json.RawMessage(`{"description":"one"}`)
	if got := sizer.Size(specs); got.Tokens != 12 || counted != 8 {
		t.Fatalf("after an edit: %d tokens, %d counts; want 12 and 8", got.Tokens, counted)
	}
}

func TestSizerEstimatesUntilTheTokenizerIsReady(t *testing.T) {
	var ready CountFunc
	sizer := NewSizer(func() CountFunc { return ready })
	specs := []json.RawMessage{json.RawMessage(`{"description":"123456789"}`)}
	if got := sizer.Size(specs).Tokens; got != 3 {
		t.Fatalf("estimate = %d, want 3", got)
	}
	ready = func(string) int { return 7 }
	if got := sizer.Size(specs).Tokens; got != 7 {
		t.Fatalf("count = %d, want 7 once the tokenizer is ready", got)
	}
}
