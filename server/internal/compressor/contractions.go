package compressor

import "regexp"

var negatedContraction = regexp.MustCompile(`(?i)\b([a-z]+)n['’]t\b`)

// expandNegations rewrites "n't" contractions before compression so the
// negation is a whole word the model's force-token list can keep. Without this
// "I don't know" can compress to "I know".
func expandNegations(text string) string {
	return negatedContraction.ReplaceAllStringFunc(text, func(word string) string {
		parts := negatedContraction.FindStringSubmatch(word)
		stem := parts[1]
		switch {
		case stem == "ca" || stem == "Ca" || stem == "CA":
			stem += "n"
		case stem == "wo":
			stem = "will"
		case stem == "Wo":
			stem = "Will"
		case stem == "sha" || stem == "Sha":
			stem += "ll"
		case stem == "ai":
			stem = "is"
		case stem == "Ai":
			stem = "Is"
		}
		return stem + " not"
	})
}
