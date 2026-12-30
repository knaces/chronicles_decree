package scroll

import (
	"context"
	"fmt"
	"math/rand"
	"regexp"
	"slices"
	"strings"
	"testing"

	"chronicles-decree/server/internal/lore"
)

// textMark names a row or entry and the version of its text.
var textMark = regexp.MustCompile(`<[er]\d+v\d+>`)

type chatSim struct {
	t      *testing.T
	r      *rand.Rand
	eng    *ScrollEngine
	src    *memSource
	conn   ConnectionSnapshot
	snap   Snapshot
	nextID int
	ver    int
	log    []string
	maxRow int
}

func (s *chatSim) rowText(id string) string {
	s.ver++
	w := []string{"walk", "gate", "river", "talk", "moon", "sword"}
	if s.snap.Settings.UserDisplayName != "Al" {
		w = append(w, "{{user}}") // longer in the prompt than in the chat
	}
	n := s.r.Intn(s.maxRow)
	var b strings.Builder
	fmt.Fprintf(&b, "<%sv%d>", id, s.ver)
	for b.Len() < n {
		b.WriteString(" " + w[s.r.Intn(len(w))])
	}
	if s.r.Intn(2) == 0 {
		fmt.Fprintf(&b, " rare%cx amulet%cy", 'a'+rune(s.r.Intn(12)), 'a'+rune(s.r.Intn(12)))
	}
	return b.String()
}

func (s *chatSim) add(role string) string {
	s.nextID++
	id := fmt.Sprintf("r%d", s.nextID)
	s.snap.Rows = append(append([]Row(nil), s.snap.Rows...), Row{ID: id, Position: s.nextID, Role: role, Text: s.rowText(id)})
	return id
}

func (s *chatSim) newEntry() lore.Entry {
	s.nextID++
	kw := []string{"gate", "river", "moon", "sword"}[s.r.Intn(4)]
	name := fmt.Sprintf("e%d", s.nextID)
	e := lore.Entry{
		Home: []string{lore.HomeChat, lore.HomeUniverse, lore.HomeUser}[s.r.Intn(3)], Name: name, Ref: name, Enabled: true,
		Scope: defaultLoreScope(), TurnType: lore.TurnAny, Priority: s.r.Intn(5) * 100,
		MatchTurns: 1 + s.r.Intn(3), MatchTokenWindow: 0,
	}
	if s.r.Intn(3) > 0 {
		e.TurnCount, e.Keywords = 0, []string{kw}
	}
	e.Transient = s.r.Intn(4) == 0
	e.IgnoreBudget = s.r.Intn(6) == 0
	s.text(&e)
	return e
}

func (s *chatSim) text(e *lore.Entry) {
	s.ver++
	e.Description = fmt.Sprintf("<%sv%d>", e.Name, s.ver) + strings.Repeat(" lore", s.r.Intn(16))
}

func (s *chatSim) number() {
	n := map[string]int{}
	out := append([]lore.Entry(nil), s.snap.ChatLore...)
	for i := range out {
		n[out[i].Home]++
		out[i].ID = fmt.Sprint(n[out[i].Home])
	}
	s.snap.ChatLore = out
}

func (s *chatSim) change(c Change) { c.ChatID = "c"; s.eng.ApplyChange(context.Background(), c) }

func (s *chatSim) fail(f string, a ...any) {
	s.t.Helper()
	n := len(s.log)
	if n > 25 {
		n = 25
	}
	s.t.Fatalf(f+"\nlog:\n%s", append(a, strings.Join(s.log[len(s.log)-n:], "\n"))...)
}

