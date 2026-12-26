package party

import (
	"context"
	"errors"
	"reflect"
	"slices"
	"sort"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/storage"
)

func selectionIDs(members []Member) []string {
	out := make([]string, 0, len(members))
	for _, m := range members {
		out = append(out, m.ID)
	}
	return out
}

func sortedStrings(in []string) []string {
	out := append([]string{}, in...)
	sort.Strings(out)
	return out
}

func TestSelectPartyNormalAndSticky(t *testing.T) {
	p := Party{
		Order:            OrderRoster,
		ResponseMode:     ResponseParallel,
		UniverseReaction: UniverseReactionOff,
		Members: []Member{
			{ID: "1", Name: "A", Enabled: true, TriggerMode: TriggerModeNormal, Triggers: []string{"keyword:hello"}},
			{ID: "2", Name: "B", Enabled: true, TriggerMode: TriggerModeNormal, Present: true, Triggers: []string{"keyword:bye"}},
			{ID: "3", Name: "C", Enabled: false, TriggerMode: TriggerModeNormal, Triggers: []string{"always"}},
			{ID: "4", Name: "D", Enabled: true, TriggerMode: TriggerModeSticky, Triggers: []string{"keyword:hello"}},
			{ID: "5", Name: "E", Enabled: true, TriggerMode: TriggerModeSticky, Present: true, Triggers: []string{"keyword:bye"}},
			{ID: "6", Name: "F", Enabled: true, TriggerMode: TriggerModeSticky, Present: true, Triggers: []string{"always"}},
		},
	}
	before := clonePartyDeep(p)
	sel := SelectParty(p, TriggerContext{Story: heard("Well HELLO there")})
	// Sticky member 5 is present and speaks regardless of its non-matching
	// trigger; normal member 2 ignores persisted Present and does not fire.
	if got := selectionIDs(sel.Members); !reflect.DeepEqual(got, []string{"1", "4", "5", "6"}) {
		t.Fatalf("members = %v, want [1 4 5 6]", got)
	}
	if !reflect.DeepEqual(sel.PresenceChanges, map[string]bool{"4": true}) {
		t.Fatalf("presence changes = %+v", sel.PresenceChanges)
	}
	if !reflect.DeepEqual(p, before) {
		t.Fatalf("SelectParty mutated input party")
	}
}

func TestSelectPartyStickyPresenceSemantics(t *testing.T) {
	p := Party{
		Order:            OrderRoster,
		ResponseMode:     ResponseParallel,
		UniverseReaction: UniverseReactionOff,
		Members: []Member{
			{ID: "1", Enabled: true, TriggerMode: TriggerModeSticky, Present: true, Triggers: []string{"keyword:never"}},
			{ID: "2", Enabled: true, TriggerMode: TriggerModeSticky, Present: false, Triggers: []string{"keyword:enter"}},
			{ID: "3", Enabled: true, TriggerMode: TriggerModeNormal, Present: true, Triggers: []string{"keyword:never"}},
			{ID: "4", Enabled: false, TriggerMode: TriggerModeSticky, Present: false, Triggers: []string{"always"}},
			{ID: "5", Enabled: true, TriggerMode: TriggerModeSticky, Present: false, Triggers: []string{"always"}},
		},
	}
	sel := SelectParty(p, TriggerContext{Active: map[string]bool{"5": true}, Unresolvable: map[string]bool{"5": true}})
	// Member 1 (present sticky) selected without trigger; member 2 not
	// triggered; member 3 normal ignores Present; member 4 disabled skipped;
	// member 5 unresolvable skipped without presence change.
	if got := selectionIDs(sel.Members); !reflect.DeepEqual(got, []string{"1"}) {
		t.Fatalf("members = %v, want [1]", got)
	}
	if len(sel.PresenceChanges) != 0 || sel.PresenceChanges == nil {
		t.Fatalf("presence changes = %#v, want empty map", sel.PresenceChanges)
	}

	sel = SelectParty(p, TriggerContext{Story: heard("please enter")})
	if got := selectionIDs(sel.Members); !reflect.DeepEqual(got, []string{"1", "2", "5"}) {
		t.Fatalf("members = %v, want [1 2 5]", got)
	}
	if !reflect.DeepEqual(sel.PresenceChanges, map[string]bool{"2": true, "5": true}) {
		t.Fatalf("presence changes = %+v, want entering sticky 2 and 5", sel.PresenceChanges)
	}
	// Present sticky members never appear in PresenceChanges.
	sel = SelectParty(p, TriggerContext{Story: heard("please enter")})
	if _, ok := sel.PresenceChanges["1"]; ok {
		t.Fatalf("present sticky 1 reported as entering: %+v", sel.PresenceChanges)
	}
}

