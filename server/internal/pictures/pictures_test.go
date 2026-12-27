package pictures

import (
	"strings"
	"testing"

	"chronicles-decree/server/internal/media"
)

func asset(id string, tags ...string) media.Asset { return media.Asset{ID: id, Tags: tags} }

func TestStoredIDs(t *testing.T) {
	joy := func(id string) []media.Asset { return []media.Asset{{ID: id, ShortID: "joy-1", Tags: []string{"joy"}}} }
	galleries := []Gallery{
		{Assets: joy("card")}, {Name: "Mara, the Keeper", Character: true, Assets: joy("mara")}, {Name: "Tom", Character: true, Assets: joy("tom")},
	}
	refs := Search(galleries, "joy")
	if strings.Join(refs, "|") != "joy-1|Mara the Keeper, joy-1|Tom, joy-1" {
		t.Errorf("refs = %q", refs)
	}
	for i, want := range []string{"card", "mara", "tom"} {
		// The entry does not matter for a stored id.
		if got, _ := Find(galleries, "Tom", refs[i]); got.MediaID != want {
			t.Errorf("%s = %s, want %s", refs[i], got.MediaID, want)
		}
	}
}

func TestFind(t *testing.T) {
	galleries := []Gallery{
		{Kind: "universe", ID: "u", Name: "The Road", Assets: []media.Asset{asset("inn", "Old Mill"), asset("inn2", "old mill", "winter"), asset("card", "joy")}},
		{Kind: "character", ID: "ada", Name: "Ada Lovelace", Character: true, Assets: []media.Asset{asset("a1", "generated", "expression:joy"), asset("a2", "sad")}},
		{Kind: "universe", ID: "u.mira", Name: "Mira", Character: true, Assets: []media.Asset{asset("m1", "calm")}},
		{Kind: "universe", ID: "u.ada", Name: "Ada Lovelace", Character: true, Assets: []media.Asset{asset("a3", "sad", "asleep")}},
	}
	for _, tc := range []struct{ entry, name, want string }{
		{"Ada Lovelace", "joy", "a1"},
		{"Ada", "Joy", "a1"},            // the first name is enough, though two galleries have it
		{"Ada", "expression:sad", "a2"}, // the party's copy comes first
		{"Ada", "asleep", "a3"},
		{"Ada", "old_mill", "inn"}, // the card's own pictures serve everyone
		{"Ada", "calm", ""},        // not somebody else's face
		{"Mira", "joy", "card"},
		{"now", "calm", "m1"}, // an entry that is no character may use all
		{"Ada", "m1", "m1"},   // an id is exact
		{"now", "nothing", ""},
		{"Ada", "mira, calm", "m1"}, // unless the name is given
		{"now", "Lovelace, sad", "a2"},
		{"now", "Ada, calm", ""}, // every word must fit
		{"now", " ", ""},
	} {
		got, ok := Find(galleries, tc.entry, tc.name)
		if got.MediaID != tc.want || ok != (tc.want != "") {
			t.Errorf("%s/%s = %q, want %q", tc.entry, tc.name, got.MediaID, tc.want)
		}
	}
	for text, want := range map[string]string{
		"old mill": "inn inn2", "winter, Old Mill": "inn2", "ada, sad": "a2 a3", "m1": "m1", "m1, joy": "", ",": "", "": "",
	} {
		if got := strings.Join(Search(galleries, text), " "); got != want {
			t.Errorf("search %q = %q, want %q", text, got, want)
		}
	}
}