func (s *chatSim) pull(main Main, profile ProfileKind, scope string) {
	s.number()
	s.src.snap = s.snap
	req := PullRequest{Window: Window{ChatID: "c", Profile: profile, ScopeID: scope, Main: main}, Connection: s.conn}
	ctx := context.Background()
	pre, perr := s.eng.Preview(ctx, s.src, req)
	p, err := s.eng.Pull(ctx, s.src, req)
	s.log = append(s.log, fmt.Sprintf("pull %s %s %v rebuilt=%v err=%v tot=%d", profile, scope, main, p.Rebuilt, err, p.TotalTokens))
	if (err == nil) != (perr == nil) {
		s.fail("preview err %v pull err %v", perr, err)
	}
	if err != nil {
		forced := 0
		for _, e := range s.snap.ChatLore {
			if e.IgnoreBudget {
				forced += len(e.Description) + 30
			}
		}
		if s.maxRow < 200 && s.snap.Settings.UserDisplayName == "Al" && forced < s.conn.ContextSize/3 {
			s.fail("error with forced only %d of %d: %v", forced, s.conn.ContextSize, err)
		}
		return
	}
	all := append(append([]Block(nil), p.Blocks...), p.Main...)
	allPre := append(append([]Block(nil), pre.Blocks...), pre.Main...)
	if len(all) != len(allPre) {
		s.fail("preview differs from pull")
	}
	tot := 0
	var text strings.Builder
	for i, b := range all {
		if b.Text != allPre[i].Text {
			s.fail("preview block %d differs", i)
		}
		tot += len([]rune(b.Text))
		text.WriteString(b.Text + "\n")
	}
	if tot > s.conn.ContextSize || p.TotalTokens > s.conn.ContextSize {
		s.fail("total %d, measured %d > %d", tot, p.TotalTokens, s.conn.ContextSize)
	}
	live := map[string]bool{}
	for _, r := range s.snap.Rows {
		live[textMark.FindString(r.Text)] = true
	}
	cur := map[string]lore.Entry{}
	for _, e := range s.snap.ChatLore {
		cur[e.Name] = e
	}
	count := map[string]int{}
	last := map[string]string{}
	for _, m := range textMark.FindAllString(text.String(), -1) {
		name := m[1:strings.Index(m, "v")]
		if name[0] == 'r' {
			count[m]++
			if !live[m] && !strings.Contains(main.Text, m) {
				s.fail("stale row %s", m)
			}
			if count[m] > 1 {
				s.fail("row twice %s", m)
			}
			continue
		}
		e, ok := cur[name]
		if !ok || !e.Enabled {
			s.fail("deleted or disabled lore %s", m)
		}
		count[name]++
		last[name] = m
	}
	for name, m := range last {
		if want := textMark.FindString(cur[name].Description); m != want {
			s.fail("lore %s last copy %s want %s", name, m, want)
		}
		if cur[name].Transient && count[name] > 1 {
			s.fail("transient %s %d times", name, count[name])
		}
		if u := strings.Count(text.String(), "<"+name+"v"); p.Rebuilt && u > 1 {
			s.fail("rebuilt with %d copies of %s", u, name)
		}
	}
	// forced lore that triggers must be in: compare with a fresh evaluation
	rows := loreRows(s.snap.Rows, main)
	for _, m := range lore.EvaluateSurface(collectLoreEntries(s.snap, p.Surface), p.Surface, buildLoreContext(s.snap, p.Surface, rows, tokenizerCount(s.conn)), func() float64 { return .5 }) {
		if m.Entry.IgnoreBudget && last[m.Entry.Name] == "" {
			s.fail("forced %s missing", m.Entry.Name)
		}
	}
	// One copy of each example after a rebuild, always one with ExampleAlways.
	for _, name := range []string{"<world>", "<mira>"} {
		n := strings.Count(text.String(), name)
		if p.Rebuilt && n > 1 {
			s.fail("rebuilt with %d copies of %s", n, name)
		}
		if name == "<world>" && s.snap.Scroll.Examples.Mode == ExampleAlways && profile != ProfilePartyShort && n != 1 {
			s.fail("%d copies of an example that always stands", n)
		}
	}
	// no hole
	turns := []string{}
	for _, b := range all {
		if b.Source == SourceChatTurn {
			turns = append(turns, b.TurnID)
		}
	}
	if len(turns) > 0 {
		at := rowIndexByID(s.snap.Rows, turns[0])
		for i, id := range turns {
			if at+i >= len(s.snap.Rows) || s.snap.Rows[at+i].ID != id {
				s.fail("hole at %s in %v", id, turns)
			}
		}
		end := len(s.snap.Rows)
		if main.Kind == MainTurnRefs {
			end = rowIndexByID(s.snap.Rows, main.TurnIDs[0])
		}
		if s.snap.Rows[end-1].ID != turns[len(turns)-1] {
			s.fail("newest turn missing %v", turns)
		}
	}
	if profile == ProfileScene && main.Kind != MainContinue {
		if lb := all[len(all)-1]; lb.Source != SourceTransientTurn {
			s.fail("main not last")
		}
	}
}

