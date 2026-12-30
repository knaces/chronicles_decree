package generation

import (
	"context"
	"maps"
	"reflect"
	"strings"
	"testing"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/macros"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/regex"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

type gateEvent struct {
	retract int
	delta   string
}

// recordingSink mirrors the core job's provisional rollup: deltas append and
// retracts remove exact rune counts.
type recordingSink struct {
	provisional string
	events      []gateEvent
	flushes     int
}

func (s *recordingSink) emitDelta(_ string, text string) {
	if text == "" {
		return
	}
	s.provisional += text
	s.events = append(s.events, gateEvent{delta: text})
}

func (s *recordingSink) emitRetract(_ string, runes int) {
	r := []rune(s.provisional)
	if runes > len(r) {
		runes = len(r)
	}
	s.provisional = string(r[:len(r)-runes])
	s.events = append(s.events, gateEvent{retract: runes})
}

func (s *recordingSink) flushDeltas() { s.flushes++ }

func TestStreamGateDeltaRetractRuneExact(t *testing.T) {
	sink := &recordingSink{}
	gate := newStreamGate(nil, nil, regex.TargetToUserResponse, false, sink, "main")

	// Multi-byte final correction: shrink back to a common rune prefix and
	// emit the replacement suffix; retract counts exact runes.
	gate.Update("zażółć")
	if sink.provisional != "zażółć" {
		t.Fatalf("provisional after update = %q", sink.provisional)
	}
	gate.Update("zażółć gęślą")
	if sink.provisional != "zażółć gęślą" {
		t.Fatalf("provisional after growth = %q", sink.provisional)
	}
	gate.FinalSync("za")
	if sink.provisional != "za" {
		t.Fatalf("provisional after final shrink = %q, want za", sink.provisional)
	}
	gate.Flush()
	if sink.flushes == 0 {
		t.Fatal("Flush did not flush deltas")
	}
	var retracted int
	for _, ev := range sink.events {
		retracted += ev.retract
	}
	if retracted != len([]rune("żółć gęślą")) {
		t.Fatalf("retracted runes = %d, want %d", retracted, len([]rune("żółć gęślą")))
	}

	// Non-prefix overwrite retracts to the longest common prefix then emits
	// the suffix.
	sink2 := &recordingSink{}
	gate2 := newStreamGate(nil, nil, regex.TargetToUserResponse, false, sink2, "main")
	gate2.Update("abc")
	sink2.events = nil
	gate2.FinalSync("abX")
	if sink2.provisional != "abX" {
		t.Fatalf("provisional non-prefix = %q, want abX", sink2.provisional)
	}
	if len(sink2.events) != 2 || sink2.events[0].retract != 1 || sink2.events[1].delta != "X" {
		t.Fatalf("events = %+v, want retract 1 then delta X", sink2.events)
	}
}

func TestStreamGateHidesActionTagsAndPartialMarkup(t *testing.T) {
	actions := commands.NewActionRegistry()
	if err := actions.Register(commands.ActionTag{Tag: "state"}); err != nil {
		t.Fatalf("Register state: %v", err)
	}
	sink := &recordingSink{}
	gate := newStreamGate(nil, actions, regex.TargetToUserResponse, false, sink, "main")

	gate.Update("Hello <sta")
	if sink.provisional != "Hello" {
		t.Fatalf("partial tag provisional = %q, want Hello", sink.provisional)
	}
	gate.Update("Hello <state>secret")
	if sink.provisional != "Hello" {
		t.Fatalf("open tag provisional = %q, want Hello", sink.provisional)
	}
	gate.Update("Hello <state>secret</state> world")
	if sink.provisional != "Hello  world" {
		t.Fatalf("closed tag provisional = %q, want %q", sink.provisional, "Hello  world")
	}
	// Unknown tags remain visible.
	gate.Update("Hello <other>x</other>")
	if sink.provisional != "Hello <other>x</other>" {
		t.Fatalf("unknown tag provisional = %q", sink.provisional)
	}
}

func TestStreamGateResponseBoundaryAndWrappers(t *testing.T) {
	engine, errs := regex.Compile([]regex.Rule{{
		Name: "tagged", Find: "secret", Replace: "hidden",
		Targets:       []string{regex.TargetToUserResponse},
		BoundaryBegin: `<x>`, BoundaryEnd: `</x>`,
	}})
	if len(errs) != 0 {
		t.Fatalf("compile: %v", errs)
	}
	sink := &recordingSink{}
	gate := newStreamGate(engine, nil, regex.TargetToUserResponse, true, sink, "main")

	gate.Update(`<turn character="Mira">Hi <x>sec`)
	if sink.provisional != "Hi" {
		t.Fatalf("wrapper/boundary provisional = %q, want Hi", sink.provisional)
	}
	gate.Update(`<turn character="Mira">Hi <x>secret</x> there</turn>`)
	if sink.provisional != "Hi <x>hidden</x> there" {
		t.Fatalf("final provisional = %q", sink.provisional)
	}
	gate.Update(`<tur`)
	if sink.provisional != "" {
		t.Fatalf("trailing wrapper partial should withhold all, got %q", sink.provisional)
	}
}

func TestProviderMessagesFinalRoleWithMain(t *testing.T) {
	payload := scroll.Payload{
		Blocks: []scroll.Block{
			{Source: scroll.SourceActionWriter, Role: "system", Text: "rule"},
			{Source: scroll.SourceFinalInstruction, Role: "user", Text: "instruct"},
		},
		Main: []scroll.Block{
			{Source: scroll.SourceTransientTurn, Role: "user", Text: "main line"},
		},
	}
	msgs := providerMessages(payload, scroll.RenderRules{FinalRole: "system"})
	if len(msgs) != 2 {
		t.Fatalf("messages = %d, want 2: %+v", len(msgs), msgs)
	}
	if msgs[0].Role != "system" || !strings.Contains(msgs[0].Content, "rule\n\ninstruct") {
		t.Fatalf("final role did not rewrite final instruction across main: %+v", msgs[0])
	}
	if msgs[1].Role != "user" || msgs[1].Content != "main line" {
		t.Fatalf("main message = %+v", msgs[1])
	}
}

func TestPartyPromptLayering(t *testing.T) {
	snap := scroll.Snapshot{
		Settings: scroll.ChatSettings{UserDisplayName: "Knace"},
		Card:     &scroll.Card{Name: "Eldoria"},
		Party: scroll.PartyRoster{
			Members: []scroll.PartyMember{
				{ID: "user", Name: "Knace", IsUser: true, Persona: "the player"},
				{ID: "1", Name: "Roster Mira", CharacterID: "c1"},
			},
			Names: map[string]string{"user": "Knace", "1": "Roster Mira"},
		},
		Characters: map[string]scroll.CharacterSheet{
			"c1": {ID: "c1", Name: "Sheet Mira", Description: "desc", DescriptionEntry: &lore.Entry{Home: "character", ID: "c1:description", Enabled: true}, Personality: "pers", Example: "example line"},
		},
		PartyPrompts: scroll.PartyPrompts{
			Pre:               "base-pre",
			Single:            "single {{party}}",
			SingleSticky:      "sticky-single",
			Group:             "group {{party}}",
			GroupSticky:       "sticky-group",
			Post:              "post",
			PostPiggyback:     "piggy-post",
			InstructionAppend: "profile-rule",
			MemberInfo:        "base-info",
			Example:           "base-example",
		},
	}
	member := party.Member{
		ID: "1", Name: "Stored Mira", CharacterID: "c1", TriggerMode: party.TriggerModeNormal,
		Overrides: map[string]any{party.OverrideInstructionAppend: "member-rule"},
	}

	pp := decoratePartyPrompts(snap, []party.Member{member}, false, false, false)
	if pp.Pre != "single {{party}}\n\nprofile-rule\n\nmember-rule" {
		t.Fatalf("individual pre = %q", pp.Pre)
	}
	if pp.Post != "post" {
		t.Fatalf("short post = %q, want post", pp.Post)
	}
	if want := []scroll.MemberFacts{{Name: "Roster Mira", Description: "desc",
		DescriptionRef: "character:c1:description", More: []string{"Personality: pers"}}}; pp.MemberInfo != "base-info" || !reflect.DeepEqual(pp.Members, want) {
		t.Fatalf("member info = %q %+v", pp.MemberInfo, pp.Members)
	}
	if pp.Example != "base-example" { // the sheet's own stands in the history
		t.Fatalf("example = %q", pp.Example)
	}

	piggy := decoratePartyPrompts(snap, []party.Member{member}, false, false, true)
	if piggy.Post != "piggy-post" {
		t.Fatalf("piggyback post = %q", piggy.Post)
	}

	stickyMember := member
	stickyMember.TriggerMode = party.TriggerModeSticky
	sticky := decoratePartyPrompts(snap, []party.Member{stickyMember}, false, true, false)
	if !strings.HasPrefix(sticky.Pre, "sticky-single\n\nprofile-rule\n\nmember-rule") {
		t.Fatalf("sticky pre = %q", sticky.Pre)
	}

	grouped := decoratePartyPrompts(snap, []party.Member{stickyMember}, true, true, false)
	if !strings.HasPrefix(grouped.Pre, "sticky-group\n\nprofile-rule\n\nmember-rule") {
		t.Fatalf("group sticky pre = %q", grouped.Pre)
	}
	groupedNormal := decoratePartyPrompts(snap, []party.Member{member}, true, false, false)
	if !strings.HasPrefix(groupedNormal.Pre, "group {{party}}\n\nprofile-rule\n\nmember-rule") {
		t.Fatalf("group normal pre = %q", groupedNormal.Pre)
	}

	// Snapshot inputs remain unchanged (copy-on-call decoration).
	if snap.PartyPrompts.Pre != "base-pre" || snap.PartyPrompts.Post != "post" {
		t.Fatalf("snapshot party prompts mutated: %+v", snap.PartyPrompts)
	}
	if snap.PartyPrompts.MemberInfo != "base-info" {
		t.Fatalf("snapshot member info mutated: %q", snap.PartyPrompts.MemberInfo)
	}
}

func TestPromptMacroValuesAndCommandExpansion(t *testing.T) {
	snap := scroll.Snapshot{
		Settings:   scroll.ChatSettings{UserDisplayName: "Knace", UniverseDisplayName: "Eldoria"},
		ImageModel: "img-model",
		Party: scroll.PartyRoster{
			Members: []scroll.PartyMember{
				{ID: "user", Name: "Knace", IsUser: true},
				{ID: "1", Name: "Mira"},
				{ID: "2", Name: "Bram"},
			},
			Names: map[string]string{"user": "Knace", "1": "Mira", "2": "Bram"},
		},
	}
	values := commandMacroValues(snap, "Mira, Bram")
	if values["user"] != "Knace" || values["universe"] != "Eldoria" || values["self"] != "Eldoria" ||
		values["party"] != "Mira, Bram" || values["image_model"] != "img-model" {
		t.Fatalf("values = %#v", values)
	}
	if values["allparty"] != "Knace, Mira, Bram" || values["allnotuser"] != "Mira, Bram" || values["firstnotuser"] != "Mira" {
		t.Fatalf("roster values = %#v", values)
	}
	got := macros.ExpandCommand("{{user}} {{universe}} {{firstnotuser}} {{party}} {{unknown}}", values)
	if got != "Knace Eldoria Mira Mira, Bram {{unknown}}" {
		t.Fatalf("expanded = %q", got)
	}
	roster, hasUser := snap.Party.DisplayNames()
	if !hasUser || strings.Join(roster, ",") != "Knace,Mira,Bram" {
		t.Fatalf("roster names = %v hasUser=%v", roster, hasUser)
	}
}

func TestParseTurnSectionsAndWrappers(t *testing.T) {
	raw := `intro <TURN character="Mira">  one  </TURN><turn character='Bram'>
two
</turn> tail`
	sections, outside := parseTurnSections(raw)
	if len(sections) != 2 {
		t.Fatalf("sections = %+v", sections)
	}
	if sections[0].Name != "Mira" || sections[0].Text != "one" {
		t.Fatalf("section 0 = %+v", sections[0])
	}
	if sections[1].Name != "Bram" || sections[1].Text != "two" {
		t.Fatalf("section 1 = %+v", sections[1])
	}
	if outside != "intro\n\ntail" {
		t.Fatalf("outside = %q, want %q", outside, "intro\n\ntail")
	}
	blank, _ := parseTurnSections(`<turn character="Mira"></turn>`)
	if len(blank) != 1 || blank[0].Text != "" {
		t.Fatalf("blank sections = %+v", blank)
	}
	unclosed, outside := parseTurnSections(`<turn character="Mira">partial`)
	if len(unclosed) != 0 || outside != `<turn character="Mira">partial` {
		t.Fatalf("unclosed = %+v outside=%q", unclosed, outside)
	}

	if got := stripPartyWrappersPartial(`a<turn character="Mira">b</turn>c<party_turn>d</party_turn>e`); got != "abcde" {
		t.Fatalf("strip wrappers = %q", got)
	}
	if got := stripPartyWrappersPartial("keep <tur"); got != "keep " {
		t.Fatalf("partial wrapper = %q, want %q", got, "keep ")
	}
	if got := stripPartyWrappersPartial("keep <table"); got != "keep <table" {
		t.Fatalf("unknown tag = %q, want kept", got)
	}
	if got := stripPartyWrapperTags(`<turn character="Mira">hello</turn>`); got != "hello" {
		t.Fatalf("strip final wrappers = %q", got)
	}
	if got := stripPartyWrapperTags(`<turn character="Mira">hello`); got != "hello" {
		t.Fatalf("strip unclosed open tag = %q", got)
	}
	if got := stripPartyWrapperTags("hello</turn>"); got != "hello" {
		t.Fatalf("strip closing tag alone = %q", got)
	}
}

func TestTriggerContextRows(t *testing.T) {
	rows := []chat.Row{
		{Role: "assistant", Origin: "greeting", Meta: chat.RowMeta{Phase: "greeting"}},
		{Role: "user"},
		{Role: "assistant", Meta: chat.RowMeta{Phase: "reply"}},
		{Role: "assistant", Origin: "party", MemberID: "1", Meta: chat.RowMeta{Phase: "party"}},
		{Role: "assistant", Origin: "universe", Meta: chat.RowMeta{Phase: "universe"}},
		{Role: "user"},
		{Role: "assistant", Meta: chat.RowMeta{Phase: "continue"}},
	}
	tc := triggerContextForRows("chat1", rows, "latest")
	if tc.Counts.Any != 3 || tc.Counts.Round != 3 || tc.Counts.Universe != 2 {
		t.Fatalf("counts = %+v, want Any/Round 3, Universe 2 (greeting boundary counts)", tc.Counts)
	}
	if tc.Story.Chat[len(tc.Story.Chat)-1].Text != "latest" || tc.Seed == 0 || tc.Rand != nil {
		t.Fatalf("trigger context = %+v", tc)
	}
	// Party replies after the newest reply are this turn's own: a regenerate
	// or Reply now must not change whose turn it is.
	if tc.LastSpoke["1"] != 4 {
		t.Fatalf("last spoke = %v, want member 1 at row 4", tc.LastSpoke)
	}
	spoken := append(append([]chat.Row(nil), rows...),
		chat.Row{Role: "assistant", Origin: "party", MemberID: "1", Meta: chat.RowMeta{Phase: "party"}},
		chat.Row{Role: "assistant", Origin: "party", MemberID: "2", Meta: chat.RowMeta{Phase: "party"}})
	if again := triggerContextForRows("chat1", spoken, "latest"); len(again.LastSpoke) != 1 || again.LastSpoke["1"] != 4 {
		t.Fatalf("last spoke after this turn's replies = %v", again.LastSpoke)
	}
	if retry := triggerContextForRows("chat1", rows, "latest"); retry.Seed != tc.Seed {
		t.Fatalf("same-turn retry seed = %d, want %d", retry.Seed, tc.Seed)
	}
	if otherChat := triggerContextForRows("chat2", rows, "latest"); otherChat.Seed == tc.Seed {
		t.Fatalf("different chat reused seed %d", tc.Seed)
	}
	nextTurn := append(append([]chat.Row(nil), rows...), chat.Row{Role: "user"})
	if later := triggerContextForRows("chat1", nextTurn, "latest"); later.Seed == tc.Seed {
		t.Fatalf("later turn reused seed %d", tc.Seed)
	}
}

// Members hear the user and the story, never another member or the world's
// reaction, and a reply the user asked for is not one of their own.
func TestTriggerContextStory(t *testing.T) {
	party := func(id string, asked bool) chat.Row {
		return chat.Row{Role: "assistant", Text: "party", Origin: "party", MemberID: id, Meta: chat.RowMeta{Phase: "party", Asked: asked}}
	}
	reply := chat.Row{Role: "assistant", Text: "reply", Meta: chat.RowMeta{Phase: "reply"}}
	rows := []chat.Row{
		{Role: "assistant", Text: "greeting", Origin: "greeting", Meta: chat.RowMeta{Phase: "greeting"}},
		{Role: "user", Text: "one"}, reply, party("1", false),
		{Role: "assistant", Text: "world", Origin: "universe", Meta: chat.RowMeta{Phase: "universe"}},
		{Role: "user", Text: "two"}, reply, party("2", false), party("1", true),
		{Role: "user", Text: "three"}, reply,
	}
	want := "greeting|one|reply|two|reply|three|latest"
	// This turn's own party replies change nothing, so a regenerate decides alike.
	for _, rows := range [][]chat.Row{rows, append(append([]chat.Row(nil), rows...), party("1", false), party("2", false))} {
		story := triggerContextForRows("chat1", rows, "latest").Story
		var texts []string
		for _, turn := range story.Chat {
			texts = append(texts, turn.Text)
		}
		if got := strings.Join(texts, "|"); got != want {
			t.Errorf("story = %s, want %s", got, want)
		}
		// Greeting, one and two were answered before this turn; member 1 spoke
		// by itself after one reply before its turn, member 2 after two.
		if story.ReplyCount != 3 || !maps.Equal(story.LastPlaced, map[string]int{"1": 1, "2": 2}) {
			t.Errorf("replies %d, last placed %v", story.ReplyCount, story.LastPlaced)
		}
	}
}

func TestStickyPresenceFollowsCommittedPartyRows(t *testing.T) {
	env := newTestEnv(t, envConfig{})
	chatID := env.newChat("sticky-settlement")
	pm := party.NewManager(env.store, env.bus, env.clock.Now, party.Hooks{})
	session, err := chat.AcquireExisting(context.Background(), env.store, chatID)
	if err != nil {
		t.Fatalf("acquire chat: %v", err)
	}
	if err := session.DB.Write(context.Background(), func(tx storage.Tx) error { return pm.InitTx(context.Background(), tx) }); err != nil {
		session.Release()
		t.Fatalf("initialize party: %v", err)
	}
	session.Release()
	if _, err := pm.Put(context.Background(), chatID, party.PutInput{
		ExpectedRevision: 1,
		User:             party.UserInput{Name: "User"},
		Order:            party.OrderRoster,
		ResponseMode:     party.ResponseGrouped,
		UniverseReaction: party.UniverseReactionOff,
		Members: []party.MemberInput{
			{Name: "A", TriggerMode: party.TriggerModeSticky, Triggers: []string{"probability:1"}},
			{Name: "B", TriggerMode: party.TriggerModeSticky, Triggers: []string{"probability:1"}},
		},
	}); err != nil {
		t.Fatalf("put party: %v", err)
	}
	env.mgr.party = pm
	call := phaseCall{
		kind:            "party",
		stage:           party.StageGroup,
		members:         []party.Member{{ID: "1"}, {ID: "2"}},
		presenceChanges: map[string]bool{"1": true, "2": true},
	}
	run := &replyRun{m: env.mgr, ctx: context.Background(), chatID: chatID}
	selection := func() party.Party {
		p, err := pm.Get(context.Background(), chatID)
		if err != nil {
			t.Fatalf("get party: %v", err)
		}
		return p
	}

	// Suppressed/failed output has no committed rows and cannot establish presence.
	run.applyPhaseSideEffects(call, phasePlanOut{}, nil)
	if p := selection(); p.Members[0].Present || p.Members[1].Present {
		t.Fatalf("empty settlement persisted presence: %+v", p.Members)
	}

	// Grouped partial settlement persists only the member whose row committed.
	run.applyPhaseSideEffects(call, phasePlanOut{}, []committedPhaseRow{{
		plan: phaseRowPlan{memberID: "1", input: chat.StageCommitInput{Origin: "party"}},
		row:  chat.Row{TurnOrdinal: 3},
	}})
	if p := selection(); !p.Members[0].Present || p.Members[1].Present {
		t.Fatalf("partial grouped settlement presence = [%v %v], want [true false]", p.Members[0].Present, p.Members[1].Present)
	}
}
