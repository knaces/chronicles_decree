// Package compressor owns the compression policy config, the pure-Go
// heuristic provider, the LLMLingua HTTP sidecar provider, provider selection,
// and the periodic worker runner over an injected scan function.
package compressor

import (
	"context"
	"math"
	"sort"
	"strings"
	"unicode"
)

// Heuristic is the dependency-free server provider. It preserves original
// order, punctuation, whitespace, numbers, and salient/capitalized tokens while
// dropping low-salience stopwords until the requested keep rate is met.
type Heuristic struct{}

// Name implements Provider.
func (Heuristic) Name() string { return "heuristic" }

// Compress implements Provider.
func (Heuristic) Compress(_ context.Context, text string, rate float64) (string, error) {
	if strings.TrimSpace(text) == "" {
		return text, nil
	}
	if math.IsNaN(rate) || rate <= 0 || rate >= 1 {
		return text, nil
	}
	parts := splitParts(text)
	type scored struct {
		index int
		score float64
	}
	var words []scored
	wordCount := 0
	for i, part := range parts {
		if !isWord(part) {
			continue
		}
		wordCount++
		words = append(words, scored{index: i, score: wordScore(part)})
	}
	if wordCount == 0 {
		return text, nil
	}
	keep := int(float64(wordCount)*rate + 0.5)
	if keep < 1 {
		keep = 1
	}
	if keep >= wordCount {
		return text, nil
	}
	sort.SliceStable(words, func(i, j int) bool {
		if words[i].score != words[j].score {
			return words[i].score > words[j].score
		}
		return words[i].index < words[j].index
	})
	kept := make(map[int]bool, keep)
	for i := 0; i < keep; i++ {
		kept[words[i].index] = true
	}
	var b strings.Builder
	b.Grow(len(text))
	for i, part := range parts {
		switch {
		case !isWord(part):
			b.WriteString(part)
		case kept[i]:
			b.WriteString(part)
		}
	}
	out := strings.TrimSpace(b.String())
	if out == "" {
		return text, nil
	}
	return out, nil
}

// splitParts splits text into alternating word and separator runs.
func splitParts(text string) []string {
	var parts []string
	var b strings.Builder
	lastWord := false
	first := true
	flush := func() {
		if b.Len() == 0 {
			return
		}
		parts = append(parts, b.String())
		b.Reset()
	}
	for _, r := range text {
		word := unicode.IsLetter(r) || unicode.IsNumber(r) || r == '\'' || r == '\u2019' || r == '-'
		if !first && word != lastWord {
			flush()
		}
		b.WriteRune(r)
		lastWord = word
		first = false
	}
	flush()
	return parts
}

func isWord(part string) bool {
	for _, r := range part {
		return unicode.IsLetter(r) || unicode.IsNumber(r)
	}
	return false
}

func wordScore(word string) float64 {
	runes := []rune(word)
	score := 3 + float64(len(runes))/3
	if len(runes) > 0 && unicode.IsUpper(runes[0]) {
		score += 2
	}
	for _, r := range word {
		if unicode.IsNumber(r) {
			score += 2
			break
		}
	}
	lower := strings.ToLower(word)
	if _, ok := stopwords[lower]; ok {
		score -= 5
	}
	if len(runes) <= 2 && !unicode.IsNumber(runes[0]) {
		score -= 1
	}
	return score
}

var stopwords = map[string]struct{}{
	"a": {}, "an": {}, "the": {}, "and": {}, "or": {}, "but": {}, "if": {},
	"of": {}, "to": {}, "in": {}, "on": {}, "at": {}, "for": {}, "with": {},
	"as": {}, "by": {}, "from": {}, "that": {}, "this": {}, "these": {},
	"those": {}, "is": {}, "are": {}, "was": {}, "were": {}, "be": {}, "been": {},
	"being": {}, "it": {}, "its": {}, "he": {}, "she": {}, "they": {}, "them": {},
	"his": {}, "her": {}, "their": {}, "you": {}, "your": {}, "i": {}, "we": {},
	"our": {}, "my": {}, "me": {}, "us": {}, "do": {}, "does": {}, "did": {},
	"have": {}, "has": {}, "had": {}, "will": {}, "would": {}, "can": {}, "could": {},
	"should": {}, "may": {}, "might": {}, "not": {}, "no": {}, "yes": {}, "so": {},
	"than": {}, "then": {}, "very": {}, "just": {}, "about": {}, "into": {},
	"over": {}, "after": {}, "before": {}, "up": {}, "down": {}, "out": {},
}
