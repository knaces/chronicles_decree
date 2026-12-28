package lore

import (
	"encoding/json"
	"reflect"
	"testing"
)

func TestSameEntries(t *testing.T) {
	entry := func(id, key, text string) Named {
		raw, _ := json.Marshal(Spec{Description: text})
		return Named{ID: id, Key: key, Spec: raw}
	}
	before := []Named{entry("a", "Reef", "Sharp."), entry("b", "Inn", "Warm."), entry("c", "Mill", "Closed.")}
	for name, tc := range map[string]struct {
		after []Named
		want  []string
	}{
		"by id":                        {[]Named{entry("b", "Reef", "x"), entry("a", "Inn", "y")}, []string{"b", "a"}},
		"by name without ids":          {[]Named{entry("", "Inn", "New text."), entry("", "Reef", "Sharp.")}, []string{"b", "a"}},
		"new name, same text":          {[]Named{entry("", "Tavern", "Warm.")}, []string{"b"}},
		"an id of another list":        {[]Named{entry("z", "Tavern", "Warm.")}, []string{"b"}},
		"a file with the first name":   {[]Named{entry("", "a", "New.")}, []string{"a"}},
		"new name and new text":        {[]Named{entry("", "Tavern", "Cold.")}, []string{""}},
		"the text twice":               {[]Named{entry("", "Tavern", "Warm."), entry("", "Pub", "Warm.")}, []string{"", ""}},
		"a copy beside the entry":      {[]Named{entry("", "Inn", "Warm."), entry("", "Inn 2", "Warm.")}, []string{"b", ""}},
		"an id counts for one of them": {[]Named{entry("b", "Inn", "x"), entry("b", "Inn 2", "y")}, []string{"b", ""}},
	} {
		if got := SameEntries(before, tc.after); !reflect.DeepEqual(got, tc.want) {
			t.Errorf("%s: %q, want %q", name, got, tc.want)
		}
	}
	twins := []Named{entry("a", "One", "Same."), entry("b", "Two", "Same.")}
	if got := SameEntries(twins, []Named{entry("", "Three", "Same.")}); got[0] != "" {
		t.Errorf("a text that two entries had names one: %q", got)
	}
}
