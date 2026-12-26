package lore

import (
	"strings"
	"unicode"
)

// BM25 defaults applied when an entry does not override the scoring knobs.
const (
	defaultBM25K    = 1.2
	defaultBM25B    = 0.4
	defaultBM25TopK = 4
)

// resolve returns the BM25 knobs with documented defaults applied. Nil fields
// take the default; an explicit zero is honored.
func resolveBM25(s Score) (k, b float64, topK int) {
	k, b, topK = defaultBM25K, defaultBM25B, defaultBM25TopK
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

// preparedText is a reusable lowercase/token view of one scoped text. Many
// entries share the same scan text, so evaluation prepares it once.
type preparedText struct {
	lower     string
	words     []string
	tokenized bool
}

func prepareText(text string) preparedText {
	return preparedText{lower: strings.ToLower(text)}
}

func (p preparedText) Empty() bool {
	return strings.TrimSpace(p.lower) == ""
}

func (p *preparedText) Words() []string {
	if !p.tokenized {
		p.words = wordsOf(p.lower)
		p.tokenized = true
	}
	return p.words
}

// Keywords reports whether any keyword occurs in the prepared text.
// Matching is case-insensitive substring; fuzzy additionally accepts
// near-matches (single words by edit ratio, multi-word phrases by token-set
// Jaccard over sliding windows).
func (p preparedText) Keywords(keywords []string, fuzzy bool) bool {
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

// BM25 scores the prepared text against the keywords. A keyword matches when
// all its meaningful terms (stop words excluded) occur in the text, in any
// order, with a positive score; one shared word never matches a phrase. TopK
// caps how many query keywords are considered (0 or negative = all).
func (p *preparedText) BM25(keywords []string, s Score) bool {
	k, b, topK := resolveBM25(s)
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
		score := 0.0
		for _, term := range meaningfulTerms(wordsOf(strings.ToLower(raw))) {
			f := float64(tf[term])
			if f == 0 {
				score = 0
				break
			}
			score += f * (k + 1) / (f + k*(1-b+b*float64(len(doc))/avg))
		}
		if score > 0 {
			return true
		}
	}
	return false
}

// stopWords are English function words that carry no meaning in a keyword
// phrase, so their presence or absence never decides a score match.
var stopWords = tokenSet(strings.Fields(`a an and are as at be been but by did do
	does for from had has have he her his i if in into is it its me my no nor not of
	off on or our she so that the their them then there these they this those to
	was we were what when where which who whom whose will with you your`))

// meaningfulTerms drops stop words from a tokenized keyword. A keyword made
// only of stop words keeps every term.
func meaningfulTerms(words []string) []string {
	out := make([]string, 0, len(words))
	for _, w := range words {
		if !stopWords[w] {
			out = append(out, w)
		}
	}
	if len(out) == 0 {
		return words
	}
	return out
}

// NearName reports whether text nearly holds name, by the fuzzy keyword rules:
// "the sword" is near "iron sword", and "ring" is not near "string".
func NearName(text, name string) bool {
	terms := meaningfulTerms(wordsOf(strings.ToLower(name)))
	return fuzzyHit(strings.ToLower(text), strings.Join(terms, " "))
}

func fuzzyHit(text, keyword string) bool {
	textWords := wordsOf(text)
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

// wordsOf tokenizes an already-lowercased string. Any Unicode letter or digit
// is a token character. Scripts written without spaces (Han/Kana) are split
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
