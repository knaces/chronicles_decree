package party

import (
	"fmt"
	"math"
	"slices"
	"testing"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/lore"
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

// everyTurn makes speakers of pairs of id and name with the triggers a new
// member has.
func everyTurn(pairs ...string) []speaker {
	var out []speaker
	for i := 0; i < len(pairs); i += 2 {
		out = append(out, with(pairs[i], pairs[i+1], newMemberTriggers(true)...))
	}
	return out
}

func with(id, name string, triggers ...string) speaker {
	return speakerOf(Member{ID: id, Triggers: triggers, Fuzzy: true}, name)
}

// first is who writes next, without chance.
func first(rows []chat.Row, roster []speaker, passed map[string]string, world *Candidate) string {
	line := lineUp(rows, roster, passed, orderWeights{waiting: 1, mentions: 1}, world)
	if len(line) == 0 {
		return ""
	}
	return line[0].MemberID + " " + line[0].Reason
}

// What a hidden message says calls nobody, and neither does a name from long ago.
func TestLineUpHearsOnlyWhatCounts(t *testing.T) {
	away := with("d", "Dora", "keyword:{{self}}, harbour")
	away.away = true
	roster := append(everyTurn("a", "Alice", "b", "Bob"), away)
	inLine := func(rows []chat.Row) bool {
		return slices.ContainsFunc(lineUp(rows, roster, nil, orderWeights{waiting: 1, mentions: 1}, nil),
			func(c Candidate) bool { return c.MemberID == "d" })
	}
	rows := withIDs(says("a", "x"), says("b", "y"), says("", "Dora, to the harbour!"))
	if !inLine(rows) {
		t.Fatal("a named member is not in line")
	}
	rows[2].Meta.Hidden = true
	if inLine(rows) {
		t.Error("a hidden message called a member")
	}
	long := []chat.Row{says("", "Dora, to the harbour!")}
	for i := range listenLimit {
		long = append(long, says([]string{"a", "b"}[i%2], "Fine."))
	}
	if inLine(withIDs(long...)) {
		t.Error("a name from before the searched messages called a member")
	}
}

func TestLineUp(t *testing.T) {
	trio := everyTurn("a", "Alice Reed", "b", "Bob", "c", "Cara")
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
	unnamed := lineUp(withIDs(says("b", "x"), says("a", "x"), says("", "Alice?")), trio[:2], nil, orderWeights{waiting: 1}, nil)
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
				roster[i] = everyTurn(fmt.Sprint("m", i), names[i])[0]
				index[roster[i].id] = i
			}
			rows := withIDs(says("", "Hello"))
			spoke, last := map[string]int{}, map[string]int{}
			repeats, longest, changed := 0, 0, false
			for i := 1; i <= 1000; i++ {
				line := lineUp(rows, roster, nil, orderWeights{waiting: 1, mentions: 1, variety: tc.variety}, nil)
				who := line[0].MemberID
				if again := lineUp(rows, roster, nil, orderWeights{waiting: 1, mentions: 1, variety: tc.variety}, nil); again[0].MemberID != who {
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

// How often each member speaks and how long the quietest waits, for members of
// different triggers in parties of several sizes.
func TestLineUpByTriggers(t *testing.T) {
	type run struct {
		spoke   map[string]int
		longest int
	}
	play := func(roster []speaker, w orderWeights, says func(who string, i int) string) run {
		rows := []chat.Row{{ID: "start", Role: "user", Text: "Hello"}}
		out, last := run{spoke: map[string]int{}}, map[string]int{}
		for i := 1; i <= 1000; i++ {
			who := lineUp(rows, roster, nil, w, nil)[0].MemberID
			if who == rows[len(rows)-1].MemberID {
				t.Fatalf("%s spoke twice in a row", who)
			}
			out.longest = max(out.longest, i-last[who])
			last[who] = i
			out.spoke[who]++
			rows = append(rows, chat.Row{ID: fmt.Sprint("row-", i), Role: "assistant", MemberID: who, Text: says(who, i)})
		}
		for _, s := range roster {
			out.longest = max(out.longest, 1001-last[s.id])
		}
		return out
	}
	quiet := func(string, int) string { return "Hm." }
	normal := orderWeights{waiting: 1, mentions: 1, variety: 0.5}
	others := func(n int) []speaker {
		var out []speaker
		for i := range n {
			out = append(out, with(fmt.Sprint("m", i), fmt.Sprint("Member", i), "turn:any:1"))
		}
		return out
	}
	for _, size := range []int{3, 5, 10} {
		share := 1000 / size
		for _, tc := range []struct {
			name     string
			triggers string
			says     func(string, int) string
			from, to float64 // of an equal share
		}{
			{"a keyword that comes up every few messages", "keyword:door", func(_ string, i int) string { return []string{"The door.", "Hm.", "Hm."}[i%3] }, 0.95, 2},
			{"only a keyword nobody says", "keyword:lamp", quiet, 0.2, 0.8},
			{"a cadence of three rounds", fmt.Sprintf("turn:any:%d", 3*size), quiet, 0.2, 0.8},
			{"a high chance", "probability:0.9", quiet, 0.95, 2.5},
			{"hardly any chance", "probability:0.01", quiet, 0.2, 0.9},
		} {
			got := play(append(others(size-1), with("x", "Xenia", tc.triggers)), normal, tc.says)
			part := float64(got.spoke["x"]) / float64(share)
			t.Logf("%d members, %s: %.2f of an equal share, longest wait %d", size, tc.name, part, got.longest)
			if part < tc.from || part > tc.to || got.longest > 6*size {
				t.Errorf("%d members, %s: %.2f of an equal share, want %v to %v, longest wait %d", size, tc.name, part, tc.from, tc.to, got.longest)
			}
		}
		// Equal triggers, no chance and no names: the order of the roster.
		calm := play(others(size), orderWeights{waiting: 1}, quiet)
		if calm.longest != size {
			t.Errorf("%d members: longest wait %d in a plain round", size, calm.longest)
		}
	}
	// Two who keep naming each other: the stronger waiting is, the evener.
	pair := func(who string, _ int) string { return map[string]string{"m0": "Member1?", "m1": "Member0!"}[who] }
	share := func(waiting float64) int {
		got := play(others(6), orderWeights{waiting: waiting, mentions: 1, variety: 0.5}, pair)
		t.Logf("waiting %v: %v, longest wait %d", waiting, got.spoke, got.longest)
		return got.spoke["m0"] + got.spoke["m1"]
	}
	if weak, usual, strong := share(0.25), share(1), share(3); weak <= usual || usual <= strong {
		t.Errorf("turns of the pair: %d with weak waiting, %d as usual, %d with strong", weak, usual, strong)
	}
}

func TestOffStageWaitsForATrigger(t *testing.T) {
	away := func(triggers ...string) speaker {
		return speakerOf(Member{ID: "x", Triggers: triggers, TriggerMode: TriggerModeSticky, Fuzzy: true, WordOrder: lore.WordsAnyWord}, "Xenia Moor")
	}
	rows := withIDs(says("", "Hello"), says("a", "The door creaks."), says("b", "Where is Xenia?"))
	for _, tc := range []struct {
		name string
		who  speaker
		want bool
	}{
		{"a keyword was said", away("keyword:door"), true},
		{"a keyword was not said", away("keyword:lamp"), false},
		{"her name is a keyword", away("keyword:{{self}}"), true},
		{"her name is none", away("keyword:lamp"), false},
		{"her cadence is up", away("turn:any:3"), true},
		{"her cadence is not up", away("turn:any:4"), false},
		{"no chance", away("probability:0"), false},
		{"certain chance", away("probability:1"), true},
	} {
		line := lineUp(rows, append(everyTurn("a", "Alice", "b", "Bob"), tc.who), nil, orderWeights{waiting: 1, mentions: 1}, nil)
		if got := slices.ContainsFunc(line, func(c Candidate) bool { return c.MemberID == "x" }); got != tc.want {
			t.Errorf("%s: in line %v, want %v", tc.name, got, tc.want)
		}
	}
	// On stage she is in line like everyone, and her name counts once.
	staying := speakerOf(Member{ID: "x", Triggers: []string{"keyword:{{self}}, Xenia Moor"}, TriggerMode: TriggerModeSticky, Present: true, Fuzzy: true}, "Xenia Moor")
	named := lineUp(rows, []speaker{staying}, nil, orderWeights{waiting: 1, mentions: 1}, nil)
	if named[0].Reason != ReasonWaited && named[0].Reason != ReasonNamed || named[0].weight > 1+1+math.Pow(3, 0.75) {
		t.Errorf("being named counts twice: %+v", named)
	}
}

func TestCooldownQuietsTriggers(t *testing.T) {
	x := with("x", "Xenia", "keyword:door", "turn:any:1")
	x.cooldown = 2
	rows := withIDs(says("x", "Hi"), says("a", "The door!"), says("a", "The door!"), says("a", "Hm."), says("a", "The door!"))
	for upTo, want := range map[int]hearing{2: {}, 3: {}, 4: {due: true}, 5: {due: true, keywords: 1}} {
		if got := x.hear(rows[:upTo], 1); got != want {
			t.Errorf("after %d messages: %+v, want %+v", upTo, got, want)
		}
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
	if err := validateMemberTriggers([]string{"turn:party:1"}); err == nil {
		t.Error("a member took the trigger that counts in rounds of the party")
	}
	duo := everyTurn("a", "Alice", "b", "Bob")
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
