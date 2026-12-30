package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"reflect"
	"strings"
	"testing"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/universe"
)

// askedParty: Alice answers by herself, Bob is muted.
func (f *e2eFixture) askedParty(t *testing.T, name string, rows ...chat.RowInput) (string, []string) {
	t.Helper()
	chatID := f.newChat(t, name)
	var members []map[string]any
	for _, n := range []string{"Alice", "Bob"} {
		m := e2ePartyMember(n, "", false, []string{"probability:1"})
		m["enabled"] = n == "Alice"
		members = append(members, m)
	}
	var ids []string
	for _, m := range f.putParty(t, chatID, "parallel", "user", members).Members {
		ids = append(ids, m.ID)
	}
	for _, r := range rows {
		f.appendRow(t, chatID, r)
	}
	return chatID, ids
}

func askPayload(id string) map[string]any { return map[string]any{"member_ids": []string{id}} }

var mainAndParty = []map[string]any{{"stage": "main"}, {"stage": "party"}}

func TestRegenerateOrderAskedBeforeMain(t *testing.T) {
	f := newE2EFixture(t)
	chatID, ids := f.askedParty(t, "order", chatRow("user", "Scene"))
	f.queueTexts("Bob asked")
	f.partyFlowJob(t, chatID, "party", askPayload(ids[1]), "o1")
	f.queueTexts("Main", "Alice")
	f.partyFlowJob(t, chatID, "regenerate", map[string]any{"keepThrough": f.dbRows(t, chatID)[0].ID, "stages": mainAndParty}, "o2")
	rows := f.dbRows(t, chatID)
	if got, want := rowTexts(rows), []string{"Scene", "Main", "Alice", "Bob asked"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("rows = %q, want %q", got, want)
	}
}

func TestRegeneratePartyNeedsMainReply(t *testing.T) {
	f := newE2EFixture(t)
	chatID, ids := f.askedParty(t, "nomain", chatRow("user", "Scene"))
	f.queueTexts("Bob asked")
	f.partyFlowJob(t, chatID, "party", askPayload(ids[1]), "o1")
	f.queueTexts("Alice")
	job := f.partyFlowJob(t, chatID, "regenerate", map[string]any{"keepThrough": f.dbRows(t, chatID)[0].ID, "stages": mainAndParty[1:]}, "o2")
	if job.State != "error" {
		t.Fatal("party rows were written without a primary")
	}
}

func TestFailedRegenerateAnnouncesLaterAsked(t *testing.T) {
	f := newE2EFixture(t)
	chatID, ids := f.askedParty(t, "announce", chatRow("user", "Scene"), chatRow("assistant", "Main"), chatRow("user", "Next"), chatRow("assistant", "Main 2"))
	f.queueTexts("Bob asked")
	f.partyFlowJob(t, chatID, "party", askPayload(ids[1]), "a1")
	before := f.dbRows(t, chatID)
	f.fake.Queue(e2eReply{Status: http.StatusBadRequest})
	resp, _ := f.openActionSSE(t, chatID, "regenerate", map[string]any{"keepThrough": before[0].ID, "stages": mainAndParty}, "a2")
	frames := readE2EFrames(t, resp, nil)
	if !reflect.DeepEqual(f.dbRows(t, chatID), before) {
		t.Fatal("db not restored")
	}
	var got []string
	for _, r := range e2eCommitRows(t, frames) {
		got = append(got, r.Text)
	}
	if want := []string{"Main", "Next", "Main 2", "Bob asked"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("announced = %q, want %q", got, want)
	}
}

func TestCutOffThinkingIsNotSilence(t *testing.T) {
	f := newE2EFixture(t)
	chatID, ids := f.askedParty(t, "cut", chatRow("user", "Scene"), chatRow("assistant", "Main"))
	f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: "<preplan>long plan</preplan>"}, {Kind: "finish", Text: "length"}}})
	resp, _ := f.openActionSSE(t, chatID, "party", askPayload(ids[1]), "c1")
	readE2EFrames(t, resp, nil)
	var action httpapi.ActionResponse
	f.submitAction(t, chatID, "party", askPayload(ids[1]), "c1").decode(t, &action)
	if action.Outcome["silent"] != nil {
		t.Fatal("a reply lost to the length limit is reported as silence")
	}
}

