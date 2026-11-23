package storage_test

import (
	"context"
	"errors"
	"testing"

	"chronicles-decree/server/src/storage"
)

// TestImagePositions pins display ordering across chatlog and image
// rows: every new image lands after the current maximum.
func TestImagePositions(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}

	pos, err := store.NextImagePosition(ctx, chatID)
	if err != nil || pos != 1000 {
		t.Fatalf("empty next position = %v, err=%v", pos, err)
	}

	turn := appendTurn(t, store, chatID, "one")
	pos, err = store.NextImagePosition(ctx, chatID)
	if err != nil || pos != turn.Position+1000 {
		t.Fatalf("after turn next position = %v, err=%v", pos, err)
	}

	anchor := turn.ID
	first, err := store.CreateImage(ctx, chatID, storage.ImageRecord{
		Position: 500, AnchorTurnID: &anchor, Status: "queued", Origin: "auto",
	})
	if err != nil {
		t.Fatalf("CreateImage: %v", err)
	}
	second, err := store.CreateImage(ctx, chatID, storage.ImageRecord{
		Position: 3000, Status: "ready", Origin: "manual", Prompt: "p",
	})
	if err != nil {
		t.Fatalf("CreateImage second: %v", err)
	}

	list, err := store.ListImages(ctx, chatID, nil)
	if err != nil {
		t.Fatalf("ListImages: %v", err)
	}
	if len(list) != 2 || list[0].ID != first || list[1].ID != second {
		t.Fatalf("order = %+v", list)
	}

	byTurn, err := store.ListImages(ctx, chatID, &anchor)
	if err != nil {
		t.Fatalf("ListImages by turn: %v", err)
	}
	if len(byTurn) != 1 || byTurn[0].ID != first {
		t.Fatalf("by turn = %+v", byTurn)
	}

	// Images never mutate the chat log.
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil || len(turns) != 1 {
		t.Fatalf("turns = %+v, err=%v", turns, err)
	}
}

// TestImageCRUD pins round-trip fields, updates, and deletion.
func TestImageCRUD(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}

	id, err := store.CreateImage(ctx, chatID, storage.ImageRecord{
		Position: 1000, Status: "queued", Origin: "manual",
		Focus: "environment", FocusText: "the porch",
		Prompt: "draft", CreatedAt: 1, UpdatedAt: 1,
	})
	if err != nil {
		t.Fatalf("CreateImage: %v", err)
	}
	got, err := store.GetImage(ctx, chatID, id)
	if err != nil {
		t.Fatalf("GetImage: %v", err)
	}
	if got.Status != "queued" || got.Focus != "environment" || got.FocusText != "the porch" || got.Prompt != "draft" {
		t.Fatalf("roundtrip = %+v", got)
	}

	got.Status = "ready"
	got.Path = "images/1/1.png"
	got.MIME = "image/png"
	got.Width = 1024
	got.Height = 768
	got.Seed = 42
	got.Provider = "mock"
	got.Model = "img-1"
	got.Negative = "blurry"
	got.UpdatedAt = 2
	if err := store.UpdateImage(ctx, chatID, got); err != nil {
		t.Fatalf("UpdateImage: %v", err)
	}
	got, err = store.GetImage(ctx, chatID, id)
	if err != nil {
		t.Fatalf("GetImage after update: %v", err)
	}
	if got.Status != "ready" || got.Path != "images/1/1.png" || got.Width != 1024 ||
		got.Height != 768 || got.Seed != 42 || got.Provider != "mock" || got.Model != "img-1" {
		t.Fatalf("updated = %+v", got)
	}

	if err := store.DeleteImage(ctx, chatID, id); err != nil {
		t.Fatalf("DeleteImage: %v", err)
	}
	if _, err := store.GetImage(ctx, chatID, id); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("missing image error = %v", err)
	}
	if err := store.DeleteImage(ctx, chatID, id); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("double delete error = %v", err)
	}
}

// TestCommitTurnGroupReanchorsDraftImages pins C-03: an image queued while a
// reply was still a draft moves to the committed turn when the group commits.
func TestCommitTurnGroupReanchorsDraftImages(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	anchor := appendTurn(t, store, chatID, "prompt")
	if err := store.CreateTurnGroup(ctx, chatID, storage.TurnGroupRecord{GroupID: "g1"}); err != nil {
		t.Fatalf("CreateTurnGroup: %v", err)
	}
	anchorID := anchor.ID
	imageID, err := store.CreateImage(ctx, chatID, storage.ImageRecord{
		Position: 2500, AnchorTurnID: &anchorID, Status: "queued", Origin: "auto",
		DraftKey: "g1:main",
	})
	if err != nil {
		t.Fatalf("CreateImage: %v", err)
	}
	turns, err := store.CommitTurnGroup(ctx, chatID, "g1", []storage.CommittedTurn{{
		DraftKey: "g1:main", Role: "assistant", Text: "reply", Position: 2000,
	}})
	if err != nil {
		t.Fatalf("CommitTurnGroup: %v", err)
	}
	if len(turns) != 1 {
		t.Fatalf("committed turns = %+v", turns)
	}
	image, err := store.GetImage(ctx, chatID, imageID)
	if err != nil {
		t.Fatalf("GetImage: %v", err)
	}
	if image.AnchorTurnID == nil || *image.AnchorTurnID != turns[0].ID {
		t.Fatalf("image anchor = %+v, want turn %d", image.AnchorTurnID, turns[0].ID)
	}
	if image.DraftKey != "" {
		t.Fatalf("draft key survived commit: %q", image.DraftKey)
	}
}

// TestReopenGroupReanchorsImages pins A-08: deleting the committed group turns
// during a swipe moves their images to the nearest surviving lower turn.
func TestReopenGroupReanchorsImages(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	prompt := appendTurn(t, store, chatID, "prompt")
	reply, err := store.AppendChatTurnMeta(ctx, chatID, "assistant", nil, "reply", "", "",
		storage.TurnMeta{GroupID: "g1", AnchorTurnID: prompt.ID})
	if err != nil {
		t.Fatalf("append reply: %v", err)
	}
	replyID := reply.ID
	imageID, err := store.CreateImage(ctx, chatID, storage.ImageRecord{
		Position: reply.Position + 500, AnchorTurnID: &replyID, Status: "ready", Origin: "auto",
	})
	if err != nil {
		t.Fatalf("CreateImage: %v", err)
	}
	if err := store.CreateTurnGroup(ctx, chatID, storage.TurnGroupRecord{GroupID: "g1", State: "generating"}); err != nil {
		t.Fatalf("CreateTurnGroup: %v", err)
	}
	if err := store.ReopenGroup(ctx, chatID, storage.TurnGroupRecord{GroupID: "g1", State: "generating"},
		[]int64{reply.ID}, nil); err != nil {
		t.Fatalf("ReopenGroup: %v", err)
	}
	image, err := store.GetImage(ctx, chatID, imageID)
	if err != nil {
		t.Fatalf("GetImage: %v", err)
	}
	if image.AnchorTurnID == nil || *image.AnchorTurnID != prompt.ID {
		t.Fatalf("image anchor = %+v, want the surviving prompt %d", image.AnchorTurnID, prompt.ID)
	}
}