func TestTriggerTokens(t *testing.T) {
	one := func(t *testing.T, m Member, tc TriggerContext) Selection {
		t.Helper()
		p := Party{Order: OrderRoster, ResponseMode: ResponseParallel, UniverseReaction: UniverseReactionOff, Members: []Member{m}}
		return SelectParty(p, tc)
	}
	selected := func(sel Selection) bool { return len(sel.Members) == 1 }

	t.Run("always and keyword", func(t *testing.T) {
		m := Member{ID: "1", Enabled: true, TriggerMode: TriggerModeNormal, Triggers: []string{"keyword:sword, magic"}}
		if !selected(one(t, m, TriggerContext{Story: heard("A MAGIC bolt appears")})) {
			t.Fatal("keyword comma list case-insensitive should match")
		}
		if selected(one(t, m, TriggerContext{Story: heard("nothing here")})) {
			t.Fatal("keyword should not match")
		}
		m.Triggers = []string{"keyword:  "}
		if selected(one(t, m, TriggerContext{Story: heard("anything")})) {
			t.Fatal("blank keyword payload should not match")
		}
		m.Triggers = []string{"always"}
		if !selected(one(t, m, TriggerContext{})) {
			t.Fatal("always should match")
		}
	})

	t.Run("turn", func(t *testing.T) {
		m := Member{ID: "1", Enabled: true, TriggerMode: TriggerModeNormal, Triggers: []string{"turn:universe:2"}}
		if !selected(one(t, m, TriggerContext{Counts: TurnCounts{Universe: 4}})) {
			t.Fatal("turn universe multiple should match")
		}
		if selected(one(t, m, TriggerContext{Counts: TurnCounts{Universe: 3}})) {
			t.Fatal("turn universe non-multiple should not match")
		}
		if selected(one(t, m, TriggerContext{Counts: TurnCounts{Universe: 0}})) {
			t.Fatal("turn count 0 should not match")
		}
		m.Triggers = []string{"turn:round:1"}
		if !selected(one(t, m, TriggerContext{Counts: TurnCounts{Round: 1}})) {
			t.Fatal("turn round every 1 should match")
		}
		m.Triggers = []string{"turn:any:3"}
		if !selected(one(t, m, TriggerContext{Counts: TurnCounts{Any: 6}})) {
			t.Fatal("turn any multiple should match")
		}
		for _, tok := range []string{"turn:universe:0", "turn:bad:2", "turn:universe", "turn:universe:x"} {
			m.Triggers = []string{tok}
			if selected(one(t, m, TriggerContext{Counts: TurnCounts{Universe: 4, Round: 4, Any: 4}})) {
				t.Fatalf("malformed token %q should not match", tok)
			}
		}
	})

	t.Run("probability", func(t *testing.T) {
		m := Member{ID: "1", Enabled: true, TriggerMode: TriggerModeNormal, Triggers: []string{"probability:0.5"}}
		if !selected(one(t, m, TriggerContext{Rand: func() float64 { return 0.4 }})) {
			t.Fatal("probability 0.4 < 0.5 should fire")
		}
		if selected(one(t, m, TriggerContext{Rand: func() float64 { return 0.6 }})) {
			t.Fatal("probability 0.6 < 0.5 should not fire")
		}
		if selected(one(t, m, TriggerContext{Rand: func() float64 { return 0.5 }})) {
			t.Fatal("probability 0.5 < 0.5 should not fire")
		}
		for _, tok := range []string{"probability:nope", "probability:", "probability:2", "probability:-0.1", "probability:NaN", "probability:Inf"} {
			m.Triggers = []string{tok}
			if selected(one(t, m, TriggerContext{Rand: func() float64 { return 0 }})) {
				t.Fatalf("malformed/out-of-range probability %q should not fire", tok)
			}
		}
	})

	t.Run("undeclared toggle without state and unknown prefix never fire", func(t *testing.T) {
		m := Member{ID: "1", Enabled: true, TriggerMode: TriggerModeNormal, Triggers: []string{"toggle:ghost"}}
		if selected(one(t, m, TriggerContext{})) {
			t.Fatal("undeclared toggle token without state should not fire")
		}
		m.Triggers = []string{"bogus:x"}
		if selected(one(t, m, TriggerContext{Active: map[string]bool{"bogus:x": true}})) {
			t.Fatal("unknown prefix token should not fire")
		}
	})

	t.Run("toggles", func(t *testing.T) {
		m := Member{ID: "1", Enabled: true, TriggerMode: TriggerModeNormal, Triggers: []string{"keyword:never"}}
		m.Toggles = map[string]bool{"alert": false}
		if selected(one(t, m, TriggerContext{})) {
			t.Fatal("inactive toggle should not fire")
		}
		if !selected(one(t, m, TriggerContext{ActiveToggles: map[string]bool{"alert": true}})) {
			t.Fatal("external active toggle should fire")
		}
		m.Toggles = map[string]bool{"alert": true}
		if !selected(one(t, m, TriggerContext{})) {
			t.Fatal("default true toggle should fire")
		}
		m.ToggleState = map[string]any{"alert": false}
		if selected(one(t, m, TriggerContext{})) {
			t.Fatal("false toggle state should suppress default true")
		}
		if !selected(one(t, m, TriggerContext{ActiveToggles: map[string]bool{"alert": true}})) {
			t.Fatal("external active toggle overrides false state")
		}
		m.ToggleState = map[string]any{"alert": true}
		m.Toggles = map[string]bool{"alert": false}
		m.Triggers = []string{"toggle:alert"}
		if !selected(one(t, m, TriggerContext{})) {
			t.Fatal("toggle trigger token should see state true")
		}
		if !selected(one(t, Member{ID: "1", Enabled: true, TriggerMode: TriggerModeNormal, Triggers: []string{"toggle:alert"}}, TriggerContext{ActiveToggles: map[string]bool{"alert": true}})) {
			t.Fatal("toggle trigger token should see external active toggle")
		}
	})

	t.Run("active labels explicit and defaults", func(t *testing.T) {
		m := Member{ID: "1", Enabled: true, TriggerMode: TriggerModeNormal, Triggers: []string{"angry"}}
		if !selected(one(t, m, TriggerContext{Active: map[string]bool{"angry": true}})) {
			t.Fatal("unknown token should match Active label")
		}
		if selected(one(t, m, TriggerContext{})) {
			t.Fatal("unknown token without Active should not fire")
		}
		if !selected(one(t, m, TriggerContext{Explicit: map[string]bool{"1": true}})) {
			t.Fatal("explicit member id should fire")
		}
		if !selected(one(t, m, TriggerContext{Active: map[string]bool{"1": true}})) {
			t.Fatal("Active member id should fire")
		}
		m.Triggers = nil
		m.Toggles = nil
		if !selected(one(t, m, TriggerContext{})) {
			t.Fatal("empty triggers and toggles should fire every turn")
		}
		m.Triggers = []string{}
		m.Toggles = map[string]bool{}
		if !selected(one(t, m, TriggerContext{})) {
			t.Fatal("empty non-nil triggers and toggles should fire every turn")
		}
		m = Member{ID: "1", Enabled: true, TriggerMode: TriggerModeNormal, Toggles: map[string]bool{"x": false}}
		if selected(one(t, m, TriggerContext{})) {
			t.Fatal("declared inactive toggle with no triggers should not fire")
		}
	})
}

