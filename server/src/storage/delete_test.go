package storage_test

import (
	"context"
	"errors"
	"testing"

	"chronicles-decree/server/src/storage"
)

// TestDeleteChatTurnReanchorsImages pins the single-turn delete rule: keep the
// image row, move its anchor to the nearest earlier turn, or NULL when the
// deleted turn was the first.
func TestDeleteChatTurnReanchorsImages(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	member := int64(0)
	first, err := store.AppendChatTurn(ctx, chatID, "user", &member, "one", "")
	if err != nil {
		t.Fatalf("append first: %v", err)
	}
	second, err := store.AppendChatTurn(ctx, chatID, "assistant", nil, "two", "")
	if err != nil {
		t.Fatalf("append second: %v", err)
	}
	third, err := store.AppendChatTurn(ctx, chatID, "user", &member, "three", "")
	if err != nil {
		t.Fatalf("append third: %v", err)
	}
	thirdID := third.ID
	imageID, err := store.CreateImage(ctx, chatID, storage.ImageRecord{
		Position: 1500, AnchorTurnID: &thirdID, Status: "ready", Origin: "manual",
	})
	if err != nil {
		t.Fatalf("CreateImage third: %v", err)
	}
	if err := store.DeleteChatTurn(ctx, chatID, third.ID); err != nil {
		t.Fatalf("delete third: %v", err)
	}
	image, err := store.GetImage(ctx, chatID, imageID)
	if err != nil {
		t.Fatalf("get image: %v", err)
	}
	if image.AnchorTurnID == nil || *image.AnchorTurnID != second.ID {
		t.Fatalf("image anchor = %v, want %d", image.AnchorTurnID, second.ID)
	}

	firstID := first.ID
	firstImage, err := store.CreateImage(ctx, chatID, storage.ImageRecord{
		Position: 500, AnchorTurnID: &firstID, Status: "ready", Origin: "manual",
	})
	if err != nil {
		t.Fatalf("CreateImage first: %v", err)
	}
	if err := store.DeleteChatTurn(ctx, chatID, first.ID); err != nil {
		t.Fatalf("delete first: %v", err)
	}
	image, err = store.GetImage(ctx, chatID, firstImage)
	if err != nil {
		t.Fatalf("get first image: %v", err)
	}
	if image.AnchorTurnID != nil {
		t.Fatalf("first image anchor = %v, want NULL", *image.AnchorTurnID)
	}
}

// TestDeleteChat pins handle close + file removal + idempotent error.
func TestDeleteChat(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	id, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	member := int64(0)
	if _, err := store.AppendChatTurn(ctx, id, "user", &member, "hello", ""); err != nil {
		t.Fatalf("AppendChatTurn: %v", err)
	}
	if err := store.DeleteChat(ctx, id); err != nil {
		t.Fatalf("DeleteChat: %v", err)
	}
	if _, err := store.Chat(ctx, id); !errors.Is(err, storage.ErrChatNotFound) {
		t.Fatalf("Chat after delete = %v", err)
	}
	ids, err := store.ChatIDs(ctx)
	if err != nil {
		t.Fatalf("ChatIDs: %v", err)
	}
	if len(ids) != 0 {
		t.Fatalf("ids after delete = %v", ids)
	}
	if err := store.DeleteChat(ctx, id); !errors.Is(err, storage.ErrChatNotFound) {
		t.Fatalf("second delete = %v", err)
	}
}

// TestDeleteTurnsFromPositionImages pins the range rule: kept image rows move
// to the nearest surviving turn below the range, while includeImages removes
// the image rows anchored in the range.
func TestDeleteTurnsFromPositionImages(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	member := int64(0)
	first, err := store.AppendChatTurn(ctx, chatID, "user", &member, "one", "")
	if err != nil {
		t.Fatalf("append first: %v", err)
	}
	second, err := store.AppendChatTurn(ctx, chatID, "assistant", nil, "two", "")
	if err != nil {
		t.Fatalf("append second: %v", err)
	}
	third, err := store.AppendChatTurn(ctx, chatID, "user", &member, "three", "")
	if err != nil {
		t.Fatalf("append third: %v", err)
	}
	thirdID := third.ID
	imageID, err := store.CreateImage(ctx, chatID, storage.ImageRecord{
		Position: 3500, AnchorTurnID: &thirdID, Status: "ready", Origin: "manual",
	})
	if err != nil {
		t.Fatalf("CreateImage: %v", err)
	}
	if _, _, err := store.DeleteChatTurnsFromPositionWithImages(ctx, chatID, third.Position, false); err != nil {
		t.Fatalf("delete range: %v", err)
	}
	image, err := store.GetImage(ctx, chatID, imageID)
	if err != nil {
		t.Fatalf("get image: %v", err)
	}
	if image.AnchorTurnID == nil || *image.AnchorTurnID != second.ID {
		t.Fatalf("image anchor = %v, want %d", image.AnchorTurnID, second.ID)
	}

	secondID := second.ID
	secondImage, err := store.CreateImage(ctx, chatID, storage.ImageRecord{
		Position: 2500, AnchorTurnID: &secondID, Status: "ready", Origin: "manual",
	})
	if err != nil {
		t.Fatalf("CreateImage second: %v", err)
	}
	if _, removed, err := store.DeleteChatTurnsFromPositionWithImages(ctx, chatID, second.Position, true); err != nil {
		t.Fatalf("delete range with images: %v", err)
	} else if len(removed) != 2 {
		t.Fatalf("removed images = %+v", removed)
	}
	for _, id := range []int64{imageID, secondImage} {
		if _, err := store.GetImage(ctx, chatID, id); !errors.Is(err, storage.ErrNotFound) {
			t.Fatalf("image %d survived delete: %v", id, err)
		}
	}
	if turns, err := store.ListChatTurns(ctx, chatID); err != nil || len(turns) != 1 || turns[0].ID != first.ID {
		t.Fatalf("turns = %+v, err=%v", turns, err)
	}
}
