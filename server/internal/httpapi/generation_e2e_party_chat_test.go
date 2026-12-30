package httpapi_test

import (
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/universe"
)

// newPartyChat creates a party chat over HTTP. Members in muted never speak.
func (f *e2eFixture) newPartyChat(t *testing.T, name string, muted string, names ...string) (chatID string, ids map[string]string) {
	t.Helper()
	return f.newPartyChatIn(t, name, "", muted, names...)
}

// newPartyChatIn is newPartyChat in the first scenario of a universe.
func (f *e2eFixture) newPartyChatIn(t *testing.T, name, universeID, muted string, names ...string) (chatID string, ids map[string]string) {
	t.Helper()
	scenario := ""
	if universeID != "" {
		scenario = "night"
	}
	resp := f.h.jsonReq(t, f.client, http.MethodPost, "/chats", map[string]any{
		"name": name, "type": "party", "universe_id": universeID, "scenario": scenario, "connection_id": f.conn.ID, "promptbook_refs": []string{},
	})
	resp.expect(t, http.StatusOK)
	var created httpapi.ChatResponse
	resp.decode(t, &created)
	var members []map[string]any
	for _, n := range names {
		m := e2ePartyMember(n, "", false, []string{"probability:0"})
		m["enabled"] = n != muted
		members = append(members, m)
	}
	ids = map[string]string{}
	for _, m := range f.putParty(t, created.Chat.ID, "parallel", "grouped", members).Members {
		ids[m.Name] = m.ID
	}
	return created.Chat.ID, ids
}

func (f *e2eFixture) nextSpeaker(t *testing.T, chatID string, passed map[string]string) httpapi.PartyNextResponse {
	t.Helper()
	resp := f.h.jsonReq(t, f.client, http.MethodPost, "/chats/"+chatID+"/party/next", map[string]any{"passed": passed})
	resp.expect(t, http.StatusOK)
	var out httpapi.PartyNextResponse
	resp.decode(t, &out)
	return out
}

// A long run without the user: two members who always name each other do not
// shut out the rest, nobody speaks twice in a row, a silent member is not
// asked after every message, and the prompt stays inside the context.
func TestPartyChatLongRun(t *testing.T) {
	f := newE2EFixture(t)
	chatID, ids := f.newPartyChat(t, "Long run", "Eve", "Alice", "Bob", "Cara", "Dan", "Eve")
	base := f.fake.RequestCount()
	f.partyFlowJob(t, chatID, "send", map[string]any{"text": "MARK-user Hello everyone."}, "send")
	if f.fake.RequestCount() != base {
		t.Fatal("the user's message asked a model")
	}
	filler := strings.Repeat("The rain keeps on and the fire burns low while they talk. ", 12)
	lines := map[string]string{"Alice": "Bob, listen.", "Bob": "Alice, no.", "Dan": "Whatever you say."}
	passed, spoke, calls := map[string]string{}, map[string]int{}, map[string]int{}
	var order []string
	const rounds = 60
	longest := 0
	for i := 0; i < rounds; i++ {
		next := f.nextSpeaker(t, chatID, passed)
		if next.MemberID == "" || next.MemberID != ids[next.Name] {
			t.Fatalf("step %d: next = %+v", i, next)
		}
		calls[next.Name]++
		text := fmt.Sprintf("MARK-%d %s %s", i, lines[next.Name], filler)
		silent := next.Name == "Cara" && calls["Cara"]%2 == 0
		if silent {
			text = `<turn character="Cara"></turn>`
		}
		f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: text}}})
		before := len(order)
		job := f.partyFlowJob(t, chatID, "party", map[string]any{
			"member_ids": []string{next.MemberID}, "after_row_id": next.AfterRowID}, fmt.Sprintf("step-%d", i))
		if job.State != "done" {
			t.Fatalf("step %d: job = %+v", i, job)
		}
		prompt := f.fake.LastRequest().AllMessageText()
		longest = max(longest, len(prompt))
		if before > 0 && !strings.Contains(prompt, order[before-1]) {
			t.Fatalf("step %d: the prompt misses the newest message", i)
		}
		if !strings.Contains(prompt, "conversation between equals") {
			t.Fatalf("step %d: not the party chat instruction", i)
		}
		if silent {
			passed[next.MemberID] = next.AfterRowID
			continue
		}
		order = append(order, fmt.Sprintf("MARK-%d ", i))
		spoke[next.Name]++
	}
	rows := f.dbRows(t, chatID)
	if len(rows) != len(order)+1 {
		t.Fatalf("%d rows, want %d", len(rows), len(order)+1)
	}
	names := make([]string, 0, len(rows))
	for i, row := range rows[1:] {
		if row.MemberID == rows[i].MemberID {
			t.Fatalf("%s wrote twice in a row", row.Author)
		}
		names = append(names, row.Author)
	}
	t.Logf("order: %s", strings.Join(names, " "))
	t.Logf("replies %v, asked %v, longest prompt %d chars of about %d", spoke, calls, longest, 8192*4)
	if spoke["Eve"] != 0 || spoke["Cara"] < 4 || spoke["Dan"] < 6 || spoke["Alice"] < spoke["Dan"] {
		t.Fatalf("replies = %v", spoke)
	}
	last := f.fake.LastRequest().AllMessageText()
	if strings.Contains(last, "MARK-0 ") || longest > 8192*5 {
		t.Fatalf("a long run is never shortened: %d chars", longest)
	}
}