func TestRegenerateHidesLaterAskedReply(t *testing.T) {
	f := newE2EFixture(t)
	for i, name := range []string{"hidden user, main again", "hidden main, party again"} {
		t.Run(name, func(t *testing.T) {
			chatID, ids := f.askedParty(t, name, chatRow("user", "Scene"), chatRow("assistant", "Main"))
			f.queueTexts("Bob asked")
			f.partyFlowJob(t, chatID, "party", askPayload(ids[1]), name+"1")
			f.hideRow(t, chatID, f.dbRows(t, chatID)[i], true).expect(t, 200)
			f.queueTexts("again")
			f.partyFlowJob(t, chatID, "regenerate", map[string]any{"keepThrough": f.dbRows(t, chatID)[i].ID, "stages": mainAndParty[i : i+1]}, name+"2")
			text := f.fake.LastRequest().AllMessageText()
			if strings.Contains(text, "Bob asked") {
				t.Fatalf("the prompt shows the reply that comes after:\n%s", text)
			}
		})
	}
}

func TestAskedReplyWithHiddenMain(t *testing.T) {
	f := newE2EFixture(t)
	chatID, ids := f.askedParty(t, "hidmain", chatRow("user", "Scene"), chatRow("assistant", "Main"))
	f.hideRow(t, chatID, f.dbRows(t, chatID)[1], true).expect(t, 200)
	f.queueTexts("Bob asked")
	f.partyFlowJob(t, chatID, "party", askPayload(ids[1]), "h1")
	text := f.fake.LastRequest().AllMessageText()
	if strings.Count(text, "Scene") != 1 {
		t.Fatal("user message missing")
	}
}

