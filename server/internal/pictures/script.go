package pictures

import (
	"slices"
	"strings"

	"chronicles-decree/server/internal/script"
)

// InScript lets expressions search the galleries that load returns.
func InScript(env script.Env, load func() ([]Gallery, error)) script.Env {
	env.Pictures = func(search string) ([]string, error) {
		galleries, err := load()
		return Search(galleries, search), err
	}
	env.Tags = func(search, kind string) ([]string, error) {
		galleries, err := load()
		return Tags(galleries, search, kind), err
	}
	return env
}

// madeTag marks a generated picture and says nothing about what it shows.
const madeTag = "generated"

// Tags lists every tag of the pictures that fit a search, or of all pictures
// without one, once each and in gallery order, in the form a search takes. The
// words of the search are left out. A kind narrows it to tags with that mark,
// such as "expression" for "expression:joy".
func Tags(galleries []Gallery, text, kind string) []string {
	out := []string{}
	words := newSearch(text)
	seen := map[string]bool{madeTag: true}
	for _, word := range words {
		seen[Tag(word)] = true
	}
	mark := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(kind), ":")) + ":"
	for _, gallery := range galleries {
		for _, asset := range gallery.Assets {
			one := Gallery{Kind: gallery.Kind, Name: gallery.Name, Character: gallery.Character, Assets: gallery.Assets[:0:0]}
			one.Assets = append(one.Assets, asset)
			if len(words) > 0 && len(words.in([]Gallery{one})) == 0 {
				continue
			}
			for _, tag := range asset.Tags {
				if mark != ":" && !strings.HasPrefix(strings.ToLower(tag), mark) {
					continue
				}
				name := strings.TrimSpace(tag)
				if at := len(FeelingPrefix); len(name) > at && strings.EqualFold(name[:at], FeelingPrefix) {
					name = name[at:]
				}
				if key := Tag(name); key != "" && !seen[key] {
					seen[key] = true
					out = append(out, strings.Join(strings.FieldsFunc(name, func(r rune) bool { return r == '_' || r == ' ' || r == ',' }), " "))
				}
			}
		}
	}
	return slices.Clip(out)
}
