package pictures

import (
	"slices"
	"strings"

	"chronicles-decree/server/internal/lore"
)

func wordSet(text string) map[string]bool {
	out := map[string]bool{}
	for _, word := range strings.Fields(text) {
		out[word] = true
	}
	return out
}

// Stories name one place in many ways. These words tell nothing about which
// place it is, so they never keep two names apart.
var fillers = wordSet(`old new small large big little tiny huge vast tall narrow wide dark dim dimly lit bright
	brightly warm cold cozy cosy quiet silent busy crowded bustling lively noisy empty deserted dusty dirty clean
	smoky shabby worn ancient grand familiar same inside outside interior exterior corner back front middle center
	centre edge side near next beside behind under above around within among along across just still now again
	area place spot location scene somewhere early late very local nearby main`)

// moments say when it is, not where. A picture with the same one is preferred.
var moments = wordSet(`day daytime morning dawn sunrise noon midday afternoon evening dusk sunset twilight night
	nighttime midnight rain raining rainy snow snowing snowy storm stormy thunderstorm fog foggy mist misty sunny
	cloudy winter summer autumn`)

// placeWords splits a description into the words that name the place and those
// that say when it is. One of fillers alone still names something.
func placeWords(text string) (where, when []string) {
	terms := lore.SearchTerms(strings.ReplaceAll(text, "_", " "))
	for _, term := range terms {
		switch {
		case moments[term]:
			when = append(when, term)
		case !fillers[term] && !slices.Contains(where, term):
			where = append(where, term)
		}
	}
	if len(where) == 0 {
		return terms, nil
	}
	return where, when
}

// samePlace reports whether two names mean one place: most of their words are
// the same or nearly so.
func samePlace(a, b []string) bool {
	return len(a) > 0 && len(b) > 0 && float64(lore.SharedTerms(a, b)+lore.SharedTerms(b, a)) >= 0.75*float64(len(a)+len(b))
}

// View is a picture of a place, with the text to store for it.
type View struct {
	Picture
	Ref string
}

// FindPlace finds the pictures of a place among those of the card itself and of
// the chat, however the place is worded: those that fit best, and how many there
// are in all. The words after the first comma, and the time of day or weather,
// only choose between several pictures of it. Of equal ones the newest of the
// chat is first.
func FindPlace(galleries []Gallery, text string) (best []View, total int) {
	name, extra, _ := strings.Cut(text, ",")
	where, when := placeWords(name)
	moreWhere, moreWhen := placeWords(extra)
	when = append(append(when, moreWhere...), moreWhen...)
	most := -1
	for _, gallery := range galleries {
		if gallery.Character {
			continue
		}
		for _, asset := range gallery.Assets {
			var tags []string
			found := false
			for _, tag := range asset.Tags {
				if strings.HasPrefix(strings.ToLower(tag), FeelingPrefix) {
					continue
				}
				tagWhere, tagWhen := placeWords(tag)
				found = found || samePlace(where, tagWhere)
				tags = append(append(tags, tagWhere...), tagWhen...)
			}
			if !found {
				continue
			}
			total++
			view := View{Picture: Picture{EntityKind: gallery.Kind, EntityID: gallery.ID, MediaID: asset.ID}, Ref: ref(gallery, asset)}
			switch score := lore.SharedTerms(when, tags); {
			case score > most:
				most, best = score, []View{view}
			case score == most && gallery.Kind == KindChat:
				best = append([]View{view}, best...)
			case score == most:
				best = append(best, view)
			}
		}
	}
	return best, total
}

// SamePlace reports whether two descriptions name one place.
func SamePlace(a, b string) bool {
	a, _, _ = strings.Cut(a, ",")
	b, _, _ = strings.Cut(b, ",")
	whereA, _ := placeWords(a)
	whereB, _ := placeWords(b)
	return samePlace(whereA, whereB)
}
