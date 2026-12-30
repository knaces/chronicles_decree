package pictures

import (
	"testing"

	"chronicles-decree/server/internal/media"
)

// sameScenes and otherScenes are how a story words one place and two places.
var sameScenes = [][2]string{
	{"The Rusty Anchor tavern", "rusty anchor"},
	{"the old tavern", "Tavern, late at night"},
	{"a dimly lit corner of the tavern", "tavern"},
	{"The Harbour", "harbor"},
	{"castle gardens", "The garden of the castle"},
	{"abandoned chapel", "the abandoned chapel in the rain"},
	{"Mara's kitchen", "kitchen of Mara"},
	{"forest clearing", "a quiet clearing in the forest"},
	{"throne room", "The Throne Room, evening"},
	{"market square", "the crowded market square"},
	{"The library", "Inside the library"},
	{"rooftop terrace", "Rooftop terrace at sunset"},
}

var otherScenes = [][2]string{
	{"tavern", "tavern cellar"},
	{"castle kitchen", "castle"},
	{"forest clearing", "forest road"},
	{"throne room", "guest room"},
	{"harbor", "harbor market"},
	{"library", "laboratory"},
	{"market square", "town square"},
	{"Mara's bedroom", "Mara's kitchen"},
	{"mountain pass", "mountain village"},
	{"north gate", "south gate"},
	{"ship deck", "ship cabin"},
	{"beach", "bench in the park"},
}

func TestSamePlace(t *testing.T) {
	for _, names := range sameScenes {
		if !SamePlace(names[0], names[1]) {
			t.Errorf("%q and %q are one place", names[0], names[1])
		}
	}
	for _, names := range otherScenes {
		if SamePlace(names[0], names[1]) {
			t.Errorf("%q and %q are two places", names[0], names[1])
		}
	}
}

func TestFindPlace(t *testing.T) {
	galleries := []Gallery{
		{Kind: "universe", ID: "u", Assets: []media.Asset{
			{ID: "a", ShortID: "tavern-1", Tags: []string{"Tavern", "day"}},
			{ID: "b", ShortID: "tavern-2", Tags: []string{"tavern", "night"}},
			{ID: "e", ShortID: "joy-1", Tags: []string{"expression:cellar"}},
		}},
		{Kind: "character", ID: "m", Name: "Mara", Character: true, Assets: []media.Asset{{ID: "m", ShortID: "bath-1", Tags: []string{"bath"}}}},
		ChatGallery([]media.Asset{
			{ID: "c", ShortID: "harbor-1", Tags: []string{"harbor"}},
			{ID: "d", ShortID: "harbor-2", Tags: []string{"harbor"}},
		}),
	}
	if best, total := FindPlace(galleries, "tavern, night"); len(best) != 1 || total != 2 {
		t.Errorf("tavern at night: %d fit best of %d, want 1 of 2", len(best), total)
	}
	for text, want := range map[string]string{
		"the old tavern at night": "tavern-2",
		"tavern, day":             "tavern-1",
		"Tavern, snow":            "tavern-1",
		"The harbour in the fog":  "chat, harbor-2",
		"cellar":                  "",
		"bath":                    "",
		"":                        "",
	} {
		best, _ := FindPlace(galleries, text)
		got := ""
		if len(best) > 0 {
			got = best[0].Ref
		}
		if got != want {
			t.Errorf("%q = %q, want %q", text, got, want)
		}
	}
}
