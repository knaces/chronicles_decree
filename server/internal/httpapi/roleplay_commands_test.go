package httpapi_test

import (
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"testing"

	"chronicles-decree/server/internal/httpapi"
)

// tally reads the counter that every [tick] in a reply raises by one.
func (w *walk) tally(chatID string) (n int) {
	w.t.Helper()
	resp := w.h.jsonReq(w.t, w.client, http.MethodGet, "/chats/"+chatID+"/extensions", nil)
	resp.expect(w.t, http.StatusOK)
	var out httpapi.ChatExtensionsResponse
	resp.decode(w.t, &out)
	for _, r := range out.Records {
		var v struct{ Count int }
		if err := json.Unmarshal(r.Value, &v); err != nil {
			w.t.Fatal(err)
		}
		n = v.Count
	}
	return n
}

func (w *walk) wantTally(when string, want int) {
	w.t.Helper()
	if got := w.tally(w.chatID); got != want {
		w.t.Fatalf("%s: tally = %d, want %d", when, got, want)
	}
}

func (w *walk) newestUser() string {
	rows := w.dbRows(w.t, w.chatID)
	for i := len(rows) - 1; i >= 0; i-- {
		if rows[i].Role == "user" {
			return rows[i].ID
		}
	}
	return ""
}

// A command in a reply runs once: however often its stream is read or its
// action sent again, and also when the reply is stopped. Writing the reply
// again, a branch and a removed version each keep the values of their text.
func TestReplyCommandsRunOnce(t *testing.T) {
	w := newWalk(t, "parallel", "grouped")
	turn := []string{"Main.[tick]", "Mira.[tick]", "Tom.", "World.[tick]"}
	send := map[string]any{"text": "Hello."}
	w.queueTexts(turn...)
	resp := w.submitAction(t, w.chatID, "send", send, "once")
	resp.expect(t, http.StatusAccepted)
	var action httpapi.ActionResponse
	resp.decode(t, &action)
	w.readStream(action.JobID, "")
	w.wantTally("first turn", 3)

	rows, calls := len(w.dbRows(t, w.chatID)), w.fake.RequestCount()
	w.submitAction(t, w.chatID, "send", send, "once")
	for _, after := range []string{"", "1", "5"} {
		w.readStream(action.JobID, after)
	}
	w.wantTally("sent and read again", 3)
	if n := len(w.dbRows(t, w.chatID)); n != rows || w.fake.RequestCount() != calls {
		t.Fatalf("replay made rows %d -> %d, calls %d -> %d", rows, n, calls, w.fake.RequestCount())
	}

	// Stopped behind the first command and inside the second.
	gate := w.fake.NewGate()
	w.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: "Half.[tick] And [ti"}}, AfterEvent: 1, AfterGate: gate})
	stream, _ := w.openActionSSE(t, w.chatID, "send", map[string]any{"text": "Again."}, "stopped")
	stopped := false
	frames := readE2EFrames(t, stream, func(fr actionSSEFrame) {
		if fr.Event == "delta" && !stopped {
			stopped = true
			w.submitAction(t, w.chatID, "cancel", map[string]any{}, "stop").expect(t, http.StatusAccepted)
		}
	})
	gate.Close()
	if last := frames[len(frames)-1].Event; last != "cancelled" {
		t.Fatalf("last frame = %s", last)
	}
	w.wantTally("stopped", 4)
	w.submitAction(t, w.chatID, "cancel", map[string]any{}, "stop")
	w.wantTally("stop sent again", 4)

	// The stopped reply's command goes with its text.
	w.act("regenerate", map[string]any{"keepThrough": w.newestUser(), "stages": []map[string]any{{"stage": "main"}}}, "Whole.[tick][tick]")
	w.wantTally("written again", 5)

	world := w.dbRows(t, w.chatID)[rows-1]
	resp = w.h.jsonReq(t, w.client, http.MethodPost, "/chats/"+w.chatID+"/branch",
		map[string]any{"through_row_id": world.ID, "name": "first turn"})
	resp.expect(t, http.StatusOK)
	var branch httpapi.ChatResponse
	resp.decode(t, &branch)
	if got := w.tally(branch.Chat.ID); got != 3 {
		t.Fatalf("branch after the first turn: tally = %d, want 3", got)
	}
	w.wantTally("branch left the chat alone", 5)
}

// Reply now for the same member twice in a turn makes two replies: the second
// sees the first and extends its prompt, and each runs its own commands.
func TestReplyNowTwiceInOneTurn(t *testing.T) {
	w := newWalk(t, "parallel", "grouped")
	w.act("send", map[string]any{"text": "Hello."}, "Main.", "Mira.", "Tom.", "World.")
	tom := w.members[1]
	ask := map[string]any{"member_ids": []string{tom}}
	w.act("party", ask, "Tom once.[tick]")
	first := requestText(w.fake.LastRequest())
	w.act("party", ask, "Tom twice.[tick]")
	second := requestText(w.fake.LastRequest())
	if !strings.Contains(second, "Tom: Tom once.") {
		t.Errorf("the second reply does not see the first:\n%s", second)
	}
	history := first[:strings.Index(first, "World.")+len("World.")]
	if !strings.HasPrefix(second, history) {
		t.Errorf("the second prompt does not extend the first")
	}
	w.wantTally("two replies", 2)

	// The same request again, as after a lost answer, asks nobody.
	calls := w.fake.RequestCount()
	w.submitAction(t, w.chatID, "party", ask, "walk-3")
	if w.fake.RequestCount() != calls {
		t.Error("a repeated request asked again")
	}
	w.wantTally("repeated request", 2)

	var said []string
	for _, r := range w.dbRows(t, w.chatID) {
		if r.MemberID == tom {
			said = append(said, r.Text)
		}
	}
	if want := []string{"Tom.", "Tom once.", "Tom twice."}; !slices.Equal(said, want) {
		t.Errorf("replies = %q, want %q", said, want)
	}
}

func (w *walk) readStream(jobID, after string) {
	w.t.Helper()
	req, _ := http.NewRequest(http.MethodGet, w.h.ts.URL+"/jobs/"+jobID+"/events", nil)
	if after != "" {
		req.Header.Set("Last-Event-ID", after)
	}
	resp, err := w.client.Do(req)
	if err != nil {
		w.t.Fatal(err)
	}
	frames := readE2EFrames(w.t, resp, nil)
	if last := frames[len(frames)-1].Event; last != "job_done" {
		w.t.Fatalf("stream after %q ended with %s", after, last)
	}
}

// dropUnused forgets the replies nobody asked for.
func (f *e2eFakeUpstream) dropUnused() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.replies = f.replies[:min(len(f.replies), len(f.requests))]
}