func TestRewriteLeavesResponseChain(t *testing.T) {
	f := newE2EFixture(t)
	p, err := f.sp.Profile.Get(f.ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.sp.Profile.Patch(f.ctx, p.Revision, map[string]any{"scroll.connection.cache.previous_response_id": "on"}, nil); err != nil {
		t.Fatal(err)
	}
	chatID, ids := f.askedParty(t, "chain", chatRow("user", "Scene"), chatRow("assistant", "Main"))
	f.fake.Queue(e2eReply{ResponseID: "resp-old", Events: []e2eEvent{{Kind: "text", Text: "Bob old"}}})
	f.partyFlowJob(t, chatID, "party", askPayload(ids[1]), "r1")
	rows := f.dbRows(t, chatID)
	f.queueTexts("Bob new")
	f.partyFlowJob(t, chatID, "regenerate", map[string]any{"row_id": rows[2].ID}, "r2")
	if prev := e2ePreviousResponseID(f.fake.LastRequest()); prev != "" {
		t.Fatalf("the new version continues the response that holds the old text: %q", prev)
	}
}

func TestRewriteTakesBackStoredValues(t *testing.T) {
	f := newE2EFixture(t)
	card, err := f.sp.Universes.Create(f.ctx, universe.CardInput{Name: "Tracked", Data: universe.CardData{Extensions: []universe.ExtensionDefinition{{
		UID: "demo.stats", Raw: json.RawMessage(`{"ext_uid":"demo.stats","name":"Demo","namespaces":[{"name":"stats"}],"init":{"stats":{"hero":{"hp":100}}}}`),
	}}}})
	if err != nil {
		t.Fatal(err)
	}
	f.card = card
	for _, how := range []string{"main", "member"} {
		t.Run(how, func(t *testing.T) {
			chatID, ids := f.askedParty(t, "stats "+how, chatRow("user", "Scene"), chatRow("assistant", "Main"))
			f.queueTexts("Bob old")
			f.partyFlowJob(t, chatID, "party", askPayload(ids[1]), how+"s1")
			rows := f.dbRows(t, chatID)
			target, payload := rows[2], map[string]any{"row_id": rows[2].ID}
			if how == "main" { // control: a regenerate takes the values back first
				target, payload = rows[1], map[string]any{"keepThrough": rows[0].ID, "stages": mainAndParty[:1]}
			}
			if _, err := f.sp.Commands.Execute(f.ctx, `/store demo.stats stats hero set {"hp":77}`, commands.RequestMeta{
				ChatID: chatID, Context: commands.ContextGenerated, Reply: commands.ReplyContext{RowID: target.ID}}); err != nil {
				t.Fatal(err)
			}
			f.queueTexts("new")
			f.partyFlowJob(t, chatID, "regenerate", payload, how+"s2")
			text := f.fake.LastRequest().AllMessageText()
			if strings.Contains(text, "77") || !strings.Contains(text, "100") {
				t.Fatalf("the prompt shows the value the replaced version wrote:\n%s", text)
			}
		})
	}
}

func TestAskedMarkSurvivesBranchAndEdit(t *testing.T) {
	f := newE2EFixture(t)
	chatID, ids := f.askedParty(t, "carry", chatRow("user", "Scene"), chatRow("assistant", "Main"))
	f.queueTexts("Bob asked")
	f.partyFlowJob(t, chatID, "party", askPayload(ids[1]), "b1")
	row := f.dbRows(t, chatID)[2]
	b, err := f.sp.Chat.Branch(f.ctx, chatID, row.ID, "b")
	if err != nil {
		t.Fatal(err)
	}
	if !f.dbRows(t, b.ID)[2].Meta.Asked {
		t.Fatal("branch")
	}
	if _, err := f.sp.Chat.EditRow(f.ctx, chatID, row.ID, row.Revision, "edited"); err != nil {
		t.Fatal(err)
	}
	if !f.dbRows(t, chatID)[2].Meta.Asked {
		t.Fatal("edit")
	}
	tr, err := f.sp.Chat.Export(f.ctx, chatID, false, nil)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(tr)
	var back chat.Transcript
	if err := json.Unmarshal(raw, &back); err != nil {
		t.Fatal(err)
	}
	c, _, err := f.sp.Chat.Import(f.ctx, back, chat.ImportOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if !f.dbRows(t, c.ID)[2].Meta.Asked {
		t.Fatal("import")
	}
}

func TestUnclosedThinkingAtLimit(t *testing.T) {
	f := newE2EFixture(t)
	chatID, ids := f.askedParty(t, "unclosed", chatRow("user", "Scene"), chatRow("assistant", "Main"))
	cut := e2eReply{Events: []e2eEvent{{Kind: "text", Text: "<preplan>SCENE: secret half plan"}, {Kind: "finish", Text: "length"}}}
	f.fake.Queue(cut)
	f.partyFlowJob(t, chatID, "party", askPayload(ids[1]), "u1")
	f.fake.Queue(cut)
	f.partyFlowJob(t, chatID, "regenerate", map[string]any{"keepThrough": f.dbRows(t, chatID)[0].ID, "stages": mainAndParty[:1]}, "u2")
	for _, r := range f.dbRows(t, chatID) {
		if strings.Contains(r.Text, "secret half plan") {
			t.Errorf("hidden planning text committed as a message: %+v", r)
		}
	}
}

// Main is there; the last turn holds a grouped reply (rows at +1000, +1001), so
// an asked reply sits off the 1000 grid. Then the user switches to individual.
func TestRegenerateOrderAfterGroupedReply(t *testing.T) {
	f := newE2EFixture(t)
	chatID := f.newChat(t, "grid")
	members := func(cara bool) []map[string]any {
		var out []map[string]any
		for _, n := range []string{"Alice", "Bob", "Cara"} {
			m := e2ePartyMember(n, "", false, []string{"probability:1"})
			m["enabled"] = n != "Cara" || cara
			out = append(out, m)
		}
		return out
	}
	ids := f.putParty(t, chatID, "grouped", "user", members(false)).Members
	turn := func(n, s string) string { return fmt.Sprintf(`<turn character="%s">%s</turn>`, n, s) }
	f.queueTexts("Main", turn("Alice", "Alice 1")+turn("Bob", "Bob 1"))
	f.partyFlowJob(t, chatID, "send", map[string]any{"text": "Scene"}, "g1")
	f.queueTexts("Cara asked")
	f.partyFlowJob(t, chatID, "party", askPayload(ids[2].ID), "g2")
	ms := members(true)
	for i := range ms {
		ms[i]["id"] = ids[i].ID
	}
	f.putParty(t, chatID, "parallel", "user", ms)
	f.queueTexts("Main 2", "Alice 2", "Bob 2", "Cara 2")
	rows := f.dbRows(t, chatID)
	f.partyFlowJob(t, chatID, "regenerate", map[string]any{"keepThrough": rows[len(rows)-5].ID, "stages": mainAndParty}, "g3")
	got := rowTexts(f.dbRows(t, chatID))
	if want := []string{"Scene", "Main 2", "Alice 2", "Bob 2", "Cara 2", "Cara asked"}; !reflect.DeepEqual(got[len(got)-6:], want) {
		t.Fatalf("rows = %q, want %q", got, want)
	}
}

func TestRewriteLoreIgnoresOldText(t *testing.T) {
	f := newE2EFixture(t)
	card, err := f.sp.Universes.Create(f.ctx, universe.CardInput{Name: "Lore", Data: universe.CardData{Lorebook: []universe.LoreEntry{{
		Key: "dragon", Spec: json.RawMessage(`{"description":"DRAGON-LORE","transient":true,"match":{"keyword":{"list":["dragon"]}}}`)}}}})
	if err != nil {
		t.Skip(err)
	}
	f.card = card
	chatID, ids := f.askedParty(t, "lore", chatRow("user", "Scene"), chatRow("assistant", "Main"))
	f.queueTexts("A dragon lands")
	f.partyFlowJob(t, chatID, "party", askPayload(ids[1]), "l1")
	if strings.Contains(f.fake.LastRequest().AllMessageText(), "DRAGON-LORE") {
		t.Fatal("bad setup")
	}
	f.queueTexts("new")
	f.partyFlowJob(t, chatID, "regenerate", map[string]any{"row_id": f.dbRows(t, chatID)[2].ID}, "l2")
	if strings.Contains(f.fake.LastRequest().AllMessageText(), "DRAGON-LORE") {
		t.Fatal("lore is triggered by the text being replaced")
	}
}

// Held: values and version switching, 409 while running, presence.
func TestRewriteKeepsAndRestoresValues(t *testing.T) {
	f := newE2EFixture(t)
	card, err := f.sp.Universes.Create(f.ctx, universe.CardInput{Name: "Tracked", Data: universe.CardData{Extensions: []universe.ExtensionDefinition{{
		UID: "demo.stats", Raw: json.RawMessage(`{"ext_uid":"demo.stats","name":"Demo","namespaces":[{"name":"stats"}],"init":{"stats":{"hero":{"hp":100}}}}`)}}}})
	if err != nil {
		t.Fatal(err)
	}
	f.card = card
	chatID, ids := f.askedParty(t, "held", chatRow("user", "Scene"), chatRow("assistant", "Main"))
	hp := func() string {
		v, err := f.sp.Extensions.StoreValues(f.ctx, chatID, "")
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := json.Marshal(v["stats"])
		return string(raw)
	}
	f.queueTexts("Bob old")
	f.partyFlowJob(t, chatID, "party", askPayload(ids[1]), "1")
	row := f.dbRows(t, chatID)[2]
	if _, err := f.sp.Commands.Execute(f.ctx, `/store demo.stats stats hero set {"hp":77}`, commands.RequestMeta{ChatID: chatID, Context: commands.ContextGenerated, Reply: commands.ReplyContext{RowID: row.ID}}); err != nil {
		t.Fatal(err)
	}
	f.queueTexts("OFFSTAGE")
	f.partyFlowJob(t, chatID, "regenerate", map[string]any{"row_id": row.ID}, "2")
	if !strings.Contains(hp(), "77") {
		t.Error("silence changed values", hp())
	}
	hold := f.fake.NewGate()
	f.fake.Queue(e2eReply{BeforeFirst: hold, Events: []e2eEvent{{Kind: "text", Text: "Bob new"}}})
	n := f.fake.RequestCount()
	resp, _ := f.openActionSSE(t, chatID, "regenerate", map[string]any{"row_id": row.ID}, "3")
	f.fake.WaitRequests(t, n+1)
	f.submitAction(t, chatID, "party", askPayload(ids[1]), "4").expect(t, 409)
	if err := f.sp.Chat.DeleteRow(f.ctx, chatID, row.ID, row.Revision); err == nil {
		t.Error("delete allowed under rewrite")
	}
	hold.Close()
	readE2EFrames(t, resp, nil)
	if !strings.Contains(hp(), "100") {
		t.Error("old version's values stayed", hp())
	}
	row = f.dbRows(t, chatID)[2]
	if _, err := f.sp.Chat.SelectVariant(f.ctx, chatID, row.ID, row.Revision, 0); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(hp(), "77") {
		t.Error("selecting back", hp())
	}
	empty := f.newChat(t, "empty")
	es := f.putParty(t, empty, "parallel", "user", []map[string]any{e2ePartyMember("Zed", "", false, nil)}).Members
	job := f.partyFlowJob(t, empty, "party", askPayload(es[0].ID), "5")
	if job.State != "error" || len(f.sp.Chat.Stages(empty)) != 0 {
		t.Error("empty chat", job.State, rowTexts(f.dbRows(t, empty)))
	}
}

// The main reply and both members say the same words and store other values. A
// turn written again leaves each earlier version with its own.
func TestRegenerateKeepsValuesOfEachSpeaker(t *testing.T) {
	f := newE2EFixture(t)
	card, err := f.sp.Universes.Create(f.ctx, universe.CardInput{Name: "Tracked", Data: universe.CardData{Extensions: []universe.ExtensionDefinition{{
		UID: "demo.stats", Raw: json.RawMessage(`{"ext_uid":"demo.stats","name":"Demo","namespaces":[{"name":"stats"}],"init":{"stats":{"hp":100}}}`)}}}})
	if err != nil {
		t.Fatal(err)
	}
	f.card = card
	chatID := f.newChat(t, "speakers")
	f.putParty(t, chatID, "grouped", "user", []map[string]any{
		e2ePartyMember("Alice", "", false, []string{"probability:1"}), e2ePartyMember("Bob", "", false, []string{"probability:1"})})
	turn := func(n, s string) string { return fmt.Sprintf(`<turn character="%s">%s</turn>`, n, s) }
	f.queueTexts("Yes.", turn("Alice", "Yes.")+turn("Bob", "Yes."))
	f.partyFlowJob(t, chatID, "send", map[string]any{"text": "Scene"}, "v1")
	rows := f.dbRows(t, chatID)
	rows = rows[len(rows)-4:]
	for i, row := range rows[1:] {
		if _, err := f.sp.Commands.Execute(f.ctx, fmt.Sprintf("/store demo.stats stats hp set %d", i+1), commands.RequestMeta{
			ChatID: chatID, Context: commands.ContextGenerated, Reply: commands.ReplyContext{RowID: row.ID}}); err != nil {
			t.Fatal(err)
		}
	}
	f.queueTexts("Main 2", turn("Alice", "Alice 2")+turn("Bob", "Bob 2"))
	f.partyFlowJob(t, chatID, "regenerate", map[string]any{"keepThrough": rows[0].ID, "stages": mainAndParty}, "v2")
	rows = f.dbRows(t, chatID)
	rows = rows[len(rows)-3:]
	if got := rowTexts(rows); !reflect.DeepEqual(got, []string{"Main 2", "Alice 2", "Bob 2"}) {
		t.Fatalf("rows = %q", got)
	}
	// None of the new versions stored a value, so the one chosen last in the
	// turn decides what the chat holds.
	for i, row := range rows {
		if _, err := f.sp.Chat.SelectVariant(f.ctx, chatID, row.ID, row.Revision, 0); err != nil {
			t.Fatal(err)
		}
		values, err := f.sp.Extensions.StoreValues(f.ctx, chatID, "")
		if err != nil {
			t.Fatal(err)
		}
		if raw, _ := json.Marshal(values["stats"]); string(raw) != fmt.Sprintf(`{"hp":%d}`, i+1) {
			t.Errorf("%s back to its first version: %s", row.Text, raw)
		}
	}
}
