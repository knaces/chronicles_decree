package httpapi_test

import (
	"net/http"
	"strings"
	"testing"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/usage"
)

func (f *e2eFixture) hideRow(t *testing.T, chatID string, row chat.Row, hidden bool) *apiResponse {
	t.Helper()
	return f.h.jsonReq(t, f.client, http.MethodPut, "/chats/"+chatID+"/rows/"+row.ID+"/hidden",
		map[string]any{"expected_revision": row.Revision, "hidden": hidden})
}

func (f *e2eFixture) runAction(t *testing.T, chatID, typ string, payload any, key string) []actionSSEFrame {
	t.Helper()
	resp, _ := f.openActionSSE(t, chatID, typ, payload, key)
	return readE2EFrames(t, resp, nil)
}

// A hidden message stays in the chat and reaches no model, until it is shown again.
func TestHiddenRowLeavesEveryPrompt(t *testing.T) {
	f := newE2EFixture(t)
	chatID := f.newChat(t, "hide")
	f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "We enter the crypt."})
	secret := f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "SECRETLINE the door opens."})
	text := []e2eEvent{{Kind: "text", Text: "Fine."}}
	f.fake.Queue(e2eReply{Events: text}, e2eReply{Events: text}, e2eReply{Events: text})

	resp := f.hideRow(t, chatID, secret, true)
	resp.expect(t, http.StatusOK)
	var out httpapi.ChatRowResponse
	resp.decode(t, &out)
	if !out.Row.Meta.Hidden || out.Row.Revision != secret.Revision+1 || out.Row.Text != secret.Text {
		t.Fatalf("hidden row = %+v", out.Row)
	}
	f.hideRow(t, chatID, secret, false).expect(t, http.StatusConflict) // stale revision
	// The model cannot see what it would continue.
	frames := f.runAction(t, chatID, "continue", map[string]any{}, "cont")
	if last := frames[len(frames)-1]; last.Event != "error" || !strings.Contains(last.Data, "hidden") || f.fake.RequestCount() != 0 {
		t.Fatalf("continue of a hidden reply ended with %s: %s", last.Event, last.Data)
	}

	f.runAction(t, chatID, "send", map[string]any{"text": "I look around."}, "s1")
	if sent := f.fake.LastRequest().AllMessageText(); strings.Contains(sent, "SECRETLINE") || !strings.Contains(sent, "We enter the crypt.") {
		t.Fatalf("prompt = %s", sent)
	}

	// A branch and an edit keep the flag.
	rows := f.dbRows(t, chatID)
	branch, err := f.sp.Chat.Branch(f.ctx, chatID, rows[len(rows)-1].ID, "copy")
	if err != nil {
		t.Fatal(err)
	}
	kept := false
	for _, row := range f.dbRows(t, branch.ID) {
		kept = kept || (row.Text == secret.Text && row.Meta.Hidden)
	}
	if !kept {
		t.Fatal("branch lost the hidden flag")
	}
	hidden := f.dbRows(t, chatID)
	var current chat.Row
	for _, row := range hidden {
		if row.ID == secret.ID {
			current = row
		}
	}
	if current, err = f.sp.Chat.EditRow(f.ctx, chatID, secret.ID, current.Revision, "SECRETLINE edited."); err != nil || !current.Meta.Hidden {
		t.Fatalf("edited row = %+v, %v", current, err)
	}

	f.hideRow(t, chatID, current, false).expect(t, http.StatusOK)
	f.runAction(t, chatID, "send", map[string]any{"text": "I wait."}, "s2")
	if sent := f.fake.LastRequest().AllMessageText(); !strings.Contains(sent, "SECRETLINE edited.") {
		t.Fatalf("shown again, prompt = %s", sent)
	}
}

