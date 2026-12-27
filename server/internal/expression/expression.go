// Package expression picks the gallery picture that shows a reply's feeling.
//
// A gallery picture tagged "expression:<name>" is a feeling its owner can show.
// The owner of a reply is its party member's character sheet, or the universe
// card. A reply stores only the feeling's name; the picture is looked up when
// it is shown, so a changed gallery changes old turns too.
package expression

import (
	"regexp"
	"strings"
	"unicode"

	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/pictures"
)

// TagPrefix marks a gallery tag as a feeling.
const TagPrefix = pictures.FeelingPrefix

// Modes of choosing a feeling. The /expression command works in all of them.
const (
	ModeAuto     = "auto"     // the model chooses; keywords when it did not
	ModeModel    = "model"    // the model chooses
	ModeKeywords = "keywords" // keywords choose
	ModeOff      = "off"
)

// ValidMode reports a known mode.
func ValidMode(mode string) bool {
	switch mode {
	case ModeAuto, ModeModel, ModeKeywords, ModeOff:
		return true
	}
	return false
}

// Settings are the effective settings of one chat.
type Settings struct {
	Mode string
	// Random shows any of several pictures of one feeling, not the first.
	Random   bool
	Keywords map[string][]string
}

// Prompts reports whether the model is told about the feelings.
func (s Settings) Prompts() bool { return s.Mode == ModeAuto || s.Mode == ModeModel }

func (s Settings) detects() bool { return s.Mode == ModeAuto || s.Mode == ModeKeywords }

// Picture is one gallery picture of a feeling.
type Picture struct {
	Name    string `json:"name"`
	MediaID string `json:"media_id"`
}

var nameRe = regexp.MustCompile(`^[\p{L}\p{N}][\p{L}\p{N}_-]{0,39}$`)

// Name normalizes a feeling's name: lowercase, spaces as "_". It returns ""
// for text that is not a name.
func Name(raw string) string {
	name := strings.Join(strings.Fields(strings.ToLower(strings.Trim(strings.TrimSpace(raw), `."'`))), "_")
	if !nameRe.MatchString(name) {
		return ""
	}
	return name
}

// Pictures lists the feelings in a gallery, in gallery order.
func Pictures(assets []media.Asset) []Picture {
	out := []Picture{}
	for _, asset := range assets {
		for _, tag := range asset.Tags {
			if len(tag) < len(TagPrefix) || !strings.EqualFold(tag[:len(TagPrefix)], TagPrefix) {
				continue
			}
			if name := Name(tag[len(TagPrefix):]); name != "" {
				out = append(out, Picture{Name: name, MediaID: asset.ID})
			}
		}
	}
	return out
}

// Names returns the distinct names in order.
func Names(pictures []Picture) []string {
	var out []string
	seen := map[string]bool{}
	for _, picture := range pictures {
		if !seen[picture.Name] {
			seen[picture.Name] = true
			out = append(out, picture.Name)
		}
	}
	return out
}

// Detect returns the feeling whose keywords occur most often in text, the one
// named last when two tie, or "". A feeling's own name is a keyword; one that
// ends in "*" matches the start of a word.
func Detect(text string, names []string, keywords map[string][]string) string {
	lower := strings.ToLower(text)
	padded := " " + strings.Join(words(lower), " ") + " "
	best, bestCount, bestAt := "", 0, -1
	for _, name := range names {
		count, last := 0, -1
		for _, keyword := range append([]string{strings.ReplaceAll(name, "_", " ")}, keywords[name]...) {
			keyword = strings.ToLower(strings.TrimSpace(keyword))
			prefix := strings.HasSuffix(keyword, "*")
			keyword = strings.TrimSuffix(keyword, "*")
			in, find := padded, " "+strings.Join(words(keyword), " ")
			switch {
			case strings.TrimSpace(find) == "":
				continue
			case strings.ContainsFunc(keyword, unspaced):
				in, find = lower, keyword
			case !prefix:
				find += " "
			}
			for at := 0; ; {
				i := strings.Index(in[at:], find)
				if i < 0 {
					break
				}
				count++
				last = max(last, at+i)
				at += i + len(find) - 1
				if len(find) == 1 {
					at++
				}
			}
		}
		if count > bestCount || (count == bestCount && count > 0 && last > bestAt) {
			best, bestCount, bestAt = name, count, last
		}
	}
	return best
}

func words(text string) []string {
	return strings.FieldsFunc(text, func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsNumber(r) && !unicode.IsMark(r)
	})
}

// unspaced reports scripts written without spaces between words.
func unspaced(r rune) bool {
	return unicode.In(r, unicode.Han, unicode.Hiragana, unicode.Katakana, unicode.Thai, unicode.Lao, unicode.Khmer, unicode.Myanmar)
}
