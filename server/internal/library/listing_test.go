package library

import (
	"net/url"
	"slices"
	"testing"
)

func TestApplyList(t *testing.T) {
	items := []ListKey{
		{ID: "1", Name: "beta", Tags: []string{"Sci"}, Created: 2},
		{ID: "2", Name: "Alpha", Created: 3},
		{ID: "3", Name: "gamma", Tags: []string{"sci", "x"}, Created: 1},
	}
	self := func(k ListKey) ListKey { return k }
	ids := func(q string, favorites map[string]bool) string {
		v, _ := url.ParseQuery(q)
		parsed, err := ParseListQuery(v)
		if err != nil {
			t.Fatal(err)
		}
		out, _ := ApplyList(items, parsed, favorites, self)
		s := ""
		for _, k := range out {
			s += k.ID
		}
		return s
	}
	fav := map[string]bool{"3": true}
	for q, want := range map[string]string{
		"": "123", "sort=name": "213", "sort=created&order=desc": "213", "sort=favorite": "321",
		"tag=sci": "13", "tag=sci&tag=x": "3", "favorite=true": "3",
	} {
		if got := ids(q, fav); got != want {
			t.Errorf("%q = %s, want %s", q, got, want)
		}
	}
	if _, got := ApplyList(items, ListQuery{}, fav, self); !slices.Equal(got, []string{"3"}) {
		t.Errorf("favorite ids = %v", got)
	}
	if _, err := ParseListQuery(url.Values{"sort": {"size"}}); err == nil {
		t.Error("unknown sort accepted")
	}
}