// Forty turns with a world that wants to speak every five messages and at every
// word of rain: it takes its turns and crowds nobody out.
func TestPartyChatLongRunWithWorld(t *testing.T) {
	f := newE2EFixture(t)
	chatID, _ := f.newPartyChat(t, "World", "", "Alice", "Bob", "Cara")
	f.patchSettings(t, chatID, map[string]any{
		"party.chat.world": true, "party.chat.world_triggers": []string{"turn:any:5", "keyword:rain"}})
	f.partyFlowJob(t, chatID, "send", map[string]any{"text": "Hello everyone."}, "send")
	spoke := map[string]int{}
	var order []string
	for i := 0; i < 40; i++ {
		next := f.nextSpeaker(t, chatID, nil)
		who, text := next.MemberID, "Alice and Bob, hear the rain."
		payload := map[string]any{"after_row_id": next.AfterRowID, "member_ids": []string{who}}
		if i >= 20 {
			text = "Nothing happens."
		}
		if who == party.WorldID {
			text = "A shutter bangs."
			payload = map[string]any{"after_row_id": next.AfterRowID, "world": true}
		}
		f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: text}}})
		if job := f.partyFlowJob(t, chatID, "party", payload, fmt.Sprintf("step-%d", i)); job.State != "done" {
			t.Fatalf("step %d: job = %+v", i, job)
		}
		spoke[next.Name]++
		order = append(order, who)
	}
	last := -10
	for i, who := range order {
		if i > 0 && who == order[i-1] {
			t.Fatalf("step %d: %s wrote twice in a row", i, who)
		}
		if who != party.WorldID {
			continue
		}
		if room := i - last - 1; room < 3 || (i > 22 && room != 5) {
			t.Fatalf("step %d: %d messages since the world's last turn: %v", i, room, order)
		}
		last = i
	}
	t.Logf("replies %v", spoke)
	if spoke["Alice"] < 8 || spoke["Bob"] < 8 || spoke["Cara"] < 8 {
		t.Fatalf("replies = %v", spoke)
	}
}

