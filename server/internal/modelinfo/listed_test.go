package modelinfo

import "testing"

func TestListedIsKeptAndForgotten(t *testing.T) {
	dir := t.TempDir()
	takes := true
	New(dir, nil, nil).RememberListed("api", map[string]Listed{"m": {PDF: &takes, MaxOutput: 8}})
	again := New(dir, nil, nil)
	if got := again.Listed("api", "m"); got.PDF == nil || !*got.PDF || got.MaxOutput != 8 {
		t.Fatalf("listed = %+v", got)
	}
	again.RememberListed("api", nil)
	if got := New(dir, nil, nil).Listed("api", "m"); got.PDF != nil {
		t.Fatalf("forgotten = %+v", got)
	}
}
