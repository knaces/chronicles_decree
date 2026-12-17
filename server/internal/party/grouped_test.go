package party

import (
	"reflect"
	"testing"
)

func TestMapGroupSections(t *testing.T) {
	members := []Member{
		{ID: "1", Name: "Alice"},
		{ID: "2", Name: "Bob"},
		{ID: "3", Name: "alice"},
	}
	sections := []GroupSection{
		{Name: " alice ", Text: "Hi there"},
		{Name: "Alice", Text: "   \t"},
		{Name: "", Text: ""},
		{Name: "Bob", Text: "Hello"},
		{Name: "Stranger", Text: "Yo"},
		{Name: "", Text: "Orphan text"},
		{Name: "Bob", Text: "Second"},
		{Name: "ALICE", Text: "Again"},
	}
	matched, unmatched := MapGroupSections(members, sections)
	// Duplicate sections mapping to the same member merge in original order
	// joined with "\n\n"; case-insensitive trimmed first display-name match
	// stays member 1 ("Alice") rather than member 3 ("alice").
	wantMatched := []MemberSection{
		{MemberID: "1", Name: "Alice", Text: "Hi there\n\nAgain"},
		{MemberID: "2", Name: "Bob", Text: "Hello\n\nSecond"},
	}
	if !reflect.DeepEqual(matched, wantMatched) {
		t.Fatalf("matched = %+v\nwant = %+v", matched, wantMatched)
	}
	wantUnmatched := []GroupSection{
		{Name: "Stranger", Text: "Yo"},
		{Name: "", Text: "Orphan text"},
	}
	if !reflect.DeepEqual(unmatched, wantUnmatched) {
		t.Fatalf("unmatched = %+v\nwant = %+v", unmatched, wantUnmatched)
	}

	emptyMatched, emptyUnmatched := MapGroupSections(members, nil)
	if emptyMatched == nil || len(emptyMatched) != 0 {
		t.Fatalf("empty matched = %#v", emptyMatched)
	}
	if emptyUnmatched == nil || len(emptyUnmatched) != 0 {
		t.Fatalf("empty unmatched = %#v", emptyUnmatched)
	}
}
