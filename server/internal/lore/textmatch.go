package lore

import (
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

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

// Keywords reports whether any keyword occurs in the prepared text, whatever
// its case. A keyword matches as the phrase it is, or by its meaningful terms
// (stop words excluded) as wordOrder says; one shared word never matches a
// phrase. Fuzzy accepts close spellings of each word and changes no order.
//
// chained is a recursion pass, which reads all entries that joined at once.
// Loose words are found in that much text by accident, so there only the
// phrase counts.
func (p *preparedText) Keywords(keywords []string, fuzzy bool, wordOrder string, chained bool) bool {
	same := func(word, term string) bool { return word == term || fuzzy && nearWord(word, term) }
	for _, raw := range keywords {
		kw := strings.ToLower(strings.TrimSpace(raw))
		if kw == "" {
			continue
		}
		if strings.Contains(p.lower, kw) {
			return true
		}
		words := wordsOf(kw)
		if fuzzy && containsPhrase(p.Words(), words, same) {
			return true
		}
		if chained {
			continue
		}
		switch wordOrder {
		case WordsInOrder:
			if containsInOrder(p.Words(), meaningfulTerms(words), same) {
				return true
			}
		case WordsAnyOrder:
			if containsAll(p.Words(), meaningfulTerms(words), same) {
				return true
			}
		}
	}
	return false
}

func indexWord(words []string, term string, same func(word, term string) bool) int {
	return slices.IndexFunc(words, func(word string) bool { return same(word, term) })
}

func containsPhrase(words, terms []string, same func(word, term string) bool) bool {
	for i := 0; len(terms) > 0 && i+len(terms) <= len(words); i++ {
		if slices.EqualFunc(words[i:i+len(terms)], terms, same) {
			return true
		}
	}
	return false
}

func containsInOrder(words, terms []string, same func(word, term string) bool) bool {
	for _, term := range terms {
		i := indexWord(words, term, same)
		if i < 0 {
			return false
		}
		words = words[i+1:]
	}
	return len(terms) > 0
}

func containsAll(words, terms []string, same func(word, term string) bool) bool {
	for _, term := range terms {
		if indexWord(words, term, same) < 0 {
			return false
		}
	}
	return len(terms) > 0
}

// nearWord reports whether word is a close spelling of term. Short words are
// too easily another word, so they never are.
func nearWord(word, term string) bool {
	if len(term) < 5 || len(word) < 4 {
		return false
	}
	// The spelling is worth comparing only when the lengths allow the ratio.
	a, b := utf8.RuneCountInString(word), utf8.RuneCountInString(term)
	return float64(max(a, b)-min(a, b)) <= 0.15*float64(max(len(word), len(term))) && levenshteinRatio(word, term) >= 0.85
}

// stopWords are English function words that carry no meaning in a keyword
// phrase, so their presence or absence never decides a match.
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

// NearName reports whether text nearly holds name: a close spelling of one
// word, or most words of several side by side.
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
		return slices.ContainsFunc(textWords, func(w string) bool { return nearWord(w, kwWords[0]) })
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
