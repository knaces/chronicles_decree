package lore

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

// nameTitles are words of a name that do not identify its bearer alone.
var nameTitles = tokenSet(strings.Fields(`the captain doctor don dr emperor empress father king
	lady little lord madam master miss mister mother mr mrs ms old prince princess professor
	queen saint sir uncle aunt young`))

// NamesIn reports which characters text names, by the whole name or by one
// word of it, such as the first name. Letter case must match, so a character
// called Rose is not found in "rose petals". A title, or a word that several
// of the names share, does not count alone.
func NamesIn(text string, names []string) []bool {
	shared := map[string]int{}
	for _, name := range names {
		for word := range tokenSet(nameWords(name)) {
			shared[word]++
		}
	}
	out := make([]bool, len(names))
	for i, name := range names {
		if name = strings.TrimSpace(name); name == "" {
			continue
		}
		out[i] = holdsWord(text, name)
		for _, word := range nameWords(name) {
			first, _ := utf8.DecodeRuneInString(word)
			if out[i] || !unicode.IsUpper(first) || utf8.RuneCountInString(word) < 3 ||
				shared[word] > 1 || nameTitles[strings.ToLower(word)] {
				continue
			}
			out[i] = holdsWord(text, word)
		}
	}
	return out
}

func nameWords(name string) []string {
	return strings.FieldsFunc(name, func(r rune) bool { return !unicode.IsLetter(r) && r != '\'' })
}

// holdsWord finds word where no letter or digit touches it. Scripts written
// without spaces have no such edges.
func holdsWord(text, word string) bool {
	for from := 0; ; {
		at := strings.Index(text[from:], word)
		if at < 0 {
			return false
		}
		start, end := from+at, from+at+len(word)
		before, _ := utf8.DecodeLastRuneInString(text[:start])
		after, _ := utf8.DecodeRuneInString(text[end:])
		if hasUnspacedScript(word) || (!isWordRune(before) && !isWordRune(after)) {
			return true
		}
		from = end
	}
}

func isWordRune(r rune) bool {
	return r != utf8.RuneError && (unicode.IsLetter(r) || unicode.IsDigit(r) || unicode.IsMark(r))
}
