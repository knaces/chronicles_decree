package httpapi_test

import (
	"fmt"
	"net/http"
	"strings"
	"testing"

	"chronicles-decree/server/internal/httpapi"
)

// newPartyChat creates a party chat over HTTP. Members in muted never speak.
func (f *e2eFixture) newPartyChat(t *testing.T, name string, muted string, names ...string) (chatID string, ids map[string]string) {
	t.Helper()
	resp := f.h.jsonReq(t, f.client, http.MethodPost, "/chats", map[string]any{
		"name": name, "type": "party", "universe_id": "", "scenario": "", "connection_id": f.conn.ID, "promptbook_refs": []string{},
	})
	resp.expect(t, http.StatusOK)
	var created httpapi.ChatResponse
	resp.decode(t, &created)
	var members []map[string]any
	for _, n := range names {
		m := e2ePartyMember(n, "", false, []string{"never"})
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
	f.patchSettings(t, chatID, map[string]any{"party.chat.pace": 1.5, "party.chat.reply_limit": 5, "party.chat.wait_for_me": true, "party.chat.cut_on_pause": true})
	if _, err := f.sp.Chat.PatchSettings(f.ctx, chatID, settings.Revision+1, map[string]any{"party.chat.pace": -1}, nil); err == nil {
		t.Fatal("a negative pace was taken")
	}
	story := f.newChat(t, "Story")
	f.h.jsonReq(t, f.client, http.MethodPost, "/chats/"+story+"/party/next", map[string]any{}).expect(t, http.StatusBadRequest)
}
