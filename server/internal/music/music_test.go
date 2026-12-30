package music

import (
	"slices"
	"testing"

	"chronicles-decree/server/internal/media"
)

func TestFind(t *testing.T) {
	track := func(id string, tags ...string) Track {
		return TrackOf(media.Asset{ID: id, ShortID: id + "-1", Tags: tags, MIME: "audio/mpeg"})
	}
	card := []Track{track("inn", "mood:calm", "tavern"), track("fight", "Mood: Battle")}
	own := []Track{track("rain", "mood:calm", "category:Horror"), track("low", "mood:very sad", "tavern"), track("mist", "mood:calm")}
	for play, want := range map[string][]string{
		"calm":             {"inn"}, // the card's come first
		"CALM":             {"inn"},
		"battle":           {"fight"},
		"very_sad":         {"low"},
		"very sad, x":      {"low"}, // the first word alone, when no track has both
		"calm, tavern":     {"inn"},
		"tavern, very sad": {"low"},
		"rain-1":           {"rain"},
		"mist":             {"mist"},
		"horror":           nil, // a category is not a mood
		"dread":            nil,
		" , ":              nil,
	} {
		var got []string
		for _, found := range Find([][]Track{card, own}, play) {
			got = append(got, found.ID)
		}
		if !slices.Equal(got, want) {
			t.Errorf("Find(%q) = %v, want %v", play, got, want)
		}
	}
	if got := Find([][]Track{nil, own}, "calm"); len(got) != 2 {
		t.Errorf("tracks of one mood = %v, want both", got)
	}
	if got := inCategories(slices.Clone(own), []string{"horror"}); len(got) != 1 || got[0].ID != "rain" {
		t.Errorf("in the category = %v", got)
	}
	if got := inCategories(own, nil); len(got) != 3 {
		t.Errorf("without a category = %v", got)
	}
}