// What a party chat refuses, and what the newest message allows.
func TestPartyChatRules(t *testing.T) {
	f := newE2EFixture(t)
	chatID, ids := f.newPartyChat(t, "Rules", "", "Alice", "Bob")
	f.partyFlowJob(t, chatID, "send", map[string]any{"text": "Hello"}, "send")
	ask := func(name, text, key string) string {
		f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: text}}})
		f.partyFlowJob(t, chatID, "party", askPayload(ids[name]), key)
		rows := f.dbRows(t, chatID)
		return rows[len(rows)-1].ID
	}
	first, second := ask("Alice", "One", "ask-1"), ask("Bob", "Two", "ask-2")

	f.submitAction(t, chatID, "continue", map[string]any{}, "no-continue").expect(t, http.StatusBadRequest)
	f.submitAction(t, chatID, "regenerate", map[string]any{}, "no-regenerate").expect(t, http.StatusBadRequest)
	f.submitAction(t, chatID, "party", map[string]any{}, "no-party").expect(t, http.StatusBadRequest)

	f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: "Two again"}}})
	if job := f.partyFlowJob(t, chatID, "regenerate", map[string]any{"row_id": second}, "newest"); job.State != "done" {
		t.Fatalf("job = %+v", job)
	}
	if text := f.fake.LastRequest().AllMessageText(); strings.Contains(text, "Two") || !strings.Contains(text, "One") {
		t.Fatalf("the prompt of a new version:\n%s", text)
	}
	base := f.fake.RequestCount()
	if job := f.partyFlowJob(t, chatID, "regenerate", map[string]any{"row_id": first}, "older"); job.State != "error" {
		t.Fatalf("an older reply was written again: %+v", job)
	}
	stale := askPayload(ids["Alice"])
	stale["after_row_id"] = first
	if job := f.partyFlowJob(t, chatID, "party", stale, "stale"); job.State != "error" || f.fake.RequestCount() != base {
		t.Fatalf("a stale ask ran: %+v", job)
	}

	settings, err := f.sp.Chat.GetSettings(f.ctx, chatID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.sp.Chat.PatchSettings(f.ctx, chatID, settings.Revision, map[string]any{"chat_type": "story"}, nil); err == nil {
		t.Fatal("the chat type changed after creation")
	}
	f.patchSettings(t, chatID, map[string]any{"party.chat.reading_speed": 300, "party.chat.reply_limit": 5, "party.chat.wait_for_me": true, "party.chat.cut_on_pause": true})
	if _, err := f.sp.Chat.PatchSettings(f.ctx, chatID, settings.Revision+1, map[string]any{"party.chat.reading_speed": -1}, nil); err == nil {
		t.Fatal("a negative reading speed was taken")
	}
	story := f.newChat(t, "Story")
	f.h.jsonReq(t, f.client, http.MethodPost, "/chats/"+story+"/party/next", map[string]any{}).expect(t, http.StatusBadRequest)
}

func (f *e2eFixture) newWorldCard(t *testing.T) string {
	t.Helper()
	card, err := f.sp.Universes.Create(f.ctx, universe.CardInput{Name: "Frozen Harbor", Data: universe.CardData{
		Instructions: []universe.InstructionSet{
			{Name: "setting", Instructions: "You are the narrator. The harbor never thaws.", DefaultToggle: true},
			{Name: "own", Instructions: "Only the world reads this.", DefaultToggle: true, Scope: []string{"universe"}},
		},
		Scenarios: []universe.Scenario{{Name: "night", Instruction: "The scenario is a long night.",
			Greetings: []string{"Lamps burn on the pier.", "The pier is dark."}}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	return card.ID
}

// Somebody answers the user: silence is offered only once a member has, and
// never to one the user picked. An answer without any text is an error.
func TestPartyChatAnswersTheUser(t *testing.T) {
	f := newE2EFixture(t)
	chatID, ids := f.newPartyChat(t, "Answers", "", "Alice", "Bob")
	const mayPass, answers = "has nothing to add", "acts or speaks in this response"
	ask := func(name, text, key string, queued bool) string {
		payload := askPayload(ids[name])
		if queued {
			rows := f.dbRows(t, chatID)
			payload["after_row_id"] = rows[len(rows)-1].ID
		}
		f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: text}}})
		f.partyFlowJob(t, chatID, "party", payload, key)
		return f.fake.LastRequest().AllMessageText()
	}
	check := func(who, prompt, want, not string) {
		t.Helper()
		if !strings.Contains(prompt, want) || strings.Contains(prompt, not) {
			t.Errorf("%s: the prompt should hold %q and not %q", who, want, not)
		}
	}
	f.partyFlowJob(t, chatID, "send", map[string]any{"text": "Hello"}, "send")
	prompt := ask("Alice", `<turn character="Alice"></turn>`, "silent", true)
	check("the first asked", prompt, answers, mayPass)
	prompt = ask("Bob", "Hi.", "answers", true)
	check("the next after a silent one", prompt, answers, mayPass)
	prompt = ask("Alice", "Well.", "free", true)
	check("after an answer", prompt, mayPass, answers)
	prompt = ask("Bob", "Yes.", "picked", false)
	check("picked by the user", prompt, answers, mayPass)
	rows := f.dbRows(t, chatID)
	before, emptyAsk := len(rows), askPayload(ids["Alice"])
	emptyAsk["after_row_id"] = rows[len(rows)-1].ID
	ask("Alice", " ", "empty", true)
	var action httpapi.ActionResponse
	f.submitAction(t, chatID, "party", emptyAsk, "empty").decode(t, &action)
	if !strings.Contains(fmt.Sprint(action.Outcome["attempt_errors"]), "empty reply") || action.Outcome["silent"] != nil || len(f.dbRows(t, chatID)) != before {
		t.Errorf("an empty answer of the provider passes for silence: %+v", action.Outcome)
	}
}

