package lore

import (
	"slices"
	"strings"
	"unicode"
)

// SearchTerms splits text into the terms a relevance search compares: lower
// case, without stop words, possessives, single letters, and the plural "s".
// Scripts written without spaces give pairs of neighboring characters, because
// one character alone says too little.
func SearchTerms(text string) []string {
	fields := strings.FieldsFunc(strings.ToLower(text), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r) && !unicode.IsMark(r) && r != '\'' && r != '\u2019'
	})
	out := make([]string, 0, len(fields))
	for _, field := range fields {
		if hasUnspacedScript(field) {
			runes := []rune(field)
			for i := 0; i+1 < len(runes); i++ {
				out = append(out, string(runes[i:i+2]))
			}
			continue
		}
		if term := searchTerm(field); term != "" {
			out = append(out, term)
		}
	}
	return out
}

// SharedTerms counts the terms of a that b has too, also in a close spelling.
func SharedTerms(a, b []string) int {
	n := 0
	for _, term := range a {
		if slices.ContainsFunc(b, func(other string) bool { return term == other || nearWord(term, other) }) {
			n++
		}
	}
	return n
}

func searchTerm(word string) string {
	word = strings.Trim(strings.ReplaceAll(word, "\u2019", "'"), "'")
	word = strings.TrimSuffix(word, "'s")
	if stopWords[word] || strings.Contains(word, "'") {
		return "" // contractions (don't, she'll) are function words
	}
	if len(word) > 3 && strings.HasSuffix(word, "s") && !strings.HasSuffix(word, "ss") {
		word = word[:len(word)-1]
	}
	if len([]rune(word)) < 2 {
		return ""
	}
	return word
}
