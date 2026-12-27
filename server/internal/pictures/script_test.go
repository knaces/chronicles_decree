package pictures

import (
	"strings"
	"testing"

	"chronicles-decree/server/internal/media"
)

func TestTags(t *testing.T) {
	galleries := []Gallery{
		{Kind: "universe", ID: "u", Assets: []media.Asset{asset("h1", "harbor", "night"), asset("h2", "Harbor", "day", "generated"), asset("x")}},
		{Kind: "character", ID: "m", Name: "Mara Vale", Character: true, Assets: []media.Asset{
			asset("m1", "expression:Joy", "outfit:red_coat"), asset("m2", "expression:joy", "winter"), asset("m3", "expression:anger")}},
	}
	for _, tc := range []struct{ search, kind, want string }{
		{"", "", "harbor|night|day|Joy|outfit:red coat|winter|anger"},
		{"harbor", "", "night|day"},
		{"Mara", "", "Joy|outfit:red coat|winter|anger"},
		{"Mara", "expression", "Joy|anger"},
		{"mara, winter", "expression:", "joy"},
		{"", "outfit", "outfit:red coat"},
		{"nobody", "", ""},
	} {
		got := Tags(galleries, tc.search, tc.kind)
		if strings.Join(got, "|") != tc.want {
			t.Errorf("tags(%q, %q) = %q, want %q", tc.search, tc.kind, got, tc.want)
		}
		// What the list says can be searched for.
		for _, tag := range got {
			if len(Search(galleries, tag)) == 0 {
				t.Errorf("no picture for %q", tag)
			}
		}
	}
}