func TestSelectPartyResponseModesAndOrdering(t *testing.T) {
	members := []Member{
		{ID: "1", Name: "A", Enabled: true, TriggerMode: TriggerModeNormal, Triggers: []string{"always"}},
		{ID: "2", Name: "B", Enabled: true, TriggerMode: TriggerModeNormal, Triggers: []string{"always"}},
		{ID: "3", Name: "C", Enabled: true, TriggerMode: TriggerModeNormal, Triggers: []string{"always"}},
		{ID: "4", Name: "D", Enabled: true, TriggerMode: TriggerModeNormal, Triggers: []string{"always"}},
	}
	p := Party{Order: OrderRoster, ResponseMode: ResponseParallel, UniverseReaction: UniverseReactionOff, Members: members}
	sel := SelectParty(p, TriggerContext{})
	if got := selectionIDs(sel.Members); !reflect.DeepEqual(got, []string{"1", "2", "3", "4"}) {
		t.Fatalf("individual members = %v", got)
	}
	if sel.ResponseMode != ResponseParallel || sel.Grouped {
		t.Fatalf("individual mode flags = %+v", sel)
	}

	p.Order = OrderRoster
	p.ResponseMode = ResponseGrouped
	sel = SelectParty(p, TriggerContext{})
	if !sel.Grouped || !reflect.DeepEqual(selectionIDs(sel.Members), []string{"1", "2", "3", "4"}) {
		t.Fatalf("grouped selection = %+v", sel)
	}

	// Normalize empty modes to defaults.
	pDefaults := Party{Members: members}
	selDefaults := SelectParty(pDefaults, TriggerContext{})
	if selDefaults.ResponseMode != ResponseParallel ||
		selDefaults.Grouped || selDefaults.UniverseMode != UniverseReactionOff {
		t.Fatalf("default modes = %+v", selDefaults)
	}

	// Random ordering is deterministic for a seed, and Seed 0 equals Seed 1.
	many := make([]Member, 5)
	for i := range many {
		many[i] = Member{ID: string(rune('a' + i)), Name: string(rune('A' + i)), Enabled: true, Triggers: []string{"always"}}
	}
	pRand := Party{Order: OrderRandom, ResponseMode: ResponseParallel, Members: many}
	tc := TriggerContext{Seed: 42}
	first := SelectParty(pRand, tc)
	second := SelectParty(pRand, tc)
	if !reflect.DeepEqual(first, second) {
		t.Fatalf("random selection not deterministic for seed: %+v vs %+v", first, second)
	}
	if len(first.Members) != 5 {
		t.Fatalf("random selection dropped members: %+v", first.Members)
	}
	if !reflect.DeepEqual(sortedStrings(selectionIDs(first.Members)), []string{"a", "b", "c", "d", "e"}) {
		t.Fatalf("random selection is not a permutation: %v", selectionIDs(first.Members))
	}
	seedZero := SelectParty(pRand, TriggerContext{Seed: 0})
	seedOne := SelectParty(pRand, TriggerContext{Seed: 1})
	if !reflect.DeepEqual(seedZero, seedOne) {
		t.Fatalf("Seed 0 should equal Seed 1: %+v vs %+v", seedZero, seedOne)
	}

	// Injected Rand drives Fisher-Yates ordering.
	values := []float64{0, 0}
	idx := 0
	pThree := Party{Order: OrderRandom, ResponseMode: ResponseParallel, Members: many[:3]}
	selRng := SelectParty(pThree, TriggerContext{Rand: func() float64 {
		v := values[idx]
		idx++
		return v
	}})
	if got := selectionIDs(selRng.Members); !reflect.DeepEqual(got, []string{"b", "c", "a"}) {
		t.Fatalf("injected Rand order = %v, want [b c a]", got)
	}
}