// Random chats: sends, regenerates, edits, deletes, moves, lore changes and party calls.
// Every prompt fits the context, shows no stale row or lore, has no hole in the
// history, carries the forced lore, and equals its preview.
func TestRandomChatsKeepPromptRules(t *testing.T) {
	for seed := int64(1); seed <= 240; seed++ {
		r := rand.New(rand.NewSource(seed))
		s := &chatSim{t: t, r: r, eng: newEngineForTest(newTestClock(), func() float64 { return .5 }), src: &memSource{}, conn: testConn(900 + r.Intn(3000)), maxRow: 120}
		steps := 50
		if seed%5 == 0 {
			s.maxRow, steps = 500, 120
			s.conn.ContextSize += 1500
			s.conn.Scroll.Budget.Preset = "traditional"
		}
		s.log = append(s.log, fmt.Sprintf("seed %d mcw %d", seed, s.conn.ContextSize))
		s.snap = Snapshot{Scroll: ScrollSettings{Lore: LoreSettings{Configured: true, Percent: []int{0, 15, 40, 80}[r.Intn(4)], TransientPercent: 40, AppendPercent: []int{0, 15, 100}[r.Intn(3)], AllowOverage: r.Intn(4) == 0}},
			Settings: ChatSettings{UserDisplayName: "Al"}, FinalInstruction: "final"}
		if seed%3 == 0 {
			s.snap.Settings.UserDisplayName = "Maximiliana von Hohenstein"
		}
		if r.Intn(2) == 0 {
			s.snap.Scroll.RecallTokens = 700
		}
		if seed%2 == 0 {
			s.snap.Scroll.Examples = ExampleSettings{Mode: []ExampleMode{ExampleOnce, ExampleAlways, ExamplePeriodic}[seed/2%3], Turns: int(seed / 6 % 2 * 9)}
			s.snap.Card = &Card{Name: "World", Example: "<world>"}
			s.snap.Characters = map[string]CharacterSheet{"mira": {ID: "mira", Name: "Mira", Example: "<mira>"}}
			s.snap.Party = PartyRoster{Members: []PartyMember{{ID: "1", Name: "Mira", CharacterID: "mira"}}}
			s.snap.PartyPrompts.Speakers = []string{"1"}
		}
		for i := 0; i < r.Intn(8); i++ {
			s.snap.ChatLore = append(s.snap.ChatLore, s.newEntry())
		}
		s.add("assistant")
		for step := 0; step < steps; step++ {
			switch op := r.Intn(18); {
			case op < 6:
				s.nextID++
				id := fmt.Sprintf("r%d", s.nextID)
				txt := s.rowText(id)
				s.pull(Main{Kind: MainText, Text: txt}, ProfileScene, "main")
				if r.Intn(6) == 0 {
					s.log = append(s.log, "send failed")
					break
				}
				s.snap.Rows = append(append([]Row(nil), s.snap.Rows...), Row{ID: id, Position: s.nextID, Role: "user", Text: txt})
				rep := s.add("assistant")
				if r.Intn(3) == 0 {
					s.pull(Main{Kind: MainTurnRefs, TurnIDs: []string{rep}}, []ProfileKind{ProfilePartyPiggyback, ProfilePartyShort, ProfileUniverseParty}[r.Intn(3)], "party:a")
					if s.snap.Card != nil {
						s.add("assistant")
						s.snap.Rows[len(s.snap.Rows)-1].Member = "1"
					}
				}
			case op < 8: // regenerate
				n := len(s.snap.Rows)
				if n < 2 || s.snap.Rows[n-2].Role != "user" {
					break
				}
				gone := s.snap.Rows[n-1].ID
				old := s.snap.Rows
				s.snap.Rows = append([]Row(nil), s.snap.Rows[:n-1]...)
				s.change(Change{Kind: ChangeDeleted, OldestTouched: gone, RefID: gone})
				s.log = append(s.log, "regenerate, deleted "+gone)
				s.pull(Main{Kind: MainTurnRefs, TurnIDs: []string{s.snap.Rows[n-2].ID}}, ProfileScene, "main")
				if r.Intn(4) == 0 {
					s.snap.Rows = old
					s.change(Change{Kind: ChangeReordered, OldestTouched: gone, RefID: gone})
					s.log = append(s.log, "failed, restored "+gone)
					break
				}
				s.add("assistant")
			case op == 8 && len(s.snap.Rows) > 0: // edit row
				i := r.Intn(len(s.snap.Rows))
				rows := append([]Row(nil), s.snap.Rows...)
				rows[i].Text = s.rowText(rows[i].ID)
				s.snap.Rows = rows
				s.log = append(s.log, "edit "+rows[i].ID)
				s.change(Change{Kind: ChangeEdited, RefID: rows[i].ID, OldestTouched: rows[i].ID})
			case op == 9 && len(s.snap.Rows) > 3: // delete tail
				i := len(s.snap.Rows) - 1 - r.Intn(3)
				gone := s.snap.Rows[i].ID
				s.log = append(s.log, "delete from "+gone)
				s.snap.Rows = append([]Row(nil), s.snap.Rows[:i]...)
				s.change(Change{Kind: ChangeDeleted, OldestTouched: gone, RefID: gone})
			case op == 10 && len(s.snap.Rows) > 3: // hide/delete one row
				i := r.Intn(len(s.snap.Rows))
				gone := s.snap.Rows[i].ID
				s.log = append(s.log, "hide "+gone)
				s.snap.Rows = append(append([]Row(nil), s.snap.Rows[:i]...), s.snap.Rows[i+1:]...)
				s.change(Change{Kind: ChangeEdited, OldestTouched: gone, RefID: gone})
			case op == 11:
				es := append([]lore.Entry(nil), s.snap.ChatLore...)
				at := r.Intn(len(es) + 1)
				ne := s.newEntry()
				es = append(es[:at:at], append([]lore.Entry{ne}, es[at:]...)...)
				s.snap.ChatLore = es
				s.log = append(s.log, "add lore "+ne.Name)
			case op >= 16: // move row
				rows := append([]Row(nil), s.snap.Rows...)
				from := r.Intn(len(rows))
				row := rows[from]
				rows = slices.Insert(slices.Delete(rows, from, from+1), r.Intn(len(rows)), row)
				for i := range rows {
					rows[i].Position = i + 1
				}
				s.snap.Rows = rows
				s.log = append(s.log, "move "+row.ID)
				s.change(Change{Kind: ChangeReordered, OldestTouched: row.ID, RefID: row.ID})
			case op >= 12 && len(s.snap.ChatLore) > 0:
				es := append([]lore.Entry(nil), s.snap.ChatLore...)
				i := r.Intn(len(es))
				switch op {
				case 12, 13:
					s.text(&es[i])
				case 14:
					es[i].Enabled = !es[i].Enabled
				case 15:
					if r.Intn(2) == 0 {
						es = append(es[:i], es[i+1:]...)
					} else {
						es[i].Transient = !es[i].Transient
					}
				}
				s.log = append(s.log, fmt.Sprintf("lore op %d at %d", op, i))
				s.snap.ChatLore = es
			}
			if len(s.snap.Rows) == 0 {
				s.add("assistant")
			}
		}
	}
}
