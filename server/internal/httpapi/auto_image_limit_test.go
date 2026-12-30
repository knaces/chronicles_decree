package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/provider"
)

// say sends one message that is answered with text. No picture may be under way.
func (f *e2eFixture) say(t *testing.T, chatID, key, text string) {
	t.Helper()
	f.queueTexts(text)
	f.partyFlowJob(t, chatID, "send", map[string]any{"text": "Go on."}, key)
}

// prompts waits until the chat has these pictures, oldest first.
func (f *e2eFixture) prompts(t *testing.T, chatID string, want ...string) {
	t.Helper()
	var got []string
	defer func() {
		if t.Failed() {
			t.Logf("pictures: %v", got)
		}
	}()
	e2eWaitFor(t, 5*time.Second, fmt.Sprintf("the pictures %v", want), func() bool {
		got = nil
		for _, img := range f.httpState(t, chatID).Images {
			if img.Status == "ready" {
				got = append(got, img.Prompt)
			}
		}
		return slices.Equal(got, want)
	})
	e2eWaitFor(t, 5*time.Second, "no picture left to make", func() bool {
		pending, err := f.sp.Generation.PendingImages(f.ctx, chatID)
		return err == nil && len(pending) == 0
	})
}

func TestPictureLimitKeepsTheNewestWaiting(t *testing.T) {
	f := newPictureFixture(t, nil)
	chatID := f.newChat(t, "limit")
	f.patchSettings(t, chatID, map[string]any{"image.auto_every": 0, "image.auto_max": 1, "image.auto_turns": 4})
	f.say(t, chatID, "1", "One. <image>pier</image>")
	f.prompts(t, chatID, "pier")
	f.say(t, chatID, "2", "Two. <image>boat</image>")
	f.say(t, chatID, "3", "Three. <image>storm</image>")
	f.say(t, chatID, "4", "Four.")
	f.prompts(t, chatID, "pier")

	// By hand always works and takes no room.
	f.submitAction(t, chatID, "image", map[string]any{"prompt": "by hand"}, "hand")
	f.prompts(t, chatID, "pier", "by hand")

	// Turn 5 has room: the newest waiting one is made, on its own turn.
	f.say(t, chatID, "5", "Five.")
	f.prompts(t, chatID, "pier", "by hand", "storm")
	rows, images := f.dbRows(t, chatID), f.httpState(t, chatID).Images
	if storm := images[2]; storm.ReplyRowID != rows[5].ID || *storm.AnchorTurnID != rows[4].ID {
		t.Fatalf("storm = %+v", storm)
	}
	// It counts from the turn it was made in, and "boat" never comes back.
	f.say(t, chatID, "6", "Six.")
	f.say(t, chatID, "7", "Seven. <image>dawn</image>")
	f.say(t, chatID, "8", "Eight.")
	f.prompts(t, chatID, "pier", "by hand", "storm")
	f.say(t, chatID, "9", "Nine.")
	f.prompts(t, chatID, "pier", "by hand", "storm", "dawn")
}

func TestPictureLimitForgetsASwipedReply(t *testing.T) {
	f := newPictureFixture(t, nil)
	chatID := f.newChat(t, "swipe")
	f.patchSettings(t, chatID, map[string]any{"image.auto_every": 0, "image.auto_rest": 1})
	f.say(t, chatID, "1", "One. <image>pier</image>")
	f.prompts(t, chatID, "pier")
	f.say(t, chatID, "2", "Two. <image>boat</image>")
	f.queueTexts("Two again.")
	f.partyFlowJob(t, chatID, "regenerate", map[string]any{}, "swipe")
	f.say(t, chatID, "3", "Three.")
	f.prompts(t, chatID, "pier")
}

func TestPictureLimitCountsTwoOfOneReply(t *testing.T) {
	f := newPictureFixture(t, nil)
	chatID := f.newChat(t, "two")
	f.patchSettings(t, chatID, map[string]any{"image.auto_every": 1, "image.auto_max": 1, "image.auto_turns": 1})
	f.say(t, chatID, "1", "One. <image>pier</image>")
	f.prompts(t, chatID, "pier")
}

// In a free-form party every reply is a turn, and speakers can count apart.
func TestPictureLimitInAFreeFormParty(t *testing.T) {
	for _, apart := range []bool{false, true} {
		t.Run(fmt.Sprintf("per speaker %v", apart), func(t *testing.T) {
			f := newPictureFixture(t, nil)
			chatID, ids := f.newPartyChat(t, "party", "", "Alice", "Bob")
			f.patchSettings(t, chatID, map[string]any{
				"image.auto_every": 1, "image.auto_max": 1, "image.auto_turns": 10, "image.auto_per_speaker": apart})
			f.partyFlowJob(t, chatID, "send", map[string]any{"text": "Hello."}, "send")
			want := []string{}
			for i, name := range []string{"Alice", "Bob", "Alice"} {
				pictured := i == 0 || i == 1 && apart
				f.queueTexts(name + " speaks.")
				if pictured {
					want = append(want, name+" in the rain")
					f.queueTexts(name + " in the rain")
				}
				rows := f.dbRows(t, chatID)
				f.partyFlowJob(t, chatID, "party", map[string]any{
					"member_ids": []string{ids[name]}, "after_row_id": rows[len(rows)-1].ID}, fmt.Sprintf("p%d", i))
				f.prompts(t, chatID, want...)
			}
		})
	}
}