func TestSelectPartyUniverseAndSkipped(t *testing.T) {
	members := []Member{
		{ID: "1", Name: "A", Enabled: true, TriggerMode: TriggerModeNormal, Triggers: []string{"always"}},
		{ID: "2", Name: "B", Enabled: true, TriggerMode: TriggerModeNormal, Triggers: []string{"always"}},
	}
	base := Party{Order: OrderRoster, ResponseMode: ResponseParallel, Members: append([]Member{}, members...)}

	base.UniverseReaction = UniverseReactionOff
	sel := SelectParty(base, TriggerContext{})
	if sel.UniverseMode != UniverseReactionOff || len(sel.Reacting) != 0 || sel.Reacting == nil || sel.DeferredNotice {
		t.Fatalf("off universe = %+v", sel)
	}

	base.UniverseReaction = UniverseReactionUser
	sel = SelectParty(base, TriggerContext{})
	if sel.DeferredNotice != true || len(sel.Reacting) != 0 {
		t.Fatalf("user universe = %+v", sel)
	}
	noMembers := base
	noMembers.Members = []Member{members[0]}
	noMembers.Members[0].Enabled = false
	sel = SelectParty(noMembers, TriggerContext{})
	if sel.DeferredNotice {
		t.Fatalf("user universe with no selected should not defer: %+v", sel)
	}

	for _, mode := range []string{UniverseReactionGrouped, UniverseReactionIndividual} {
		base.UniverseReaction = mode
		sel = SelectParty(base, TriggerContext{})
		if sel.UniverseMode != mode || len(sel.Reacting) != 2 || sel.DeferredNotice {
			t.Fatalf("%s universe = %+v", mode, sel)
		}
		if !reflect.DeepEqual(sel.Reacting, sel.Members) {
			t.Fatalf("%s reacting = %+v, want members copy", mode, sel.Reacting)
		}
		sel.Reacting[0].Name = "changed"
		if sel.Members[0].Name == "changed" {
			t.Fatalf("%s reacting shares backing array with members", mode)
		}
	}

	// Skipped lists unresolvable roster members, not disabled members.
	pSkip := Party{
		Order: OrderRoster, ResponseMode: ResponseParallel, UniverseReaction: UniverseReactionOff,
		Members: []Member{
			{ID: "1", Enabled: true, Triggers: []string{"always"}},
			{ID: "2", Enabled: false, Triggers: []string{"always"}},
			{ID: "3", Enabled: true, Triggers: []string{"always"}},
		},
	}
	sel = SelectParty(pSkip, TriggerContext{
		Unresolvable: map[string]bool{"1": true},
		Explicit:     map[string]bool{"1": true},
	})
	if got := selectionIDs(sel.Members); !reflect.DeepEqual(got, []string{"3"}) {
		t.Fatalf("skipped selection members = %v, want [3]", got)
	}
	if !reflect.DeepEqual(sel.Skipped, []string{"1"}) {
		t.Fatalf("skipped = %v, want [1]", sel.Skipped)
	}
}

