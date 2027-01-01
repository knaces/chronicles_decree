package httpapi_test

import (
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/provider"
)

// useRewording picks a second model for rewording and switches the shipped rule
// on or off.
func (f *e2eFixture) useRewording(t *testing.T, everyReply bool) {
	t.Helper()
	conn, err := f.sp.Providers.CreateConnection(f.ctx, provider.ConnectionInput{
		Name: "prose", Type: "chat", APIID: f.api.ID, Model: "prose-model", ContextSize: 8192,
	})
	if err != nil {
		t.Fatal(err)
	}
	snap, err := f.sp.Profile.Get(f.ctx)
	if err != nil {
		t.Fatal(err)
	}
	patch := map[string]any{"reword.connection_id": conn.ID}
	if everyReply {
		// As the settings screen saves the shipped rules, with the last one on.
		patch["prompting.regex.response"] = []any{
			map[string]any{"id": "preplan_summary", "name": "cot", "targets": []any{"to_user_response"}, "flags": "i", "command": "/lastreply self $1",
				"find": `<preplan>([\s\S]*?)</preplan>`, "replace": "", "boundary_begin": "<preplan", "boundary_end": "/preplan>", "enabled": true},
			map[string]any{"id": "reword_replies", "name": "every", "targets": []any{"to_user_response", "to_party_response"}, "find": `\S`, "replace": "$0",
				"command": "/reword", "capture_once": true, "enabled": true},
		}
	}
	if _, err := f.sp.Profile.Patch(f.ctx, snap.Revision, patch, nil); err != nil {
		t.Fatal(err)
	}
}

// waitReply waits until the newest reply satisfies ok.
func (f *e2eFixture) waitReply(t *testing.T, chatID string, ok func(chat.Row) bool) chat.Row {
	t.Helper()
	for end := time.Now().Add(10 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		rows := f.dbRows(t, chatID)
		row := rows[len(rows)-1]
		if ok(row) {
			return row
		}
		if time.Now().After(end) {
			t.Fatalf("newest row stayed %+v", row)
		}
	}
}

func (f *e2eFixture) command(t *testing.T, chatID, text string) *apiResponse {
	t.Helper()
	return f.h.jsonReq(t, f.client, http.MethodPost, "/chats/"+chatID+"/commands", map[string]any{"text": text})
}

// The rule of the user's profile rewords each reply after it was shown. The
// original stays a swipe, and what belongs to the reply goes with the new text.
func TestGenerationE2ERewordEveryReply(t *testing.T) {
	f := newE2EFixture(t)
	f.useRewording(t, true)
	chatID := f.newChat(t, "Reword")
	f.queueTexts("<preplan>they leave</preplan>A shiver ran down her spine. $5 lost.", "<think>hm</think><reply>\nHer neck prickled. $5 lost.\n</reply>")
	frames := f.runAction(t, chatID, "send", map[string]any{"text": "We leave."}, "s1")
	shown := false
	for _, frame := range frames {
		shown = shown || strings.Contains(frame.Data, "A shiver ran down her spine. $5 lost.")
	}
	if !shown {
		t.Error("the original was not shown")
	}
	row := f.waitReply(t, chatID, func(r chat.Row) bool { return len(r.Variants) == 2 })
	if row.Text != "Her neck prickled. $5 lost." || row.VariantIndex != 1 || row.Variants[0] != "A shiver ran down her spine. $5 lost." {
		t.Fatalf("reworded row = %+v", row)
	}
	if row.Summary != "they leave" {
		t.Errorf("COT = %q, want it kept", row.Summary)
	}
	call := f.fake.RequestAt(1)
	sent := call.AllMessageText()
	if call.StringField("model") != "prose-model" || !strings.Contains(sent, "A shiver ran") || strings.Contains(sent, "We leave.") || !strings.Contains(sent, "Rewrite the text") {
		t.Errorf("reword call to %s = %s", call.StringField("model"), sent)
	}

	// The next prompt holds the new wording only.
	f.queueTexts("Rain.", "Drizzle.")
	f.runAction(t, chatID, "send", map[string]any{"text": "On."}, "s2")
	if next := f.fake.RequestAt(2).AllMessageText(); !strings.Contains(next, "Her neck prickled.") || strings.Contains(next, "A shiver ran") {
		t.Errorf("next prompt = %s", next)
	}
	f.waitReply(t, chatID, func(r chat.Row) bool { return r.Text == "Drizzle." })
	if got := f.fake.RequestCount(); got != 4 {
		t.Errorf("calls = %d, want 4: a reworded text starts no rewording", got)
	}
}

