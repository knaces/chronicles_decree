package modelinfo

import (
	"math"
	"testing"
)

func TestListedPricesGoBeforeTheCatalogAndAreDueDaily(t *testing.T) {
	in, out := 5e-6, 6e-6
	catalog := Entry{InputCostPerToken: &in, OutputCostPerToken: &out}
	entry, ok := Listed{Input: 1, CacheRead: 0.1}.Priced(catalog, true)
	if cost, priced := entry.Cost(1_000_000, 1_000_000, 500_000, 0, false); !ok || !priced || math.Abs(cost-(0.5+0.05+6)) > 1e-9 {
		t.Fatalf("cost = %v %v", cost, priced)
	}
	if _, ok := (Listed{}).Priced(Entry{}, false); ok {
		t.Fatal("priced with nothing listed")
	}
	if _, ok := (Listed{Input: 1, Output: 2}).Priced(Entry{}, false); !ok || in != 5e-6 {
		t.Fatal("a listed price alone must price, and leave the catalog's as it was")
	}
	s := New(t.TempDir(), nil, nil)
	if !s.ListedDue("api") || s.ListedDue("api") {
		t.Fatal("a missing list is due once")
	}
	s.RememberListed("other", map[string]Listed{})
	if s.ListedDue("other") {
		t.Fatal("a list just read is not due")
	}
}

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