// The universe of a party chat is the setting: every member reads it, none is
// told to respond as it, and it writes only when the user asks for that.
func TestPartyChatWorld(t *testing.T) {
	f := newE2EFixture(t)
	chatID, ids := f.newPartyChatIn(t, "World", f.newWorldCard(t), "", "Alice", "Bob")
	if job := f.partyFlowJob(t, chatID, "send", map[string]any{"text": "Hello"}, "send"); job.Work != "message" {
		t.Errorf("sending is named %q", job.Work)
	}
	run := func(payload map[string]any, text, key string) string {
		f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: text}}})
		want := "party_reply"
		if payload["world"] == true {
			want = "world"
		}
		if job := f.partyFlowJob(t, chatID, "party", payload, key); job.State != "done" || job.Work != want || job.Kind != "reply" {
			t.Fatalf("%s: job = %+v", key, job)
		}
		return f.fake.LastRequest().AllMessageText()
	}
	const respondAs, pacing, framing, turn = "Respond to all actions/dialog of", "Never advance the scene while responding.", "instructions written for a narrator", "the turn of the world around them"
	check := func(who, prompt string, want, not []string) {
		t.Helper()
		for _, text := range want {
			if !strings.Contains(prompt, text) {
				t.Errorf("the prompt of %s misses %q", who, text)
			}
		}
		for _, text := range not {
			if strings.Contains(prompt, text) {
				t.Errorf("the prompt of %s holds %q", who, text)
			}
		}
	}
	setting := []string{"The harbor never thaws.", "The scenario is a long night."}
	check("a member", run(askPayload(ids["Alice"]), "The lamp went out.", "alice"),
		append(setting, framing), []string{respondAs, pacing, turn, "Only the world reads this."})
	check("the world", run(map[string]any{"world": true}, "Wind rattles the door.", "world"),
		append(setting, turn, "Alice, Bob and", "Only the world reads this."), []string{respondAs, pacing, framing})
	rows := f.dbRows(t, chatID)
	last := rows[len(rows)-1]
	if last.Origin != "universe" || last.MemberID != "" || last.Text != "Wind rattles the door." {
		t.Fatalf("row = %+v", last)
	}
	f.patchSettings(t, chatID, map[string]any{"party.chat.world": true, "party.chat.world_triggers": []string{"turn:any:2"}})
	if next := f.nextSpeaker(t, chatID, nil); next.AfterRowID != last.ID || next.Name != "Bob" {
		t.Fatalf("next = %+v", next)
	}
	run(askPayload(ids["Bob"]), "Cold.", "bob")
	run(askPayload(ids["Alice"]), "Very.", "alice-2")
	if next := f.nextSpeaker(t, chatID, nil); next.MemberID != party.WorldID {
		t.Fatalf("the world is due, next = %+v", next)
	}
	settings, err := f.sp.Chat.GetSettings(f.ctx, chatID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.sp.Chat.PatchSettings(f.ctx, chatID, settings.Revision, map[string]any{"party.chat.world_triggers": []string{"always"}}, nil); err == nil {
		t.Error("a trigger that never rests was taken")
	}
	story := f.newChat(t, "Story")
	f.submitAction(t, story, "party", map[string]any{"world": true}, "no-world").expect(t, http.StatusBadRequest)
}