// Members are reworded too, each in its own row, once the whole turn is written.
func TestGenerationE2ERewordPartyReplies(t *testing.T) {
	f := newE2EFixture(t)
	f.useRewording(t, true)
	chatID, _, before := f.partyTurn(t, "Reword party", "Alice", "Bob")
	for _, text := range []string{"Main two", "Alice two", "Bob two"} {
		f.fake.Queue(e2eReply{Match: "<reply>\n" + text, Events: []e2eEvent{{Kind: "text", Text: text + " reworded"}}})
	}
	f.queueTexts("Main two", "Alice two", "Bob two")
	f.runAction(t, chatID, "send", map[string]any{"text": "Go on."}, "s1")
	for end := time.Now().Add(10 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		rows := f.dbRows(t, chatID)[len(before)+1:]
		done := len(rows) == 3
		for _, row := range rows {
			done = done && len(row.Variants) == 2 && row.Text == row.Variants[0]+" reworded"
		}
		if done {
			return
		}
		if time.Now().After(end) {
			t.Fatalf("rows = %+v", rows)
		}
	}
}

// A new message drops a rewording under way: the user answered what they read.
func TestGenerationE2ERewordGivesWay(t *testing.T) {
	f := newE2EFixture(t)
	f.useRewording(t, false)
	chatID := f.newChat(t, "Give way")
	f.queueTexts("Old words.")
	f.runAction(t, chatID, "send", map[string]any{"text": "Go."}, "s1")
	gate := f.fake.NewGate()
	f.fake.Queue(e2eReply{BeforeFirst: gate, Match: "Rewrite the text", Events: []e2eEvent{{Kind: "text", Text: "New words."}}},
		e2eReply{Match: "Next.", Events: []e2eEvent{{Kind: "text", Text: "Second reply."}}})
	f.command(t, chatID, "/reword less purple").expect(t, http.StatusOK)
	f.fake.WaitRequests(t, 2)
	if sent := f.fake.RequestAt(1).AllMessageText(); !strings.Contains(sent, "goes against a rule above: less purple") {
		t.Errorf("direction missing: %s", sent)
	}
	f.runAction(t, chatID, "send", map[string]any{"text": "Next."}, "s2")
	rows := f.dbRows(t, chatID)
	if rows[len(rows)-1].Text != "Second reply." || !slices.ContainsFunc(rows, func(r chat.Row) bool { return r.Text == "Old words." && len(r.Variants) == 0 }) {
		t.Fatalf("rows = %+v", rows)
	}
}

