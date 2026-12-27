package httpapi_test

import (
	"fmt"
	"slices"
	"testing"
	"time"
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
	if queued, err := f.sp.Generation.QueuedImages(f.ctx, chatID); err != nil || len(queued) != 0 {
		t.Fatalf("still queued: %v, %v", queued, err)
	}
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
