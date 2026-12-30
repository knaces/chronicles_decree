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

// first is who writes next, without chance.
func first(rows []chat.Row, roster []speaker, passed map[string]string, world *Candidate) string {
	line := lineUp(rows, roster, passed, orderWeights{mentions: 1}, world)
	if len(line) == 0 {
		return ""
	}
	return line[0].MemberID + " " + line[0].Reason
}

func TestLineUp(t *testing.T) {
	trio := []speaker{{"a", "Alice Reed"}, {"b", "Bob"}, {"c", "Cara"}}
	pair := withIDs(says("c", "x"), says("a", "Bob?"), says("b", "Alice!"), says("a", "Bob?"), says("b", "Alice!"),
		says("a", "Bob?"), says("b", "Alice!"))
	for _, tc := range []struct {
		name   string
		roster []speaker
		rows   []chat.Row
		passed map[string]string
		want   string
	}{
		{"nobody spoke yet: roster order", trio, withIDs(says("", "Hello all")), nil, "a waited"},
		{"the user names one", trio, withIDs(says("", "Cara?")), nil, "c named_by_user"},
		{"the user types without capitals", trio, withIDs(says("", "what do you think, bob")), nil, "b named_by_user"},
		{"both the user named get their turn", trio,
			withIDs(says("a", "Hi"), says("", "Bob, Cara, where were you?"), says("b", "Alice knows.")), nil, "c named_by_user"},
		{"named by a member", trio, withIDs(says("", "Hello"), says("a", "Cara, you start.")), nil, "c named"},
		{"named twice counts more than once", trio,
			withIDs(says("b", "x"), says("c", "x"), says("a", "Bob, Cara?"), says("a", "Cara?"), says("a", "Cara!")), nil, "c named"},
		{"the user counts more than a member", trio,
			withIDs(says("b", "x"), says("c", "x"), says("a", "Bob?"), says("", "No, Cara.")), nil, "c named_by_user"},
		{"else whoever waited longest", trio,
			withIDs(says("b", "One"), says("c", "Two"), says("a", "Three")), nil, "b waited"},
		{"the author's own name is no reason", trio, withIDs(says("b", "x"), says("c", "x"), says("a", "I am Alice.")), nil, "b waited"},
		{"the user may call the last speaker again", trio, withIDs(says("a", "Hm."), says("", "Go on, Alice")), nil, "a named_by_user"},
		{"a pair cannot shut out the third", trio, pair, nil, "c waited"},
		{"a pass counts as a turn", trio, pair, map[string]string{"c": "r6"}, "a named"},
		{"everyone passed", trio, withIDs(says("a", "Well.")), map[string]string{"b": "r0", "c": "r0"}, ""},
		{"one member answers the user", trio[:1], withIDs(says("a", "Hi"), says("", "Hi")), nil, "a waited"},
		{"one member does not talk to itself", trio[:1], withIDs(says("", "Hi"), says("a", "Hi")), nil, ""},
		{"a reaction of the world to a member is not its turn", trio,
			withIDs(says("a", "x"), says("b", "x"), says("c", "x"), chat.Row{Role: "assistant", Origin: "universe", MemberID: "a"}), nil, "a waited"},
		{"no members", nil, withIDs(says("", "Hi")), nil, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := first(tc.rows, tc.roster, tc.passed, nil); got != tc.want {
				t.Fatalf("next = %q, want %q", got, tc.want)
			}
		})
	}
	unnamed := lineUp(withIDs(says("b", "x"), says("a", "x"), says("", "Alice?")), trio[:2], nil, orderWeights{}, nil)
	if unnamed[0].MemberID != "b" {
		t.Errorf("names count although they are switched off: %+v", unnamed)
	}
}

// A thousand turns: every member's words name some of the others, and chance
// has a say.
func TestLineUpLongRuns(t *testing.T) {
	names := []string{"Alice", "Bob", "Cara", "Dan", "Eve", "Finn", "Greta", "Hugo"}
	for _, tc := range []struct {
		name    string
		members int
		// says is the text of member who at step i.
		says             func(who, i int) string
		variety          float64
		longest, repeats int
		order            bool // chance changes the order of the roster
	}{
		{"nobody is named", 4, func(int, int) string { return "Hm." }, 0.5, 8, 0, true},
		{"no chance, a plain round", 4, func(int, int) string { return "Hm." }, 0, 4, 0, false},
		{"two name each other", 4, func(who, _ int) string { return []string{"Bob?", "Alice!", "Hm.", "Hm."}[who] }, 0.5, 10, 0, true},
		{"everyone names two", 5, func(who, i int) string { return names[(who+1)%5] + ", " + names[(who+i)%5] + "?" }, 0.5, 14, 0, true},
		{"all name the same one", 8, func(int, int) string { return "Alice, Alice!" }, 0.5, 22, 0, true},
		{"two members only", 2, func(who, _ int) string { return names[1-who] }, 0.5, 2, 0, true},
		{"a lot of chance", 4, func(int, int) string { return "Hm." }, 1.5, 12, 1000, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			roster := make([]speaker, tc.members)
			index := map[string]int{}
			for i := range roster {
				roster[i] = speaker{id: fmt.Sprint("m", i), name: names[i]}
				index[roster[i].id] = i
			}
			rows := withIDs(says("", "Hello"))
			spoke, last := map[string]int{}, map[string]int{}
			repeats, longest, changed := 0, 0, false
			for i := 1; i <= 1000; i++ {
				line := lineUp(rows, roster, nil, orderWeights{mentions: 1, variety: tc.variety}, nil)
				who := line[0].MemberID
				if again := lineUp(rows, roster, nil, orderWeights{mentions: 1, variety: tc.variety}, nil); again[0].MemberID != who {
					t.Fatal("a second look picks another")
				}
				if who == rows[len(rows)-1].MemberID {
					repeats++
				}
				changed = changed || index[who] != (i-1)%tc.members
				longest = max(longest, i-last[who])
				last[who] = i
				spoke[who]++
				row := says(who, tc.says(index[who], i))
				row.ID = fmt.Sprintf("row-%d", i)
				rows = append(rows, row)
			}
			t.Logf("spoke %v, longest wait %d, twice in a row %d", spoke, longest, repeats)
			if longest > tc.longest || repeats > tc.repeats || changed != tc.order || len(spoke) != tc.members {
				t.Fatalf("longest wait %d (limit %d), twice in a row %d (limit %d), order changed %v", longest, tc.longest, repeats, tc.repeats, changed)
			}
		})
	}
}

