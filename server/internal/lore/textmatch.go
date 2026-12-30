package lore

import (
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// preparedText is a reusable view of one scoped text. Its segments are read on
// their own (one chat message, one instruction block, one joined entry), so
// the words of a keyword never come together across two of them. Many entries
// share the same scan text, so evaluation prepares it once.
type preparedText struct {
	segments []string   // folded, blank ones left out
	words    [][]string // words of each segment
	vocab    map[string]bool
	byFirst  map[rune][]string
	forms    map[formKey]map[string]bool
}

type formKey struct {
	term  string
	fuzzy bool
}

func prepareText(segments ...string) *preparedText {
	p := &preparedText{}
	for _, s := range segments {
		if strings.TrimSpace(s) != "" {
			p.segments = append(p.segments, fold(s))
		}
	}
	return p
}

func (p *preparedText) Empty() bool { return len(p.segments) == 0 }

// fold is the form text and keywords are compared in: lower case, with one
// kind of apostrophe.
func fold(s string) string {
	return strings.ReplaceAll(strings.ToLower(s), "\u2019", "'")
}

func (p *preparedText) tokenize() {
	if p.vocab != nil {
		return
	}
	p.vocab, p.byFirst, p.forms = map[string]bool{}, map[rune][]string{}, map[formKey]map[string]bool{}
	p.words = make([][]string, len(p.segments))
	for i, segment := range p.segments {
		p.words[i] = wordsOf(segment)
		for _, w := range p.words[i] {
			if !p.vocab[w] {
				p.vocab[w] = true
				first, _ := utf8.DecodeRuneInString(w)
				p.byFirst[first] = append(p.byFirst[first], w)
			}
		}
	}
}

// matching lists the words of the text that stand for term: itself, its plural
// or singular, in Korean the word with a particle after it, and with fuzzy a
// close spelling.
func (p *preparedText) matching(term string, fuzzy bool) map[string]bool {
	key := formKey{term, fuzzy}
	if found, ok := p.forms[key]; ok {
		return found
	}
	found := map[string]bool{}
	for _, form := range wordForms(term) {
		if p.vocab[form] {
			found[form] = true
		}
	}
	particles := hasHangul(term)
	if edits := allowedEdits(term); particles || fuzzy && edits > 0 {
		first, _ := utf8.DecodeRuneInString(term)
		length := utf8.RuneCountInString(term)
		// A close spelling keeps the first letter: "words" is not "sword",
		// and "mouse" is not "house".
		for _, w := range p.byFirst[first] {
			if particles && strings.HasPrefix(w, term) {
				found[w] = true
				continue
			}
			n := utf8.RuneCountInString(w)
			if fuzzy && n >= 4 && max(n, length)-min(n, length) <= edits && levenshtein(w, term) <= edits {
				found[w] = true
			}
		}
	}
	p.forms[key] = found
	return found
}

// allowedEdits is how many wrong letters a close spelling of term may have.
// Short words are too easily another word, so they have none.
func allowedEdits(term string) int {
	switch n := utf8.RuneCountInString(term); {
	case n >= 10:
		return 2
	case n >= 5:
		return 1
	}
	return 0
}

// wordForms is term with its plural and singular spellings (the English
// endings; other languages list their forms as keywords).
func wordForms(term string) []string {
	forms := []string{term}
	for _, plural := range []string{term + "s", term + "es", cut(term, "y") + "ies", cut(term, "f") + "ves", cut(term, "fe") + "ves"} {
		if isPlural(term, plural) {
			forms = append(forms, plural)
		}
	}
	for _, single := range []string{cut(term, "s"), cut(term, "es"), cut(term, "ies") + "y", cut(term, "ves") + "f", cut(term, "ves") + "fe"} {
		if isPlural(single, term) {
			forms = append(forms, single)
		}
	}
	return forms
}

// cut removes suffix, or gives nothing usable when word does not end with it.
func cut(word, suffix string) string {
	if stem, ok := strings.CutSuffix(word, suffix); ok {
		return stem
	}
	return "\x00"
}

func isPlural(single, plural string) bool {
	if utf8.RuneCountInString(single) < 3 || strings.Contains(single, "\x00") || strings.Contains(plural, "\x00") {
		return false
	}
	switch {
	case plural == single+"s":
		return true
	case plural == single+"es":
		return hasAnySuffix(single, "s", "x", "z", "ch", "sh", "o")
	case plural == cut(single, "y")+"ies":
		return !hasAnySuffix(single, "ay", "ey", "oy", "uy")
	}
	return plural == cut(single, "f")+"ves" || plural == cut(single, "fe")+"ves"
}

func hasAnySuffix(s string, suffixes ...string) bool {
	return slices.ContainsFunc(suffixes, func(suffix string) bool { return strings.HasSuffix(s, suffix) })
}

// Keywords reports whether any keyword occurs in one segment of the prepared
// text, whatever its case. A keyword matches whole words: as the phrase it is,
// or by its meaningful terms (stop words excluded) as wordOrder says. One
// shared word matches a phrase only under WordsAnyWord, where every word is a
// keyword of its own. Fuzzy accepts close spellings of each
// word and changes no order.
//
// chained is a recursion pass, which reads all entries that joined at once.
// Loose words are found in that much text by accident, so there only the
// phrase counts.
func (p *preparedText) Keywords(keywords []string, fuzzy bool, wordOrder string, chained bool) bool {
	if chained {
		wordOrder = WordsPhrase
	}
	for _, raw := range keywords {
		kw := fold(strings.TrimSpace(raw))
		switch {
		case kw == "":
		case hasUnspacedScript(kw):
			if p.containsText(kw, wordOrder) {
				return true
			}
		case !plainWords(kw):
			// "C++" or "#42" is meant letter for letter.
			if slices.ContainsFunc(p.segments, func(s string) bool { return containsBounded(s, kw) }) {
				return true
			}
		default:
			if p.containsWords(wordsOf(kw), fuzzy, wordOrder) {
				return true
			}
		}
	}
	return false
}

func (p *preparedText) containsWords(words []string, fuzzy bool, wordOrder string) bool {
	if len(words) == 0 {
		return false
	}
	p.tokenize()
	if wordOrder == WordsAnyWord {
		return slices.ContainsFunc(words, func(word string) bool { return len(p.matching(word, fuzzy)) > 0 })
	}
	terms := meaningfulTerms(words)
	if wordOrder == WordsPhrase {
		terms = words
	}
	found := make(map[string]map[string]bool, len(words))
	for _, term := range terms {
		if found[term] = p.matching(term, fuzzy); len(found[term]) == 0 {
			return false
		}
	}
	phrase := true // the stop words count only here
	for _, word := range words {
		if _, ok := found[word]; !ok {
			found[word] = p.matching(word, fuzzy)
			phrase = phrase && len(found[word]) > 0
		}
	}
	same := func(word, term string) bool { return found[term][word] }
	for _, segment := range p.words {
		if phrase && containsPhrase(segment, words, same) {
			return true
		}
		switch wordOrder {
		case WordsInOrder:
			if containsInOrder(segment, terms, same) {
				return true
			}
		case WordsAnyOrder:
			if containsAll(segment, terms, same) {
				return true
			}
		}
	}
	return false
}

// containsText finds a keyword in a script written without spaces: it stands
// wherever its characters do. Parts the writer separated by spaces follow
// wordOrder.
func (p *preparedText) containsText(kw, wordOrder string) bool {
	parts := strings.Fields(kw)
	return slices.ContainsFunc(p.segments, func(segment string) bool {
		if strings.Contains(segment, kw) {
			return true
		}
		if wordOrder == WordsPhrase {
			return false
		}
		if wordOrder == WordsAnyWord {
			return slices.ContainsFunc(parts, func(part string) bool { return strings.Contains(segment, part) })
		}
		rest := segment
		for _, part := range parts {
			i := strings.Index(rest, part)
			if i < 0 {
				return false
			}
			if wordOrder == WordsInOrder {
				rest = rest[i+len(part):]
			}
		}
		return true
	})
}

func plainWords(s string) bool {
	return !strings.ContainsFunc(s, func(r rune) bool {
		return !isWordRune(r) && !unicode.IsSpace(r) && !strings.ContainsRune("'-.,", r)
	})
}

// containsBounded finds kw where it does not run on into a longer word.
func containsBounded(text, kw string) bool {
	first, _ := utf8.DecodeRuneInString(kw)
	last, _ := utf8.DecodeLastRuneInString(kw)
	for from := 0; ; {
		i := strings.Index(text[from:], kw)
		if i < 0 {
			return false
		}
		start := from + i
		before, _ := utf8.DecodeLastRuneInString(text[:start])
		after, _ := utf8.DecodeRuneInString(text[start+len(kw):])
		if !(isWordRune(first) && isWordRune(before)) && !(isWordRune(last) && isWordRune(after)) {
			return true
		}
		from = start + 1
	}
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

// nearWord reports whether word is a close spelling of term in a name, which is
// stricter than in a keyword.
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

// wordsOf tokenizes folded text. A word is a run of letters, digits and marks
// with apostrophes inside it, without a possessive "'s"; a hyphen separates
// words. Scripts written without spaces give one word per character.
func wordsOf(s string) []string {
	var out []string
	start := -1
	end := func(i int) {
		if start < 0 {
			return
		}
		word := strings.TrimSuffix(strings.Trim(s[start:i], "'"), "'s")
		if word != "" {
			out = append(out, word)
		}
		start = -1
	}
	for i, r := range s {
		switch {
		case isUnspaced(r):
			end(i)
			out = append(out, string(r))
		case isWordRune(r) || r == '\'':
			if start < 0 {
				start = i
			}
		default:
			end(i)
		}
	}
	end(len(s))
	return out
}

func isUnspaced(r rune) bool {
	return unicode.In(r, unicode.Han, unicode.Hiragana, unicode.Katakana, unicode.Thai, unicode.Lao, unicode.Khmer, unicode.Myanmar)
}

func hasUnspacedScript(s string) bool { return strings.ContainsFunc(s, isUnspaced) }

func hasHangul(s string) bool {
	return strings.ContainsFunc(s, func(r rune) bool { return unicode.Is(unicode.Hangul, r) })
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