// The greeting opens a party chat too: another one can be swiped to, the
// members read the one that is shown, and none is written for.
func TestPartyChatGreeting(t *testing.T) {
	f := newE2EFixture(t)
	chatID, ids := f.newPartyChatIn(t, "Greeting", f.newWorldCard(t), "", "Alice", "Bob")
	if rows := f.dbRows(t, chatID); len(rows) != 1 || rows[0].Text != "Lamps burn on the pier." {
		t.Fatalf("rows = %+v", rows)
	}
	f.patchSettings(t, chatID, map[string]any{"greeting_index": 1})
	if next := f.nextSpeaker(t, chatID, nil); next.Name == "" {
		t.Fatal("nobody can start after the greeting")
	}
	f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: "Who put them out?"}}})
	f.partyFlowJob(t, chatID, "party", askPayload(ids["Alice"]), "alice")
	prompt := f.fake.LastRequest().AllMessageText()
	if !strings.Contains(prompt, "The pier is dark.") || strings.Contains(prompt, "Lamps burn") {
		t.Fatalf("the prompt has not the greeting shown:\n%s", prompt)
	}
}

// How often the world comes starts from the profile, can be chosen when the
// chat is made, and then belongs to the chat; Auto follows who takes turns.
func TestPartyChatWorldDefaults(t *testing.T) {
	f := newE2EFixture(t)
	profile := func(patch map[string]any) error {
		snap, err := f.sp.Profile.Get(f.ctx)
		if err != nil {
			t.Fatal(err)
		}
		_, err = f.sp.Profile.Patch(f.ctx, snap.Revision, patch, nil)
		return err
	}
	if err := profile(map[string]any{"party.chat.world_triggers": []string{"always"}}); err == nil {
		t.Error("the profile took a trigger no chat can have")
	}
	if err := profile(map[string]any{"party.chat.world": true}); err != nil {
		t.Fatal(err)
	}
	create := func(settings map[string]any) (string, *apiResponse) {
		resp := f.h.jsonReq(t, f.client, http.MethodPost, "/chats", map[string]any{
			"name": "World", "type": "party", "universe_id": "", "scenario": "", "connection_id": f.conn.ID, "promptbook_refs": []string{}, "settings": settings,
		})
		var out httpapi.ChatResponse
		if resp.Status == http.StatusOK {
			resp.decode(t, &out)
		}
		return out.Chat.ID, resp
	}
	world := func(chatID string) string {
		own, err := f.sp.Chat.GetSettings(f.ctx, chatID)
		if err != nil {
			t.Fatal(err)
		}
		return fmt.Sprint(own.Values["party.chat.world"], own.Values["party.chat.world_triggers"])
	}
	copied, _ := create(nil)
	chosen, _ := create(map[string]any{"party.chat.world_triggers": []string{"turn:party:3"}})
	if err := profile(map[string]any{"party.chat.world": false}); err != nil {
		t.Fatal(err)
	}
	if world(copied) != "true [turn:party:1]" || world(chosen) != "true [turn:party:3]" {
		t.Fatalf("chats hold %q and %q", world(copied), world(chosen))
	}
	for _, bad := range []map[string]any{{"party.chat.world_triggers": []string{"always"}}, {"universe_id": "x"}, {"connection_id": "x"}, {"party.response_connection_id": "gone"}} {
		if _, resp := create(bad); resp.Status != http.StatusBadRequest {
			t.Errorf("settings %v: status %d", bad, resp.Status)
		}
	}

	chatID, _ := f.newPartyChat(t, "Auto", "Dan", "Alice", "Bob", "Cara", "Dan")
	f.patchSettings(t, chatID, map[string]any{"party.chat.world": true})
	f.partyFlowJob(t, chatID, "send", map[string]any{"text": "Hello."}, "one")
	f.partyFlowJob(t, chatID, "send", map[string]any{"text": "Anyone?"}, "two")
	if next := f.nextSpeaker(t, chatID, nil); next.MemberID == party.WorldID {
		t.Fatal("the world came before a round of the three who take turns")
	}
	f.partyFlowJob(t, chatID, "send", map[string]any{"text": "Well."}, "three")
	if next := f.nextSpeaker(t, chatID, nil); next.MemberID != party.WorldID {
		t.Fatalf("a round is over, next = %+v", next)
	}
}

