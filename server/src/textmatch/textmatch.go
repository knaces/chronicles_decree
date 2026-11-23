// Package textmatch is the shared keyword/fuzzy/BM25 scorer.
//
// Lorebook triggers and party keyword triggers use it today; retrieval
// (BM25/vector/RRF) reuses the same tokenization and scoring instead of
// implementing a second matcher. It imports no domain package.
package textmatch

import (
	"strings"
	"unicode"
)

// Defaults for BM25 scoring when a caller does not override them.
const (
	DefaultK    = 1.2
	DefaultB    = 0.4
	DefaultTopK = 4
)

// Score configures BM25. Nil fields mean the documented defaults, so a
// patch can override one knob without pinning the others (an explicit zero
// is honored).
type Score struct {
	K    *float64 `json:"k,omitempty"`  // term saturation
	B    *float64 `json:"b,omitempty"`  // length normalization
	TopK *int     `json:"tk,omitempty"` // query terms considered
}

// resolve returns the scoring knobs with defaults applied.
func (s Score) resolve() (k, b float64, topK int) {
	k, b, topK = DefaultK, DefaultB, DefaultTopK
	if s.K != nil {
		k = *s.K
	}
	if s.B != nil {
		b = *s.B
	}
	if s.TopK != nil {
		topK = *s.TopK
	}
	return k, b, topK
}

// DefaultScore returns the documented BM25 defaults.
func DefaultScore() Score {
	return Score{}
}

// Prepared is a reusable lowercase/token view of one text. Callers that
// check the same context text against many entries (lorebook evaluation)
// prepare it once instead of lowercasing per entry.
type Prepared struct {
	lower     string
	words     []string
	tokenized bool
}

// Prepare lowercases the text once. The token view is built lazily.
func Prepare(text string) Prepared {
	return Prepared{lower: strings.ToLower(text)}
}

// Empty reports whether the prepared text has no content.
func (p Prepared) Empty() bool {
	return strings.TrimSpace(p.lower) == ""
}

// Words returns the tokenized lowercase text (cached after the first use).
func (p *Prepared) Words() []string {
	if !p.tokenized {
		p.words = wordsOf(p.lower)
		p.tokenized = true
	}
	return p.words
}

// Keywords reports whether any keyword occurs in the prepared text.
func (p Prepared) Keywords(keywords []string, fuzzy bool) bool {
	for _, raw := range keywords {
		kw := strings.ToLower(strings.TrimSpace(raw))
		if kw == "" {
			continue
		}
		if strings.Contains(p.lower, kw) {
			return true
		}
		if fuzzy && fuzzyHit(p.lower, kw) {
			return true
		}
	}
	return false
}

// BM25 scores the prepared text against the keywords.
func (p *Prepared) BM25(keywords []string, s Score) bool {
	k, b, topK := s.resolve()
	if topK > 0 && len(keywords) > topK {
		keywords = keywords[:topK]
	}
	doc := p.Words()
	if len(doc) == 0 {
		return false
	}
	tf := map[string]int{}
	for _, w := range doc {
		tf[w]++
	}
	avg := float64(len(doc))
	for _, raw := range keywords {
		q := words(raw)
		if len(q) == 0 {
			continue
		}
		score := 0.0
		for _, term := range q {
			f := float64(tf[term])
			if f == 0 {
				continue
			}
			score += f * (k + 1) / (f + k*(1-b+b*float64(len(doc))/avg))
		}
		if score > 0 {
			return true
		}
	}
	return false
}

// Keywords reports whether any keyword occurs in text. Matching is
// case-insensitive substring; fuzzy additionally accepts near-matches
// (single words by edit ratio, multi-word phrases by token-set Jaccard).
func Keywords(text string, keywords []string, fuzzy bool) bool {
	prepared := Prepare(text)
	return prepared.Keywords(keywords, fuzzy)
}

// BM25 reports whether any keyword term occurs in text, scored with BM25
// (term frequency normalized by document length). TopK caps how many query
// keywords are considered (0 or negative = all).
func BM25(text string, keywords []string, s Score) bool {
	prepared := Prepare(text)
	return prepared.BM25(keywords, s)
}

func fuzzyHit(text, keyword string) bool {
	textWords := words(text)
	kwWords := strings.Fields(keyword)
	if len(kwWords) == 0 {
		return false
	}
	if len(kwWords) == 1 {
		kw := kwWords[0]
		if len(kw) < 5 {
			return false
		}
		for _, w := range textWords {
			if len(w) < 4 {
				continue
			}
			if levenshteinRatio(w, kw) >= 0.85 {
				return true
			}
		}
		return false
	}
	// Multi-word: token-set similarity over sliding windows.
	if len(textWords) < len(kwWords) {
		return false
	}
	kwSet := tokenSet(kwWords)
	for i := 0; i+len(kwWords) <= len(textWords); i++ {
		if jaccard(kwSet, tokenSet(textWords[i:i+len(kwWords)])) >= 0.85 {
			return true
		}
	}
	return false
}

func words(s string) []string {
	return wordsOf(strings.ToLower(s))
}

// wordsOf tokenizes an already-lowercased string (the Prepared path). Any
// Unicode letter or digit is a token character, so Cyrillic, CJK, and accented
// terms are not dropped. Scripts written without spaces (Han/Kana) are split
// per rune so a query term can still match.
func wordsOf(s string) []string {
	fields := strings.FieldsFunc(s, func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r) && r != '\'' && r != '-'
	})
	out := make([]string, 0, len(fields))
	for _, field := range fields {
		if !hasUnspacedScript(field) {
			out = append(out, field)
			continue
		}
		for _, r := range field {
			out = append(out, string(r))
		}
	}
	return out
}

// hasUnspacedScript reports Han/Kana text, which has no word separators.
func hasUnspacedScript(s string) bool {
	for _, r := range s {
		if unicode.In(r, unicode.Han, unicode.Hiragana, unicode.Katakana) {
			return true
		}
	}
	return false
}

func tokenSet(words []string) map[string]bool {
	out := make(map[string]bool, len(words))
	for _, w := range words {
		out[w] = true
	}
	return out
}

func jaccard(a, b map[string]bool) float64 {
	if len(a) == 0 || len(b) == 0 {
		return 0
	}
	inter := 0
	for w := range a {
		if b[w] {
			inter++
		}
	}
	union := len(a) + len(b) - inter
	if union == 0 {
		return 0
	}
	return float64(inter) / float64(union)
}

func levenshteinRatio(a, b string) float64 {
	dist := levenshtein(a, b)
	maxLen := len(a)
	if len(b) > maxLen {
		maxLen = len(b)
	}
	if maxLen == 0 {
		return 1
	}
	return 1 - float64(dist)/float64(maxLen)
}

func levenshtein(a, b string) int {
	ar, br := []rune(a), []rune(b)
	prev := make([]int, len(br)+1)
	cur := make([]int, len(br)+1)
	for j := 0; j <= len(br); j++ {
		prev[j] = j
	}
	for i := 1; i <= len(ar); i++ {
		cur[0] = i
		for j := 1; j <= len(br); j++ {
			cost := 1
			if ar[i-1] == br[j-1] {
				cost = 0
			}
			cur[j] = min3(prev[j]+1, cur[j-1]+1, prev[j-1]+cost)
		}
		prev, cur = cur, prev
	}
	return prev[len(br)]
}

func min3(a, b, c int) int {
	if b < a {
		a = b
	}
	if c < a {
		a = c
	}
	return a
}
