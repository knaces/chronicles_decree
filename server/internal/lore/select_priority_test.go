package lore

import (
	"strings"
	"testing"
)

func priorityEntry(home string, id string, priority int) Entry {
	return Entry{Home: home, ID: id, Name: id, Enabled: true, Priority: priority,
		Description: strings.Repeat("x", 100)}
}

// When space is short, priority alone decides which regular entries get in,
// whatever book they are in; the block still renders book by book.
func TestSelectPicksByPriorityAcrossBooks(t *testing.T) {
	entries := []Entry{
		priorityEntry(HomeChat, "chat-low", 200),
		priorityEntry(HomeUniverse, "book-high", 10),
		priorityEntry(HomeChat, "chat-high", 20),
	}
	forced := priorityEntry(HomeUniverse, "forced", 900)
	forced.IgnoreBudget = true
	want := []Entry{entries[1], entries[2]}
	got := Select(SelectionInput{
		Budget: BudgetConfig{MCW: 10000, Tokens: runeCount(RenderBaked(want))},
		Baked:  append(entries, forced),
	})
	var names []string
	for _, e := range got.Baked {
		names = append(names, e.Name)
	}
	if s := strings.Join(names, ","); s != "chat-high,book-high,forced" {
		t.Fatalf("baked = %s, want chat-high,book-high,forced (grouped by book)", s)
	}
	if len(got.Dropped) != 1 || got.Dropped[0] != "chat-low" {
		t.Fatalf("dropped = %v, want [chat-low]", got.Dropped)
	}
}