// What a card or the model asks for needs the permission of the chat.
func TestGenerationE2ETextCommandsNeedPermission(t *testing.T) {
	f := newE2EFixture(t)
	chatID := f.newChat(t, "Permission")
	const reply = "They walked for a long while through the rain and said very little.<db>\n/db chat turn lastreply=true,owner=universe compressed They walked in the rain.\n</db>"
	compressed := func() httpapi.ChatRowCompressedResponse {
		rows := f.dbRows(t, chatID)
		resp := f.h.jsonReq(t, f.client, http.MethodGet, "/chats/"+chatID+"/rows/"+rows[len(rows)-1].ID+"/compressed", nil)
		resp.expect(t, http.StatusOK)
		var out httpapi.ChatRowCompressedResponse
		resp.decode(t, &out)
		return out
	}
	f.queueTexts(reply, reply)
	f.runAction(t, chatID, "send", map[string]any{"text": "One."}, "s1")
	if got := compressed(); got.Text != "" {
		t.Fatalf("compressed without permission = %+v", got)
	}
	f.patchSettings(t, chatID, map[string]any{"actions.toggles.texts": true})
	f.runAction(t, chatID, "send", map[string]any{"text": "Two."}, "s2")
	if got := compressed(); got.Text != "They walked in the rain." || got.Model != "command" {
		t.Fatalf("compressed = %+v", got)
	}

	// The user needs none, may correct it, and may clear it.
	f.command(t, chatID, "/db chat turn lastreply=true,owner=universe compressed Rain.").expect(t, http.StatusOK)
	if got := compressed(); got.Text != "Rain." {
		t.Fatalf("typed = %+v", got)
	}
	rows := f.dbRows(t, chatID)
	path := "/chats/" + chatID + "/rows/" + rows[len(rows)-1].ID + "/compressed"
	f.h.jsonReq(t, f.client, http.MethodPut, path, map[string]any{"text": strings.Repeat("long ", 40)}).expect(t, http.StatusBadRequest)
	f.h.jsonReq(t, f.client, http.MethodPut, path, map[string]any{"text": ""}).expect(t, http.StatusOK)
	if got := compressed(); got != (httpapi.ChatRowCompressedResponse{}) {
		t.Fatalf("cleared = %+v", got)
	}
}

// A member whose reply broke off keeps what is there; only whole replies are
// reworded.
func TestGenerationE2ERewordSkipsABrokenPartyReply(t *testing.T) {
	f := newE2EFixture(t)
	f.useRewording(t, true)
	chatID, _, before := f.partyTurn(t, "Reword broken", "Alice")
	f.queueTexts("Main two")
	f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: "Alice br"}, {Kind: "error", Text: "boom"}}})
	f.fake.Queue(e2eReply{Match: "<reply>\nMain two", Events: []e2eEvent{{Kind: "text", Text: "Main two reworded"}}})
	f.runAction(t, chatID, "send", map[string]any{"text": "Go on."}, "s1")
	for end := time.Now().Add(10 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		rows := f.dbRows(t, chatID)[len(before)+1:]
		if len(rows) == 2 && rows[0].Text == "Main two reworded" {
			if rows[1].Text != "Alice br" || len(rows[1].Variants) > 1 || f.fake.RequestCount() != 3 {
				t.Fatalf("rows = %+v after %d calls", rows, f.fake.RequestCount())
			}
			return
		}
		if time.Now().After(end) {
			t.Fatalf("rows = %+v", rows)
		}
	}
}

// A new message drops the rewordings still waiting too, and a Stop without a
// name means the reply, not a rewording behind it.
func TestGenerationE2EQueuedRewordsGiveWay(t *testing.T) {
	f := newE2EFixture(t)
	f.useRewording(t, true)
	chatID, _, _ := f.partyTurn(t, "Give way all", "Alice", "Bob")
	gate := f.fake.NewGate()
	f.fake.Queue(e2eReply{Match: "<reply>\nMain two", BeforeFirst: gate, Events: []e2eEvent{{Kind: "text", Text: "x"}}})
	f.queueTexts("Main two", "Alice two", "Bob two")
	f.runAction(t, chatID, "send", map[string]any{"text": "Go on."}, "s1")
	before := f.fake.RequestCount()
	for end := time.Now().Add(5 * time.Second); !strings.Contains(f.fake.LastRequest().AllMessageText(), "<reply>\nMain two"); time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("no rewording after %d calls", before)
		}
	}
	next := f.fake.NewGate()
	f.fake.Queue(e2eReply{Match: "Next.", BeforeFirst: next, Events: []e2eEvent{{Kind: "text", Text: "Main three"}}})
	f.submitAction(t, chatID, "send", map[string]any{"text": "Next."}, "s2")
	for _, act := range f.httpState(t, chatID).Actions {
		if act.Type == "reword" && act.State == "queued" {
			t.Errorf("rewording %s still waits", act.ID)
		}
	}
	f.submitAction(t, chatID, "cancel", map[string]any{}, "c")
	for end := time.Now().Add(5 * time.Second); len(f.httpState(t, chatID).Actions) > 0; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("still live: %+v", f.httpState(t, chatID).Actions)
		}
	}
}
