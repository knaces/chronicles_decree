package chat_test

import (
	"context"
	"testing"

	"chronicles-decree/server/src/chat"
)

// TestF16ImageAnchor pins the image row invariant (F16): an image job attaches
// its row to an anchor turn, adds no chatlog row, and creates no TTS job. The
// image lives in the image table (anchored media), never in history, and the
// stack exposes no TTS runner to spawn.
func TestF16ImageAnchor(t *testing.T) {
	t.Parallel()
	m, _, store, chatID, _ := newImageStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&lockedTransport{reply: "unused"}, fakeSecrets{})

	member := int64(0)
	scene, err := store.AppendChatTurn(ctx, chatID, "assistant", &member, "the scene", "")
	if err != nil {
		t.Fatalf("append turn: %v", err)
	}
	before, err := store.CountChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("CountChatTurns: %v", err)
	}

	img, job, err := m.StartImage(ctx, chatID, chat.ImagePromptRequest{
		Mode: "raw", Prompt: "a lantern in fog",
	}, "manual")
	if err != nil {
		t.Fatalf("StartImage: %v", err)
	}
	// The anchor is chosen at admission, so the media block already has a
	// message to render under.
	if img.AnchorTurn == nil || *img.AnchorTurn != scene.ID {
		t.Fatalf("image anchor = %v, want the scene turn %d", img.AnchorTurn, scene.ID)
	}
	if view := waitJob(t, m, chatID, job.ID); view.State != chat.JobDone {
		t.Fatalf("image job = %+v", view)
	}

	after, err := store.CountChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("CountChatTurns after image: %v", err)
	}
	if after != before {
		t.Fatalf("chatlog rows = %d, want %d (an image is not a turn)", after, before)
	}

	// The job list is the stack's observable job surface: the only work an
	// image creates is the image job; no TTS kind or runner exists.
	imageJobs := 0
	for _, view := range m.ListJobs(chatID, false) {
		if view.Kind == chat.OpTTS || view.Operation == chat.OpTTS || view.Priority == chat.PriorityTTS {
			t.Fatalf("TTS job created by an image: %+v", view)
		}
		if view.Operation == chat.OpImage {
			imageJobs++
		}
	}
	if imageJobs != 1 {
		t.Fatalf("image jobs = %d, want 1", imageJobs)
	}

	images, err := m.ListImages(ctx, chatID, nil)
	if err != nil {
		t.Fatalf("ListImages: %v", err)
	}
	if len(images) != 1 || images[0].AnchorTurn == nil || *images[0].AnchorTurn != scene.ID {
		t.Fatalf("image rows = %+v, want one anchored to the scene turn", images)
	}
}
