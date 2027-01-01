package images

import (
	"testing"

	"chronicles-decree/server/internal/storage"
)

// A picture belongs to the turn it was asked for, whatever happens to the chat
// while it waits behind another one.
func TestWaitingPictureKeepsItsTurn(t *testing.T) {
	env := newTestEnv(t)
	ch := env.createChat("turns")
	owner := chatOwner(ch.ID)
	first := env.appendRow(ch.ID, "user", "one", nil).ID
	second := env.appendRow(ch.ID, "user", "two", nil).ID
	making := env.mustSubmit(owner, "image", map[string]any{"mode": "raw", "prompt": "a", "anchor_turn_id": first}, "a")
	waiting := env.mustSubmit(owner, "image", map[string]any{"mode": "raw", "prompt": "b"}, "b")
	waitSignal(t, env.providerStarted, "the first picture")
	env.appendRow(ch.ID, "user", "three", nil)
	env.releaseProvider()
	env.waitActionTerminal(owner, making.Action.ID)
	id, _ := env.waitActionTerminal(owner, waiting.Action.ID).Outcome["image_id"].(string)
	img, err := env.mgr.Get(env.ctx, ch.ID, id)
	if err != nil || img.AnchorTurnID == nil || *img.AnchorTurnID != second {
		t.Fatalf("picture = %+v, %v; want it on %s", img, err, second)
	}
}

// A deleted turn leaves the picture that is being made to the gallery, and the
// one that waits is never started.
func TestDeletedTurnAndItsUnfinishedPictures(t *testing.T) {
	env := newTestEnv(t)
	ch := env.createChat("gone")
	owner := chatOwner(ch.ID)
	first := env.appendRow(ch.ID, "user", "one", nil).ID
	second := env.appendRow(ch.ID, "user", "two", nil).ID
	making := env.mustSubmit(owner, "image", map[string]any{"mode": "raw", "prompt": "a", "anchor_turn_id": first}, "a")
	waiting := env.mustSubmit(owner, "image", map[string]any{"mode": "raw", "prompt": "b"}, "b")
	waitSignal(t, env.providerStarted, "the first picture")
	if err := env.chat.WriteTx(env.ctx, ch.ID, func(tx storage.Tx) error {
		if _, err := tx.Exec(env.ctx, `DELETE FROM chat_row`); err != nil {
			return err
		}
		return env.mgr.RemoveTurnsTx(env.ctx, tx, []string{first, second})
	}); err != nil {
		t.Fatal(err)
	}
	env.releaseProvider()
	if act := env.waitActionTerminal(owner, making.Action.ID); act.State != "done" {
		t.Errorf("picture being made = %+v, want done", act)
	}
	if act := env.waitActionTerminal(owner, waiting.Action.ID); act.State != "cancelled" {
		t.Errorf("waiting picture = %+v, want cancelled", act)
	}
	if left := env.rawImages(ch.ID); len(left) != 1 || !left[0].Removed || left[0].Status != StatusReady {
		t.Errorf("pictures = %+v, want one kept in the gallery", left)
	}
}