func TestManagerSelectSkipsMissingCharacterAndIsReadOnly(t *testing.T) {
	env := newPartyEnv(t)
	env.chars["c1"] = Character{ID: "c1", Name: "Alice Sheet"}
	env.chars["gone"] = Character{ID: "gone", Name: "Will Vanish"}
	env.createChat("chat1")
	env.put("chat1", PutInput{
		ExpectedRevision: 1,
		User:             UserInput{Name: "User"},
		Order:            OrderRoster,
		ResponseMode:     ResponseParallel,
		UniverseReaction: UniverseReactionOff,
		Members: []MemberInput{
			{Name: "Alice", CharacterID: "c1"},
			{Name: "Ghost", CharacterID: "gone", Triggers: []string{"always"}},
			{Name: "Plain"},
		},
	})
	delete(env.chars, "gone")

	before := env.get("chat1")
	callerUnres := map[string]bool{}
	sel, err := env.mgr.Select(context.Background(), "chat1", TriggerContext{
		Explicit:     map[string]bool{"2": true},
		Unresolvable: callerUnres,
	})
	if err != nil {
		t.Fatalf("Select: %v", err)
	}
	if got := selectionIDs(sel.Members); !reflect.DeepEqual(got, []string{"1", "3"}) {
		t.Fatalf("selected = %v, want [1 3]", got)
	}
	if !reflect.DeepEqual(sel.Skipped, []string{"2"}) {
		t.Fatalf("skipped = %v, want [2]", sel.Skipped)
	}
	if len(callerUnres) != 0 {
		t.Fatalf("Select mutated caller Unresolvable map: %+v", callerUnres)
	}
	after := env.get("chat1")
	if !reflect.DeepEqual(before, after) {
		t.Fatalf("Select mutated party state: before=%+v after=%+v", before, after)
	}

	env.resolveCharFn = func(ctx context.Context, id string) (Character, error) {
		return Character{}, errors.New("resolver exploded")
	}
	if _, err := env.mgr.Select(context.Background(), "chat1", TriggerContext{}); err == nil || err.Error() != "resolver exploded" {
		t.Fatalf("Select hook error = %v", err)
	}
}