func TestWorldTakesTurns(t *testing.T) {
	world := func(text string) chat.Row { return chat.Row{Role: "assistant", Origin: "universe", Text: text} }
	talk := withIDs(says("", "Hello"), says("a", "One"), says("b", "Two"), says("a", "The door creaks."))
	soon := withIDs(says("", "Hello"), world("Rain."), says("a", "The door creaks."), says("b", "One"))
	round := withIDs(says("", "Hello"), world("Rain."), says("a", "The door creaks."), says("b", "One"), says("a", "Two"))
	later := withIDs(says("", "Hello"), world("Rain."), says("a", "x"), says("b", "x"), says("a", "The door creaks."), says("b", "x"))
	for _, tc := range []struct {
		name     string
		rows     []chat.Row
		passed   map[string]string
		triggers []string
		want     bool
	}{
		{"no trigger", talk, nil, nil, false},
		{"due by messages", talk, nil, []string{"turn:any:4"}, true},
		{"not due yet", talk, nil, []string{"turn:any:5"}, false},
		{"a word in the newest message", talk, nil, []string{"keyword:door"}, true},
		{"a word nobody said", talk, nil, []string{"keyword:lamp"}, false},
		{"certain chance", talk, nil, []string{"probability:1"}, true},
		{"a round of three", talk[:3], nil, []string{"turn:party:1"}, true},
		{"not a round yet", talk[:2], nil, []string{"turn:party:1"}, false},
		{"one round, two asked for", talk, nil, []string{"turn:party:2"}, false},
		{"two rounds since its last turn", withIDs(world("Rain."), says("a", "x"), says("b", "x"), says("a", "x"), says("b", "x"), says("a", "x"), says("b", "x")), nil, []string{"turn:party:2"}, true},
		{"a set number is not held back by the round", soon, nil, []string{"turn:any:2"}, true},
		{"never twice in a row", withIDs(says("", "Hello"), world("Rain.")), nil, []string{"turn:any:1", "turn:party:1", "probability:1"}, false},
		{"no chance", talk, nil, []string{"probability:0"}, false},
		{"had nothing to add", talk, map[string]string{WorldID: "r3"}, []string{"probability:1"}, false},
		{"not before a round of the members", soon, nil, []string{"keyword:door", "probability:1"}, false},
		{"a word right after its turn does not count", round, nil, []string{"keyword:door"}, false},
		{"a word after a round keeps it due", later, nil, []string{"keyword:door"}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := worldWish(tc.rows, 3, tc.passed, tc.triggers) != nil; got != tc.want {
				t.Fatalf("wish = %v, want %v", got, tc.want)
			}
		})
	}
	for members, want := range map[int]int{1: 2, 2: 2, 4: 4, 7: 7} {
		rows := withIDs(world("Rain."))
		for worldWish(rows, members, nil, worldTriggers(map[string]any{SettingChatWorld: true})) == nil {
			rows = withIDs(append(rows, says("a", "x"))...)
		}
		if got := len(rows) - 1; got != want {
			t.Errorf("%d members: the world comes after %d messages, want %d", members, got, want)
		}
	}
	if err := validateMemberTriggers([]string{"turn:party:1"}, nil); err == nil {
		t.Error("a member took the trigger that counts in rounds of the party")
	}
	duo := []speaker{{"a", "Alice"}, {"b", "Bob"}}
	if got := first(talk, duo, nil, &Candidate{MemberID: WorldID, Waited: 4}); got != "world triggered" {
		t.Errorf("next = %q, want the world", got)
	}
	if got := first(withIDs(says("a", "x"), says("", "Bob?")), duo, nil, &Candidate{MemberID: WorldID, Waited: 2}); got != "b named_by_user" {
		t.Errorf("next = %q, want the member the user named", got)
	}
}

func TestNobodyIsNextWhileThePartyIsMuted(t *testing.T) {
	env := newPartyEnv(t)
	env.createChat("chat1")
	in := inputFromParty(env.get("chat1"))
	in.Members = []MemberInput{{Name: "Ann", TriggerMode: "normal"}, {Name: "Bob", TriggerMode: "normal"}}
	env.put("chat1", in)
	for muted, want := range map[bool]string{false: WorldID, true: ""} {
		values := map[string]any{SettingEnabled: !muted, SettingChatVariety: 0.0, SettingChatWorld: true}
		next, err := env.mgr.Next(t.Context(), "chat1", values, withIDs(says("", "Hello?"), says("2", "Hi.")), nil)
		if err != nil {
			t.Fatal(err)
		}
		if next.MemberID != want {
			t.Fatalf("muted %v: next = %+v, want %q", muted, next, want)
		}
	}
}
