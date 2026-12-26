package lore

import (
	"reflect"
	"testing"
)

func TestNamesIn(t *testing.T) {
	names := []string{"Ada Lovelace", "Mira Vale", "Tom Vale", "Don Quixote", "Winnie-the-Pooh", "Rose", "美咲"}
	for text, want := range map[string][]string{
		"Ada's desk, evening light":     {"Ada Lovelace"},
		"Adam at the Vale, rose petals": nil,
		"Tom Vale waves":                {"Tom Vale"},
		"Don walks, Pooh hums":          {"Winnie-the-Pooh"},
		"Rose and Quixote ride":         {"Don Quixote", "Rose"},
		"夜の美咲が歩く":                       {"美咲"},
	} {
		var got []string
		for i, named := range NamesIn(text, names) {
			if named {
				got = append(got, names[i])
			}
		}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("%q names %v, want %v", text, got, want)
		}
	}
}
