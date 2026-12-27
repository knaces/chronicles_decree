package compressor

import (
	"context"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// commonNameWords are parts of a name that are too ordinary to protect.
var commonNameWords = []string{
	"a", "an", "and", "at", "by", "de", "del", "der", "di", "dr", "du", "for", "from", "in",
	"la", "le", "mr", "mrs", "ms", "of", "on", "or", "the", "to", "van", "von", "with",
}

// NameWords splits display names into the words compression must keep, so a
// first name stays protected when it stands alone. A hyphenated word counts
// whole and by its parts. Single letters and common words are left out.
func NameWords(names []string) []string {
	words := []string{}
	add := func(word string) {
		word = strings.TrimFunc(word, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) })
		if utf8.RuneCountInString(word) < 2 || slices.Contains(commonNameWords, strings.ToLower(word)) || slices.Contains(words, word) {
			return
		}
		words = append(words, word)
	}
	for _, name := range names {
		for _, word := range strings.Fields(name) {
			add(word)
			if strings.Contains(word, "-") {
				for _, part := range strings.Split(word, "-") {
					add(part)
				}
			}
		}
	}
	return words
}

type keepWordsKey struct{}

// WithKeepWords adds words the sidecar must keep for calls made with ctx, on
// top of the configured force tokens.
func WithKeepWords(ctx context.Context, words []string) context.Context {
	return context.WithValue(ctx, keepWordsKey{}, words)
}

func keepWords(ctx context.Context) []string {
	words, _ := ctx.Value(keepWordsKey{}).([]string)
	return words
}