func TestSelectToleratesStoredLegacyMalformedTriggers(t *testing.T) {
	env := newPartyEnv(t)
	env.createChat("chat1")
	env.put("chat1", PutInput{
		ExpectedRevision: 1,
		User:             UserInput{Name: "User"},
		Order:            OrderRoster,
		ResponseMode:     ResponseParallel,
		UniverseReaction: UniverseReactionOff,
		Members:          []MemberInput{{Name: "Legacy", Triggers: []string{"always"}}},
	})
	// Write legacy malformed tokens directly (bypassing PUT validation).
	env.withWrite("chat1", func(ctx context.Context, tx storage.Tx) error {
		_, err := tx.Exec(ctx,
			`UPDATE party_member SET triggers_json = ?
			 WHERE member_id = '1'`,
			`["keyword:  ","turn:universe:0","turn:bad:2","probability:2","toggle:undeclared","bogus:x"]`)
		return err
	})
	sel, err := env.mgr.Select(context.Background(), "chat1", TriggerContext{})
	if err != nil {
		t.Fatalf("Select with legacy malformed triggers: %v", err)
	}
	if len(sel.Members) != 0 {
		t.Fatalf("legacy malformed triggers fired: %v", selectionIDs(sel.Members))
	}
}

func TestSelectDoesNotMutateChatRowsOrNotify(t *testing.T) {
	env := newPartyEnv(t)
	env.createChat("chat1")
	env.put("chat1", PutInput{
		ExpectedRevision: 1,
		User:             UserInput{Name: "User"},
		Order:            OrderRoster,
		ResponseMode:     ResponseParallel,
		UniverseReaction: UniverseReactionUser,
		Members: []MemberInput{
			{Name: "Alice", Triggers: []string{"always"}},
			{Name: "Bob", TriggerMode: TriggerModeSticky, Present: boolPtr(true)},
		},
	})
	env.withWrite("chat1", func(ctx context.Context, tx storage.Tx) error {
		if _, err := tx.Exec(ctx,
			`INSERT INTO chat_row (id, position, role, text, created_at, updated_at)
			 VALUES ('r1', 1000, 'user', 'hello', 1, 1), ('r2', 2000, 'assistant', 'hi', 1, 1)`); err != nil {
			return err
		}
		return nil
	})
	rowStats := func() (count int, maxPos int64) {
		env.withRead("chat1", func(ctx context.Context, tx storage.Tx) error {
			if err := tx.QueryRow(ctx, `SELECT COUNT(*), COALESCE(MAX(position), 0) FROM chat_row`).
				Scan(&count, &maxPos); err != nil {
				t.Fatalf("read chat rows: %v", err)
			}
			return nil
		})
		return
	}
	ch, unsub := env.bus.Subscribe(chat.TopicChanged)
	defer unsub()
	countBefore, maxBefore := rowStats()
	sel, err := env.mgr.Select(context.Background(), "chat1", TriggerContext{})
	if err != nil {
		t.Fatalf("Select: %v", err)
	}
	if len(sel.Members) != 2 || len(sel.PresenceChanges) != 0 {
		t.Fatalf("selection = %+v", sel)
	}
	countAfter, maxAfter := rowStats()
	if countBefore != 2 || maxBefore != 2000 || countAfter != countBefore || maxAfter != maxBefore {
		t.Fatalf("chat rows changed: before %d/%d after %d/%d", countBefore, maxBefore, countAfter, maxAfter)
	}
	if changes := drainPartyChanges(ch); len(changes) != 0 {
		t.Fatalf("Select published changes: %+v", changes)
	}
}

