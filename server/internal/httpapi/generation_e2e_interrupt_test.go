package httpapi_test

import (
	"net/http"
	"strings"
	"testing"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/httpapi"
)

// Stop or a mid-stream error inside an unclosed hidden block commits none of it.
func TestGenerationE2EInterruptedHiddenPlan(t *testing.T) {
	f := newE2EFixture(t)

	// The reasoning event follows the text, so seeing it proves the text arrived.
	cancelOnReasoning := func(t *testing.T, chatID, typ string, payload any, text, key string) {
		t.Helper()
		gate := f.fake.NewGate()
		f.fake.Queue(e2eReply{
			Events:     []e2eEvent{{Kind: "text", Text: text}, {Kind: "reasoning", Text: "r"}},
			AfterEvent: 2,
			AfterGate:  gate,
		})
		resp, _ := f.openActionSSE(t, chatID, typ, payload, key)
		sent := false
		frames := readE2EFrames(t, resp, func(fr actionSSEFrame) {
			if fr.Event == "reasoning" && !sent {
				sent = true
				f.submitAction(t, chatID, "cancel", map[string]any{}, key+"-cancel").expect(t, http.StatusAccepted)
			}
		})
		gate.Close()
		if frames[len(frames)-1].Event != "cancelled" {
			t.Fatalf("frames = %v", e2eEventNames(frames))
		}
	}

	t.Run("stop keeps only the visible text", func(t *testing.T) {
		chatID := f.newChat(t, "Stop Visible")
		cancelOnReasoning(t, chatID, "send", map[string]any{"text": "go"}, "Seen <preplan>secret", "stop-visible")
		rows := f.dbRows(t, chatID)
		if len(rows) != 2 || rows[1].Text != "Seen" {
			t.Fatalf("rows = %+v", rows)
		}
	})

	t.Run("stopped regenerate restores the previous reply", func(t *testing.T) {
		chatID := f.newChat(t, "Stop Regenerate")
		user := f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "go"})
		old := f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "Old reply", Meta: chat.RowMeta{Phase: "reply"}})
		cancelOnReasoning(t, chatID, "regenerate", map[string]any{"keepThrough": user.ID}, "<preplan>secret", "stop-regen")
		rows := f.dbRows(t, chatID)
		if len(rows) != 2 || rows[1].ID != old.ID || rows[1].Text != "Old reply" {
			t.Fatalf("rows = %+v", rows)
		}
	})

	t.Run("mid-stream error commits no hidden plan", func(t *testing.T) {
		chatID := f.newChat(t, "Error Plan")
		f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: "<preplan>secret"}, {Kind: "error", Text: "boom"}}})
		resp, _ := f.openActionSSE(t, chatID, "send", map[string]any{"text": "go"}, "error-plan")
		frames := readE2EFrames(t, resp, nil)
		if frames[len(frames)-1].Event != "error" {
			t.Fatalf("frames = %v", e2eEventNames(frames))
		}
		rows := f.dbRows(t, chatID)
		if len(rows) != 1 || rows[0].Role != "user" {
			t.Fatalf("rows = %+v", rows)
		}
	})
}

// A reply without any text is a job error naming the finish reason.
func TestGenerationE2EEmptyReply(t *testing.T) {
	f := newE2EFixture(t)
	chatID := f.newChat(t, "Empty Reply")
	f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "usage"}}})
	resp, _ := f.openActionSSE(t, chatID, "send", map[string]any{"text": "go"}, "empty-reply")
	frames := readE2EFrames(t, resp, nil)
	last := frames[len(frames)-1]
	if last.Event != "error" || !strings.Contains(string(last.Data), "empty reply (finish reason: ") {
		t.Fatalf("last frame = %s %s", last.Event, last.Data)
	}
	var state httpapi.ChatStateResponse = f.httpState(t, chatID)
	if len(state.Rows) != 1 || state.Rows[0].Role != "user" {
		t.Fatalf("rows = %+v", state.Rows)
	}
}