// Off stage a member waits for a trigger, comes on with its reply, and leaves
// again with OFFSTAGE. Reply now changes none of it.
func TestPartyChatStage(t *testing.T) {
	f := newE2EFixture(t)
	chatID, _ := f.newPartyChat(t, "Stage", "", "Alice")
	bob := e2ePartyMember("Bob", "", false, []string{"keyword:storm"})
	bob["trigger_mode"] = "sticky"
	quiet := e2ePartyMember("Quiet", "", false, []string{})
	ids := map[string]string{}
	for _, m := range f.putParty(t, chatID, "parallel", "off", []map[string]any{e2ePartyMember("Alice", "", false, []string{"turn:any:1"}), bob, quiet}).Members {
		ids[m.Name] = m.ID
	}
	inLine := func(who string) bool {
		return slices.ContainsFunc(f.nextSpeaker(t, chatID, nil).Line, func(c httpapi.PartyCandidateResponse) bool { return c.MemberID == ids[who] })
	}
	present := func() bool {
		roster, err := f.sp.Party.Get(f.ctx, chatID)
		if err != nil {
			t.Fatal(err)
		}
		i := slices.IndexFunc(roster.Members, func(m party.Member) bool { return m.ID == ids["Bob"] })
		return roster.Members[i].Present
	}
	reply := func(text, key string, inTurn bool) string {
		payload := askPayload(ids["Bob"])
		if inTurn {
			rows := f.dbRows(t, chatID)
			payload["after_row_id"] = rows[len(rows)-1].ID
		}
		f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: text}}})
		f.partyFlowJob(t, chatID, "party", payload, key)
		return f.fake.LastRequest().AllMessageText()
	}
	f.partyFlowJob(t, chatID, "send", map[string]any{"text": "Hello"}, "hello")
	if inLine("Bob") || inLine("Quiet") {
		t.Error("a member off stage, or one without triggers, is in line")
	}
	reply("Someone called?", "asked", false)
	if present() {
		t.Error("Reply now brought him on stage")
	}
	f.partyFlowJob(t, chatID, "send", map[string]any{"text": "A storm is coming."}, "storm")
	if !inLine("Bob") {
		t.Fatal("his keyword did not call him")
	}
	reply("I am here.", "enters", true)
	if !present() || !inLine("Bob") {
		t.Fatal("he did not come on stage with his reply")
	}
	if prompt := reply("OFFSTAGE", "leaves", true); !strings.Contains(prompt, "has left the scene") {
		t.Error("nothing told him how to leave")
	}
	if present() || inLine("Bob") {
		t.Error("he is still on stage")
	}
}

// The user's message is written at once while the provider rests after errors:
// no model has a part in it.
func TestPartyChatMessageDoesNotWaitForTheProvider(t *testing.T) {
	f := newE2EFixture(t)
	chatID, _ := f.newPartyChat(t, "Resting", "", "Alice")
	snapshot, err := f.sp.Providers.ResolveConnection(f.ctx, f.conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	if wait := f.sp.Generation.NoteThrottle(snapshot.ProviderIdentityKey, time.Minute, true); wait < 10*time.Second {
		t.Fatalf("the provider rests for %v only", wait)
	}
	f.partyFlowJob(t, chatID, "send", map[string]any{"text": "Is anyone there?"}, "send")
	if rows := f.dbRows(t, chatID); len(rows) != 1 {
		t.Fatalf("%d messages, want the one of the user", len(rows))
	}
}