// The flag travels with an exported chat.
func TestHiddenRowSurvivesExportAndImport(t *testing.T) {
	f := newE2EFixture(t)
	chatID := f.newChat(t, "pack")
	row := f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "An aside."})
	f.hideRow(t, chatID, row, true).expect(t, http.StatusOK)
	exported := f.h.jsonReq(t, f.client, http.MethodGet, "/bundles/archive/chat/"+chatID, nil)
	exported.expect(t, http.StatusOK)
	resp := f.h.request(t, f.client, http.MethodPost, "/bundles/import-archive", exported.Body, "application/zstd", nil)
	resp.expect(t, http.StatusOK)
	chats, err := f.sp.Chat.List(f.ctx)
	if err != nil {
		t.Fatal(err)
	}
	kept := 0
	for _, c := range chats {
		for _, r := range f.dbRows(t, c.ID) {
			if r.Text == row.Text && r.Meta.Hidden {
				kept++
			}
		}
	}
	if kept != 2 {
		t.Fatalf("%d chats keep the hidden row, want the chat and its copy", kept)
	}
}

// A draft of the user's message is an artifact: nothing is written to the chat,
// its commands never run, and it is recorded as a call.
func TestDraftWritesTheUsersNextMessageOutsideTheChat(t *testing.T) {
	f := newE2EFixture(t)
	chatID := f.newChat(t, "draft")
	f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "We enter the crypt."})
	f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "The door opens."})
	before := f.dbRows(t, chatID)
	f.fake.Queue(
		e2eReply{Events: []e2eEvent{{Kind: "text", Text: "User: I raise the<db>/db chat turn x summary hidden</db> lantern."}, {Kind: "usage"}}},
		e2eReply{Events: []e2eEvent{{Kind: "text", Text: "  "}}},
	)

	frames := f.runAction(t, chatID, "draft", map[string]any{"text": "lantern, careful"}, "d1")
	got := e2eFrameData[struct {
		Kind string                 `json:"kind"`
		Row  generation.DraftResult `json:"row"`
	}](t, frames[e2eFindEvent(t, frames, "artifact")])
	if got.Kind != "draft" || got.Row.Text != "I raise the lantern." {
		t.Fatalf("draft = %+v", got)
	}
	if last := frames[len(frames)-1]; last.Event != "job_done" {
		t.Fatalf("job ended with %s: %s", last.Event, last.Data)
	}
	if after := f.dbRows(t, chatID); len(after) != len(before) {
		t.Fatalf("draft wrote rows: %+v", after)
	}
	msgs := f.fake.LastRequest().MessageContents()
	last := msgs[len(msgs)-1]
	if !strings.Contains(last, "write the next message User would send") || !strings.HasSuffix(last, "lantern, careful") {
		t.Fatalf("newest message = %q", last)
	}
	if !strings.Contains(strings.Join(msgs, "\n"), "The door opens.") {
		t.Fatalf("draft prompt has no history: %q", msgs)
	}
	resp := f.h.jsonReq(t, f.client, http.MethodGet, "/chats/"+chatID+"/usage", nil)
	resp.expect(t, http.StatusOK)
	var overview usage.UsageOverview
	resp.decode(t, &overview)
	if len(overview.Calls) != 1 || overview.Calls[0].Purpose != "draft" {
		t.Fatalf("usage = %+v", overview.Calls)
	}
	frames = f.runAction(t, chatID, "draft", map[string]any{}, "d2")
	if last := frames[len(frames)-1]; last.Event != "error" {
		t.Fatalf("empty draft ended with %s", last.Event)
	}
}

// A draft waits for no reply and holds none up, but none starts during a reply.
func TestDraftBesideAReply(t *testing.T) {
	f := newE2EFixture(t)
	chatID := f.newChat(t, "beside")
	gate := f.fake.NewGate()
	f.fake.Queue(e2eReply{BeforeFirst: gate, Events: []e2eEvent{{Kind: "text", Text: "Slow."}}})
	f.submitAction(t, chatID, "send", map[string]any{"text": "Hello."}, "s1").expect(t, http.StatusAccepted)
	f.fake.WaitRequests(t, 1)
	f.submitAction(t, chatID, "draft", map[string]any{}, "d1").expect(t, http.StatusConflict)
}
