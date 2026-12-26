package httpapi_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/universe"
)

// The shipped preset turns choices on; the shipped Adventure card tracks a state.
func TestGenerationE2EChoicesAndState(t *testing.T) {
	f := newE2EFixture(t)
	ctx := context.Background()
	raw, err := os.ReadFile(filepath.Join("..", "..", "defaults", "universes", "7L7_Adventure.json"))
	if err != nil {
		t.Fatal(err)
	}
	var shipped universe.CardInput
	if err := json.Unmarshal(raw, &shipped); err != nil {
		t.Fatal(err)
	}
	f.card.Data.Extensions = shipped.Data.Extensions
	f.card.Data.PostInstructions = []universe.InstructionSet{{
		Name: "wounds", Instructions: `{{= status.hero.health < 5 ? "The hero limps." : "" }}`, DefaultToggle: true,
	}}
	if _, err := f.sp.Universes.Update(ctx, f.card.ID, f.card.Revision, universe.CardInput{Name: f.card.Name, Data: f.card.Data}); err != nil {
		t.Fatal(err)
	}
	chatID := f.newChat(t, "Choices")
	f.patchSettings(t, chatID, map[string]any{"promptbook.refs": []string{"choices"}})

	send := func(t *testing.T, typ, reply string) (chat.Row, string, []actionSSEFrame) {
		t.Helper()
		f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: reply[:len(reply)/2]}, {Kind: "text", Text: reply[len(reply)/2:]}}})
		payload := map[string]any{}
		if typ == "send" {
			payload["text"] = "the second one"
		}
		resp, _ := f.openActionSSE(t, chatID, typ, payload, fmt.Sprintf("choices-%d", f.fake.RequestCount()))
		frames := readE2EFrames(t, resp, nil)
		if last := frames[len(frames)-1]; last.Event != "job_done" {
			t.Fatalf("last frame = %s: %s", last.Event, last.Data)
		}
		for _, frame := range frames {
			if data := string(frame.Data); strings.Contains(data, "choices>") || strings.Contains(data, "/status hero") {
				t.Errorf("the block was sent to the client: %s %s", frame.Event, data)
			}
		}
		rows := f.dbRows(t, chatID)
		return rows[len(rows)-1], f.fake.LastRequest().AllMessageText(), frames
	}
	want := func(t *testing.T, row chat.Row, text string, choices ...string) {
		t.Helper()
		if row.Text != text || !slices.Equal(row.Meta.Choices, choices) {
			t.Errorf("row = %q %q, want %q %q", row.Text, row.Meta.Choices, text, choices)
		}
	}

	first, prompt, frames := send(t, "send", "A door.\n<db>/status hero set {\"health\": 3, \"place\": \"hall\"}</db>\n<choices>\n1. Open it\n2. Run\n</choices>")
	want(t, first, "A door.", "Open it", "Run")
	if !strings.Contains(prompt, "<choices>") || strings.Contains(prompt, "{{=") || strings.Contains(prompt, "offered last time") || strings.Contains(prompt, "limps") {
		t.Errorf("first prompt: %s", prompt)
	}
	commits := e2eCommitRows(t, frames)
	if last := commits[len(commits)-1]; last.ID != first.ID || !slices.Equal(last.Meta.Choices, first.Meta.Choices) || last.Revision != first.Revision {
		t.Errorf("last commit event = %+v", last)
	}

	second, prompt, _ := send(t, "send", "It opens.\n<choices>Enter\nWait")
	want(t, second, "It opens.", "Enter", "Wait")
	for _, part := range []string{`offered last time, in order: ["Open it","Run"]`, "The hero limps.", `"place":"hall"`} {
		if !strings.Contains(prompt, part) {
			t.Errorf("second prompt lacks %q: %s", part, prompt)
		}
	}

	third, prompt, _ := send(t, "regenerate", "It is stuck.")
	want(t, third, "It is stuck.")
	if strings.Contains(prompt, `"Enter"`) {
		t.Errorf("the replaced reply's choices are in the prompt: %s", prompt)
	}
	f.h.jsonReq(t, f.client, http.MethodPost, "/chats/"+chatID+"/rows/"+url.PathEscape(third.ID)+"/variants/select",
		map[string]any{"expected_revision": third.Revision, "index": 0}).expect(t, http.StatusOK)
	rows := f.dbRows(t, chatID)
	want(t, rows[len(rows)-1], "It opens.", "Enter", "Wait")

	f.h.jsonReq(t, f.client, http.MethodPost, "/chats/"+chatID+"/commands", map[string]any{"text": "/choices Sit | Stand"}).expect(t, http.StatusOK)
	if listed := f.httpState(t, chatID).Rows; !slices.Equal(listed[len(listed)-1].Meta.Choices, []string{"Sit", "Stand"}) {
		t.Errorf("listed row = %+v", listed[len(listed)-1])
	}
	var ext httpapi.ChatExtensionsResponse
	f.h.jsonReq(t, f.client, http.MethodGet, "/chats/"+chatID+"/extensions", nil).decode(t, &ext)
	if len(ext.Records) != 1 || ext.Records[0].Entry != "hero" || len(ext.Definitions) != 1 {
		t.Errorf("extensions = %+v", ext)
	}
}
