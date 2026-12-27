package party

import (
	"fmt"
	"testing"

	"chronicles-decree/server/internal/chat"
)

func says(member, text string) chat.Row {
	role := "assistant"
	if member == "" {
		role = "user"
	}
	return chat.Row{Role: role, MemberID: member, Text: text}
}

func withIDs(rows ...chat.Row) []chat.Row {
	for i := range rows {
		rows[i].ID = fmt.Sprintf("r%d", i)
	}
	return rows
}

func TestPickNext(t *testing.T) {
	trio := []speaker{{"a", "Alice Reed"}, {"b", "Bob"}, {"c", "Cara"}}
	for _, tc := range []struct {
		name   string
		roster []speaker
		rows   []chat.Row
		passed map[string]string
		want   string
	}{
		{"nobody spoke yet: roster order", trio, withIDs(says("", "Hello all")), nil, "a"},
		{"the user names one", trio, withIDs(says("", "Cara?")), nil, "c"},
		{"the user types without capitals", trio, withIDs(says("", "what do you think, bob")), nil, "b"},
		{"both the user named get their turn", trio,
			withIDs(says("a", "Hi"), says("", "Bob, Cara, where were you?"), says("b", "Alice knows.")), nil, "c"},
		{"named by the newest message", trio, withIDs(says("", "Hello"), says("a", "Cara, you start.")), nil, "c"},
		{"else whoever waited longest", trio,
			withIDs(says("b", "One"), says("c", "Two"), says("a", "Three")), nil, "b"},
		{"the author's own name is no turn", trio, withIDs(says("a", "I am Alice.")), nil, "b"},
		{"the user may call the last speaker again", trio, withIDs(says("a", "Hm."), says("", "Go on, Alice")), nil, "a"},
		{"a pair cannot shut out the third", trio,
			withIDs(says("c", "x"), says("a", "Bob?"), says("b", "Alice!"), says("a", "Bob?"), says("b", "Alice!")), nil, "c"},
		{"a pass counts as a turn", trio,
			withIDs(says("c", "x"), says("a", "Bob?"), says("b", "Alice!"), says("a", "Bob?"), says("b", "Alice!")), map[string]string{"c": "r4"}, "a"},
		{"everyone passed", trio, withIDs(says("a", "Well.")), map[string]string{"b": "r0", "c": "r0"}, ""},
		{"one member answers once", trio[:1], withIDs(says("", "Hi"), says("a", "Hi")), nil, ""},
		{"no members", nil, withIDs(says("", "Hi")), nil, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := pickNext(tc.rows, tc.roster, tc.passed); got != tc.want {
				t.Fatalf("next = %q, want %q", got, tc.want)
			}
		})
	}
}