// The fallback runs only in a turn that triggers nobody, and lets one member
// reply once: the one who waited longest among those who could.
func TestSelectPartyFallback(t *testing.T) {
	never := []string{"keyword:never"}
	p := Party{Order: OrderRandom, Members: []Member{
		{ID: "1", Enabled: true, Triggers: never},
		{ID: "2", Enabled: false},
		{ID: "3", Enabled: true, TriggerMode: TriggerModeSticky, Triggers: never},
		{ID: "4", Enabled: true, Triggers: []string{"keyword:storm"}},
		{ID: "5", Enabled: true, Triggers: never},
	}}
	tc := TriggerContext{Unresolvable: map[string]bool{"5": true}, LastSpoke: map[string]int{"1": 9, "4": 4}}
	check := func(what string, want ...string) {
		t.Helper()
		for _, mode := range []string{ResponseParallel, ResponseSequential, ResponseGrouped} {
			p.ResponseMode = mode
			sel := SelectParty(p, tc)
			if got := selectionIDs(sel.Members); !slices.Equal(got, want) {
				t.Errorf("%s, %s = %v, want %v", what, mode, got, want)
			}
			if len(sel.PresenceChanges) != 0 || len(sel.Members) > 0 && sel.Members[0].TriggerMode == TriggerModeSticky {
				t.Errorf("%s, %s touches who is in the scene: %+v", what, mode, sel)
			}
		}
	}
	check("off")
	p.Fallback = FallbackLongestWaiting
	check("never spoke goes first", "3")
	tc.LastSpoke["3"] = 7
	check("longest ago", "4")
	delete(tc.LastSpoke, "1")
	delete(tc.LastSpoke, "3")
	check("the list breaks ties", "1")
	tc.Story = heard("A storm rises")
	check("a trigger fired", "4")
}

// A story of user messages and replies; the last one is the reply just written.
func storyOf(last map[string]int, texts ...string) TriggerContext {
	turns := make([]lore.Turn, len(texts))
	for i, text := range texts {
		role := "user"
		if (len(texts)-1-i)%2 == 0 {
			role = "assistant"
		}
		turns[i] = lore.Turn{Role: role, Text: text}
	}
	return TriggerContext{Story: lore.Context{
		Chat: turns, ReplyCount: lore.UniverseReplyCount(turns) - 1, LastPlaced: last,
	}}
}

func TestKeywordReadsAsManyMessagesAsSet(t *testing.T) {
	m := Member{ID: "1", Enabled: true, Triggers: []string{"keyword:storm"}}
	texts := []string{"a storm", "go on", "calm", "the storm is over", "calm again"}
	for turns, want := range map[int]bool{0: false, 1: false, 2: true} {
		m.MatchTurns = turns
		if got := memberFires(m, storyOf(nil, texts...), nil); got != want {
			t.Errorf("match_turns %d fires %v, want %v", turns, got, want)
		}
	}
	m.MatchTurns = 1
	if !memberFires(m, storyOf(nil, "go on", "The STORM breaks"), nil) {
		t.Error("the newest reply does not fire")
	}
	near := storyOf(nil, "go on", "they talk of lightening")
	m.Triggers = []string{"keyword:lightning"}
	if memberFires(m, near, nil) {
		t.Error("a near spelling fires without fuzzy")
	}
	m.Fuzzy = true
	if !memberFires(m, near, nil) {
		t.Error("a near spelling does not fire with fuzzy")
	}
	m.Triggers = []string{"keyword:dragon egg"}
	for order, want := range map[string]bool{"any_order": true, "in_order": false, "phrase": false} {
		m.WordOrder = order
		if got := memberFires(m, storyOf(nil, "go on", "an egg lies beside the dragon"), nil); got != want {
			t.Errorf("%s fires %v, want %v", order, got, want)
		}
	}
}