// The daily maximum of a connection stops what nobody asked for by hand, says
// so on the job, and counts everything.
func TestDailyMaximumOfPictures(t *testing.T) {
	f := newPictureFixture(t, nil)
	conns, err := f.sp.Providers.ListConnections(f.ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	i := slices.IndexFunc(conns, func(c provider.Connection) bool { return c.Name == "pictures" })
	conn, err := f.sp.Providers.UpdateConnection(f.ctx, conns[i].ID, conns[i].Revision, provider.ConnectionPatch{Options: json.RawMessage(`{"daily_max":2}`)})
	if err != nil {
		t.Fatal(err)
	}
	today := func(want int) {
		t.Helper()
		resp := f.h.jsonReq(t, f.client, http.MethodGet, "/connections/"+conn.ID+"/images-today", nil)
		resp.expect(t, http.StatusOK)
		var out httpapi.ConnectionImagesTodayResponse
		resp.decode(t, &out)
		if out.Count != want {
			t.Fatalf("today = %d, want %d", out.Count, want)
		}
	}
	today(0)
	chatID := f.newChat(t, "daily")
	f.patchSettings(t, chatID, map[string]any{"image.auto_every": 0})
	f.say(t, chatID, "1", "One. <image>pier</image>")
	f.prompts(t, chatID, "pier")
	f.submitAction(t, chatID, "image", map[string]any{"prompt": "by hand"}, "hand")
	f.prompts(t, chatID, "pier", "by hand")
	today(2)
	f.say(t, chatID, "2", "Two. <image>boat</image>")
	f.prompts(t, chatID, "pier", "by hand")
	job := f.partyFlowJob(t, chatID, "image", map[string]any{"prompt": "again"}, "again")
	if job.State != "done" {
		t.Fatalf("by hand past the maximum: %+v", job)
	}
	f.prompts(t, chatID, "pier", "by hand", "again")
	today(3)

	rows := f.dbRows(t, chatID)
	replyID, pictureID := rows[len(rows)-1].ID, strings.Repeat("a", 32)
	if err := f.sp.Chat.AddReplyPicture(f.ctx, chatID, replyID, pictureID); err != nil {
		t.Fatal(err)
	}
	job = f.partyFlowJob(t, chatID, "image", map[string]any{"prompt": "auto", "reply_row_id": replyID, "id": pictureID}, "auto")
	if job.State != "done" || len(job.AttemptErrors) != 1 || job.AttemptErrors[0].Code != "daily_maximum" {
		t.Fatalf("automatic past the maximum: %+v", job)
	}
	today(3)
}

// An automatic picture still being made refuses no other of its turn: neither
// one asked for by hand nor a second one the reply asked for.
func TestAutomaticPictureLeavesRoomForOthers(t *testing.T) {
	f := newPictureFixture(t, nil)
	chatID := f.newChat(t, "beside")
	f.patchSettings(t, chatID, map[string]any{"image.auto_every": 0})
	entered := e2eRegisterBlockingImageExecutor(t, f.sp)
	f.say(t, chatID, "1", "One. <image>pier</image> <image>boat</image>")
	e2eWaitBlockedCall(t, entered)
	f.submitAction(t, chatID, "image", map[string]any{"prompt": "by hand"}, "hand").expect(t, http.StatusAccepted)
	pending, err := f.sp.Generation.PendingImages(f.ctx, chatID)
	if err != nil {
		t.Fatal(err)
	}
	got := []string{}
	for _, p := range pending {
		got = append(got, p.Prompt)
	}
	if want := []string{"pier", "boat", "by hand"}; !slices.Equal(got, want) {
		t.Fatalf("pending: %v, want %v", got, want)
	}
}

// A picture of one speaker that waited is made on the turn that has room again,
// also when that turn's reply gets a picture of its own.
func TestWaitingPictureIsMadeBesideAnotherSpeakers(t *testing.T) {
	f := newPictureFixture(t, nil)
	chatID, ids := f.newPartyChat(t, "beside", "", "Alice", "Bob")
	f.patchSettings(t, chatID, map[string]any{
		"image.auto_every": 1, "image.auto_max": 1, "image.auto_turns": 2, "image.auto_per_speaker": true})
	f.partyFlowJob(t, chatID, "send", map[string]any{"text": "Hello."}, "send")
	speak := func(key, name string, pictures ...string) {
		t.Helper()
		f.queueTexts(append([]string{name + " speaks."}, pictures...)...)
		rows := f.dbRows(t, chatID)
		f.partyFlowJob(t, chatID, "party", map[string]any{"member_ids": []string{ids[name]}, "after_row_id": rows[len(rows)-1].ID}, key)
	}
	speak("p1", "Alice", "first")
	f.prompts(t, chatID, "first")
	speak("p2", "Alice")
	f.prompts(t, chatID, "first")
	speak("p3", "Bob", "of Bob", "of Alice")
	f.prompts(t, chatID, "first", "of Bob", "of Alice")
}
