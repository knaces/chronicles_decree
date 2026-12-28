package promptscope

import (
	"fmt"
	"slices"
	"strings"

	"chronicles-decree/server/internal/apperr"
)

// Style is a chat style an instruction can be meant for.
type Style string

const (
	// Narrative is a chat that one narrator tells.
	Narrative Style = "narrative"
	// FreeForm is a party chat in which everyone takes turns.
	FreeForm Style = "free-form"
)

// styles is the one canonical order.
var styles = []Style{Narrative, FreeForm}

// narrator is short for the two surfaces the narrator writes.
const narrator = "narrator"

// NormalizeScope checks the scope of an instruction and puts it in canonical
// order: who it is for, in the words of Surface, then the chat style. The word
// "narrator" stands for user and universe. Naming no style, or both, means any.
// An unknown word is an error.
func NormalizeScope(raw []string) ([]string, error) {
	who, named := splitStyles(raw)
	set, err := NormalizeStrings(who)
	if err != nil {
		return nil, err
	}
	out := make([]string, 0, len(set)+1)
	for _, surface := range set {
		out = append(out, string(surface))
	}
	if len(named) == 1 {
		out = append(out, string(named[0]))
	}
	return out, nil
}

// ForStyle reads the scope of an instruction in a chat of one style: who it is
// for, and whether it is meant for such a chat at all.
func ForStyle(raw []string, style Style) (Set, bool, error) {
	who, named := splitStyles(raw)
	set, err := NormalizeStrings(who)
	return set, len(named) == 0 || slices.Contains(named, style), err
}

// NormalizeStyles checks a scope that names chat styles only, for things that
// are nobody's instruction. Naming no style, or both, is an empty list.
func NormalizeStyles(raw []string) ([]string, error) {
	who, named := splitStyles(raw)
	for _, word := range who {
		if strings.TrimSpace(word) != "" {
			return nil, apperr.Validation("invalid chat style", fmt.Sprintf("chat style %q must be narrative|free-form", word))
		}
	}
	if len(named) != 1 {
		return []string{}, nil
	}
	return []string{string(named[0])}, nil
}

func splitStyles(raw []string) (who []string, named []Style) {
	for _, item := range raw {
		style := Style(strings.ToLower(strings.TrimSpace(item)))
		switch {
		case style == narrator:
			who = append(who, string(User), string(Universe))
		case !slices.Contains(styles, style):
			who = append(who, item)
		case !slices.Contains(named, style):
			named = append(named, style)
		}
	}
	return who, named
}
