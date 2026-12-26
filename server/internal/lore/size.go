package lore

import (
	"crypto/sha256"
	"encoding/json"
	"sync"
	"unicode/utf8"
)

// BookSize is what a lorebook holds, in entries and tokens of entry text. It
// informs the author and never decides what enters a prompt. Entries and Tokens
// cover the whole book; the other groups leave out entries that are switched
// off. An entry can be in both groups.
type BookSize struct {
	Entries int `json:"entries"`
	Tokens  int `json:"tokens"`
	// Always* are the entries without a trigger: they join every prompt.
	AlwaysEntries int `json:"always_entries"`
	AlwaysTokens  int `json:"always_tokens"`
	// IgnoreBudget* are the entries the lore limits do not hold back.
	IgnoreBudgetEntries int `json:"ignore_budget_entries"`
	IgnoreBudgetTokens  int `json:"ignore_budget_tokens"`
}

// alwaysOn reports whether the entry has no trigger that could miss and no
// cooldown that keeps it out.
func (e Entry) alwaysOn() bool {
	return e.Enabled && len(e.Keywords) == 0 && e.TurnCount == 0 && !e.ProbabilitySet && e.Cooldown == 0
}

// maxSizedEntries bounds the remembered counts; past it they start over.
const maxSizedEntries = 1 << 16

// approxRunesPerToken turns text length into tokens while no tokenizer is ready.
const approxRunesPerToken = 4

type sizedEntry struct {
	tokens               int
	always, ignoreBudget bool
}

// Sizer adds up book sizes. Each distinct entry spec is counted once, so a save
// costs one count and reading a book again costs none.
type Sizer struct {
	counter func() CountFunc

	mu   sync.Mutex
	seen map[[sha256.Size]byte]sizedEntry
}

// NewSizer creates a sizer. counter returns nil while the tokenizer is not
// ready; sizes are then estimated from the text length and not remembered.
func NewSizer(counter func() CountFunc) *Sizer {
	return &Sizer{counter: counter, seen: map[[sha256.Size]byte]sizedEntry{}}
}

// Size adds up the entries of one book. A stored spec that cannot be read
// counts as an entry without text, as it never enters a prompt.
func (s *Sizer) Size(specs []json.RawMessage) BookSize {
	out := BookSize{Entries: len(specs)}
	for _, spec := range specs {
		entry := s.entry(spec)
		out.Tokens += entry.tokens
		if entry.always {
			out.AlwaysEntries++
			out.AlwaysTokens += entry.tokens
		}
		if entry.ignoreBudget {
			out.IgnoreBudgetEntries++
			out.IgnoreBudgetTokens += entry.tokens
		}
	}
	return out
}

func (s *Sizer) entry(raw json.RawMessage) sizedEntry {
	key := sha256.Sum256(raw)
	s.mu.Lock()
	known, ok := s.seen[key]
	s.mu.Unlock()
	if ok {
		return known
	}
	var spec Spec
	if err := json.Unmarshal(raw, &spec); err != nil {
		return sizedEntry{}
	}
	e, err := Normalize("entry", spec)
	if err != nil {
		return sizedEntry{}
	}
	out := sizedEntry{always: e.alwaysOn(), ignoreBudget: e.Enabled && e.IgnoreBudget}
	count := s.counter()
	if count == nil {
		out.tokens = (utf8.RuneCountInString(e.Description) + approxRunesPerToken - 1) / approxRunesPerToken
		return out
	}
	out.tokens = count(e.Description)
	s.mu.Lock()
	if len(s.seen) >= maxSizedEntries {
		clear(s.seen)
	}
	s.seen[key] = out
	s.mu.Unlock()
	return out
}