// Once a member spoke, the text up to then is used up; a cooldown also uses up
// what is written while it runs.
func TestMemberCooldown(t *testing.T) {
	m := Member{ID: "1", Enabled: true, MatchTurns: 9, Triggers: []string{"keyword:storm"}}
	// Turn 1 fired. LastPlaced counts the replies before that turn.
	last := map[string]int{"1": 0}
	old := []string{"go", "a storm"}
	for _, tc := range []struct {
		name     string
		cooldown int
		later    []string
		want     bool
	}{
		{"old text", 0, []string{"go", "calm"}, false},
		{"new text", 0, []string{"go", "a storm"}, true},
		{"new text of the user", 0, []string{"a storm?", "calm"}, true},
		{"during the cooldown", 1, []string{"go", "a storm"}, false},
		{"text from the cooldown", 1, []string{"go", "a storm", "go", "calm"}, false},
		{"text after the cooldown", 1, []string{"go", "a storm", "go", "a storm"}, true},
		{"longer cooldown", 2, []string{"go", "a storm", "go", "a storm"}, false},
	} {
		m.Cooldown = tc.cooldown
		if got := memberFires(m, storyOf(last, append(append([]string{}, old...), tc.later...)...), nil); got != tc.want {
			t.Errorf("%s: fires %v, want %v", tc.name, got, tc.want)
		}
	}
	// Every other trigger waits as well, without a roll.
	m.Cooldown = 1
	rolls := 0
	roll := func() float64 { rolls++; return 0 }
	for _, triggers := range [][]string{nil, {"always"}, {"turn:any:1"}, {"probability:1"}} {
		m.Triggers = triggers
		tc := storyOf(last, "go", "calm", "go", "calm")
		tc.Counts = TurnCounts{Any: 1}
		if memberFires(m, tc, roll) {
			t.Errorf("%v fires during the cooldown", triggers)
		}
		tc = storyOf(last, "go", "calm", "go", "calm", "go", "calm")
		tc.Counts = TurnCounts{Any: 1}
		if !memberFires(m, tc, roll) {
			t.Errorf("%v does not fire after the cooldown", triggers)
		}
	}
	if rolls != 1 {
		t.Errorf("%d rolls, want 1", rolls)
	}
	// Who stays in the scene replies every turn, whatever the cooldown.
	m.Triggers, m.TriggerMode, m.Present = []string{"keyword:storm"}, TriggerModeSticky, true
	if got := SelectParty(Party{Members: []Member{m}}, storyOf(last, "go", "calm", "go", "calm")); len(got.Members) != 1 {
		t.Error("a member in the scene is held back by its cooldown")
	}
}

func TestPutMemberSearchSettings(t *testing.T) {
	ctx := context.Background()
	env := newPartyEnv(t)
	env.createChat("chat1")
	put := func(in MemberInput) (Party, error) {
		p, err := env.mgr.Get(ctx, "chat1")
		if err != nil {
			t.Fatal(err)
		}
		return env.mgr.Put(ctx, "chat1", PutInput{ExpectedRevision: p.Revision, Fallback: FallbackNone, Order: OrderRoster,
			ResponseMode: ResponseParallel, UniverseReaction: UniverseReactionOff, Members: []MemberInput{in}})
	}
	check := func(p Party, err error, turns int, fuzzy bool, order string, cooldown int) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		if m := p.Members[0]; m.MatchTurns != turns || m.Fuzzy != fuzzy || m.WordOrder != order || m.Cooldown != cooldown {
			t.Fatalf("member = %+v", m)
		}
	}
	p, err := put(MemberInput{Name: "Ann"})
	check(p, err, 1, true, "any_order", 0)
	turns, fuzzy, order, cooldown := 3, false, "in_order", 2
	p, err = put(MemberInput{ID: "1", Name: "Ann", MatchTurns: &turns, Fuzzy: &fuzzy, WordOrder: &order, Cooldown: &cooldown})
	check(p, err, 3, false, "in_order", 2)
	p, err = put(MemberInput{ID: "1", Name: "Ann"})
	check(p, err, 3, false, "in_order", 2)
	p, err = env.mgr.Get(ctx, "chat1")
	check(p, err, 3, false, "in_order", 2)
	zero, negative, unknown := 0, -1, "backwards"
	for _, in := range []MemberInput{{ID: "1", Name: "Ann", MatchTurns: &zero}, {ID: "1", Name: "Ann", Cooldown: &negative}, {ID: "1", Name: "Ann", WordOrder: &unknown}} {
		if _, err := put(in); !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("%+v = %v, want validation", in, err)
		}
	}
}
