// Package pictures finds a gallery picture by what a card or a model calls it:
// its id, or one of its tags.
package pictures

import (
	"slices"
	"strings"

	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/media"
)

// FeelingPrefix marks a tag as a feeling that a character shows
// (server/docs/expressions.md).
const FeelingPrefix = "expression:"

// KindChat is the kind of the pictures made in the chat itself. They answer to
// the word "chat" as a character's do to their name.
const KindChat = "chat"

// ChatGallery holds the pictures of a chat.
func ChatGallery(assets []media.Asset) Gallery {
	return Gallery{Kind: KindChat, Name: KindChat, Assets: assets}
}

func (g Gallery) named() bool { return g.Character || g.Kind == KindChat }

// Gallery holds the pictures of the universe card, one character, or the chat.
type Gallery struct {
	Kind string
	ID   string
	Name string
	// Character is false for the gallery of the card itself and for the chat's own
	// pictures.
	Character bool
	Assets    []media.Asset
}

// Picture is where a picture is served from.
type Picture struct {
	EntityKind string `json:"entity_kind"`
	EntityID   string `json:"entity_id"`
	MediaID    string `json:"media_id"`
}

// Tag is the form in which two tags are compared: case, "_" for a space, and
// the mark of a feeling make no difference.
func Tag(raw string) string {
	tag := strings.ToLower(strings.TrimSpace(raw))
	tag = strings.TrimPrefix(tag, FeelingPrefix)
	return strings.Join(strings.FieldsFunc(tag, func(r rune) bool { return r == ' ' || r == '_' || r == ',' }), "_")
}

// A search is one or more words with commas between them, and a picture fits
// when it has them all. A word is a tag, the picture's id, or the name of the
// character whose picture it is.
type search []string

func newSearch(text string) search {
	var out search
	for word := range strings.SplitSeq(text, ",") {
		if Tag(word) != "" {
			out = append(out, strings.TrimSpace(word))
		}
	}
	return out
}

type fit struct {
	Picture
	ref   string
	id    bool // a word is the picture's id
	owner bool // a word is the character's name, or "chat"
}

func (s search) in(galleries []Gallery) []fit {
	var out []fit
	for _, gallery := range galleries {
		for _, asset := range gallery.Assets {
			found := fit{Picture: Picture{EntityKind: gallery.Kind, EntityID: gallery.ID, MediaID: asset.ID}, ref: ref(gallery, asset)}
			if len(s) > 0 && !slices.ContainsFunc(s, func(word string) bool {
				switch {
				case word == asset.ID || asset.ShortID != "" && strings.EqualFold(word, asset.ShortID):
					found.id = true
				case gallery.named() && isName(gallery.Name, word):
					found.owner = true
				default:
					return !slices.ContainsFunc(asset.Tags, func(tag string) bool { return Tag(tag) == Tag(word) })
				}
				return false
			}) {
				out = append(out, found)
			}
		}
	}
	return out
}

// isName reports whether word is a character's name or one word of it.
func isName(name, word string) bool {
	return Tag(name) == Tag(word) || slices.ContainsFunc(strings.Fields(name), func(part string) bool { return Tag(part) == Tag(word) })
}

// ref is the text by which a picture is stored: its short id, and for a
// character's picture the name before it, since two characters can each have a
// "joy-1". It is a search of its own that fits only this picture.
func ref(gallery Gallery, asset media.Asset) string {
	switch {
	case asset.ShortID == "":
		return asset.ID
	case gallery.named():
		return strings.Join(strings.Fields(strings.ReplaceAll(gallery.Name, ",", " ")), " ") + ", " + asset.ShortID
	}
	return asset.ShortID
}

// Search lists the pictures that fit, in gallery order, each as the text to
// store for it. An id comes before a tag that reads the same.
func Search(galleries []Gallery, text string) []string {
	fits := newSearch(text).in(galleries)
	if slices.ContainsFunc(fits, func(f fit) bool { return f.id }) {
		fits = slices.DeleteFunc(fits, func(f fit) bool { return !f.id })
	}
	out := make([]string, len(fits))
	for i, found := range fits {
		out[i] = found.ref
	}
	return out
}

// Find looks up what one entry stores: the first picture that fits. An id, or a
// character's name among the words, reaches every gallery. Tags alone are looked
// for in the gallery of the character the entry is named after, then in the
// card's own; an entry that is no character may use all of them.
func Find(galleries []Gallery, entry, text string) (Picture, bool) {
	found, _, ok := FindRef(galleries, entry, text)
	return found, ok
}

// FindRef is Find with the text to store for the picture.
func FindRef(galleries []Gallery, entry, text string) (Picture, string, bool) {
	words := newSearch(text)
	all := words.in(galleries)
	for _, fits := range [][]fit{
		slices.DeleteFunc(slices.Clone(all), func(f fit) bool { return !f.id }),
		words.in(forEntry(galleries, entry)),
		slices.DeleteFunc(all, func(f fit) bool { return !f.owner }),
	} {
		if len(fits) > 0 {
			return fits[0].Picture, fits[0].ref, true
		}
	}
	return Picture{}, "", false
}

// Owner is the gallery of the character an entry is named after, by the whole
// name or one word of it. It is -1 for an entry that is no character.
func Owner(galleries []Gallery, entry string) int {
	var names []string
	for _, gallery := range galleries {
		if gallery.Character && !slices.Contains(names, gallery.Name) {
			names = append(names, gallery.Name)
		}
	}
	at := slices.IndexFunc(names, func(name string) bool {
		return strings.EqualFold(strings.TrimSpace(name), strings.TrimSpace(entry))
	})
	if at < 0 {
		at = slices.Index(lore.NamesIn(entry, names), true)
	}
	if at < 0 {
		return -1
	}
	return slices.IndexFunc(galleries, func(g Gallery) bool { return g.Character && g.Name == names[at] })
}

// forEntry narrows the galleries to those of the entry's character and the
// card's own.
func forEntry(galleries []Gallery, entry string) []Gallery {
	owner := Owner(galleries, entry)
	if owner < 0 {
		return galleries
	}
	var own, card []Gallery
	for _, gallery := range galleries {
		switch {
		case !gallery.Character:
			card = append(card, gallery)
		case gallery.Name == galleries[owner].Name:
			own = append(own, gallery)
		}
	}
	return append(own, card...)
}
