package commands

import (
	"slices"
	"testing"
)

func TestParseScene(t *testing.T) {
	for text, want := range map[string]SceneCommand{
		"":                         {},
		"new":                      {New: true},
		"[The Old Tavern, night.]": {Tags: []string{"The Old Tavern", "night"}},
		"New York, rain new":       {Tags: []string{"New York", "rain"}, New: true},
		"null":                     {},
	} {
		if got := parseScene(text); got.New != want.New || !slices.Equal(got.Tags, want.Tags) {
			t.Errorf("%q = %+v", text, got)
		}
	}
}
