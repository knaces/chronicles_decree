package storage_test

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"testing"

	"chronicles-decree/server/src/storage"
)

// seedTurnAt inserts one chat turn at an explicit display position.
func seedTurnAt(t *testing.T, store *storage.Manager, chatID int64, text string, position float64) storage.ChatTurn {
	t.Helper()
	member := int64(0)
	turn, err := store.AppendChatTurnAtMeta(context.Background(), chatID, "user", &member,
		text, "", "", position, storage.TurnMeta{})
	if err != nil {
		t.Fatalf("AppendChatTurnAtMeta %q: %v", text, err)
	}
	return turn
}

// seedFive seeds five turns at 1000..5000.
func seedFive(t *testing.T, store *storage.Manager, chatID int64) []storage.ChatTurn {
	t.Helper()
	turns := make([]storage.ChatTurn, 0, 5)
	for i := 1; i <= 5; i++ {
		turns = append(turns, seedTurnAt(t, store, chatID, fmt.Sprintf("turn-%d", i), float64(i)*1000))
	}
	return turns
}

func remainingIDs(t *testing.T, store *storage.Manager, chatID int64) []int64 {
	t.Helper()
	turns, err := store.ListChatTurns(context.Background(), chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	ids := make([]int64, len(turns))
	for i, turn := range turns {
		ids[i] = turn.ID
	}
	return ids
}

func edge(turn storage.ChatTurn) storage.TurnEdge {
	return storage.TurnEdge{Position: turn.Position, ID: turn.ID}
}

// TestDeleteChatTurnRangeTies pins the (position, id) tie rule: a range is
// half-open on the upper edge and inclusive on the lower edge, while the
// after primitive excludes its edge row.
func TestDeleteChatTurnRangeTies(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	seed := func(t *testing.T) (*storage.Manager, int64, []storage.ChatTurn) {
		t.Helper()
		store := newManager(t)
		chatID, err := store.CreateChat(ctx)
		if err != nil {
			t.Fatalf("CreateChat: %v", err)
		}
		turns := []storage.ChatTurn{
			seedTurnAt(t, store, chatID, "a", 1000),
			seedTurnAt(t, store, chatID, "b", 2000),
			seedTurnAt(t, store, chatID, "c", 2000),
			seedTurnAt(t, store, chatID, "d", 3000),
		}
		return store, chatID, turns
	}

	t.Run("range-splits-same-position", func(t *testing.T) {
		t.Parallel()
		store, chatID, turns := seed(t)
		b, c, d := turns[1], turns[2], turns[3]
		if !(b.ID < c.ID) {
			t.Fatalf("seed ids b=%d c=%d, want b before c", b.ID, c.ID)
		}
		hi := edge(d)
		ids, images, err := store.DeleteChatTurnRange(ctx, chatID, edge(b), &hi, false)
		if err != nil {
			t.Fatalf("DeleteChatTurnRange: %v", err)
		}
		if want := []int64{b.ID, c.ID}; !slices.Equal(ids, want) {
			t.Fatalf("deleted ids = %v, want %v", ids, want)
		}
		if images != nil {
			t.Fatalf("images = %v, want nil", images)
		}
		if got, want := remainingIDs(t, store, chatID), []int64{turns[0].ID, d.ID}; !slices.Equal(got, want) {
			t.Fatalf("survivors = %v, want %v", got, want)
		}
	})

	t.Run("after-excludes-edge-row", func(t *testing.T) {
		t.Parallel()
		store, chatID, turns := seed(t)
		b, c, d := turns[1], turns[2], turns[3]
		ids, _, err := store.DeleteChatTurnsAfter(ctx, chatID, edge(b), false)
		if err != nil {
			t.Fatalf("DeleteChatTurnsAfter: %v", err)
		}
		if want := []int64{c.ID, d.ID}; !slices.Equal(ids, want) {
			t.Fatalf("deleted ids = %v, want %v", ids, want)
		}
		if got, want := remainingIDs(t, store, chatID), []int64{turns[0].ID, b.ID}; !slices.Equal(got, want) {
			t.Fatalf("survivors = %v, want %v", got, want)
		}
	})

	t.Run("after-newest-is-empty", func(t *testing.T) {
		t.Parallel()
		store, chatID, turns := seed(t)
		ids, images, err := store.DeleteChatTurnsAfter(ctx, chatID, edge(turns[3]), true)
		if err != nil {
			t.Fatalf("DeleteChatTurnsAfter: %v", err)
		}
		if ids != nil || images != nil {
			t.Fatalf("empty delete = %v, %v, want nil, nil", ids, images)
		}
		if got, want := remainingIDs(t, store, chatID), []int64{turns[0].ID, turns[1].ID, turns[2].ID, turns[3].ID}; !slices.Equal(got, want) {
			t.Fatalf("survivors = %v, want %v", got, want)
		}
	})
}

// TestDeleteChatTurnRangeSlices pins start/middle/end and unbounded ranges
// against a five-turn history, including the empty range no-op.
func TestDeleteChatTurnRangeSlices(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	cases := []struct {
		name string
		lo   func([]storage.ChatTurn) storage.TurnEdge
		hi   func([]storage.ChatTurn) *storage.TurnEdge
		want func([]storage.ChatTurn) []int64
	}{
		{
			name: "start",
			lo:   func(turns []storage.ChatTurn) storage.TurnEdge { return edge(turns[0]) },
			hi:   func(turns []storage.ChatTurn) *storage.TurnEdge { h := edge(turns[1]); return &h },
			want: func(turns []storage.ChatTurn) []int64 { return []int64{turns[0].ID} },
		},
		{
			name: "middle",
			lo:   func(turns []storage.ChatTurn) storage.TurnEdge { return edge(turns[1]) },
			hi:   func(turns []storage.ChatTurn) *storage.TurnEdge { h := edge(turns[3]); return &h },
			want: func(turns []storage.ChatTurn) []int64 { return []int64{turns[1].ID, turns[2].ID} },
		},
		{
			name: "end",
			lo:   func(turns []storage.ChatTurn) storage.TurnEdge { return edge(turns[3]) },
			hi:   func(turns []storage.ChatTurn) *storage.TurnEdge { h := edge(turns[4]); return &h },
			want: func(turns []storage.ChatTurn) []int64 { return []int64{turns[3].ID} },
		},
		{
			name: "unbounded-to-newest",
			lo:   func(turns []storage.ChatTurn) storage.TurnEdge { return edge(turns[4]) },
			hi:   func([]storage.ChatTurn) *storage.TurnEdge { return nil },
			want: func(turns []storage.ChatTurn) []int64 { return []int64{turns[4].ID} },
		},
		{
			name: "empty",
			lo:   func(turns []storage.ChatTurn) storage.TurnEdge { return edge(turns[2]) },
			hi:   func(turns []storage.ChatTurn) *storage.TurnEdge { h := edge(turns[2]); return &h },
			want: func([]storage.ChatTurn) []int64 { return nil },
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			store := newManager(t)
			chatID, err := store.CreateChat(ctx)
			if err != nil {
				t.Fatalf("CreateChat: %v", err)
			}
			turns := seedFive(t, store, chatID)
			want := tc.want(turns)
			ids, images, err := store.DeleteChatTurnRange(ctx, chatID, tc.lo(turns), tc.hi(turns), false)
			if err != nil {
				t.Fatalf("DeleteChatTurnRange: %v", err)
			}
			if !slices.Equal(ids, want) {
				t.Fatalf("deleted ids = %v, want %v", ids, want)
			}
			if images != nil {
				t.Fatalf("images = %v, want nil", images)
			}
			all := make([]int64, len(turns))
			for i, turn := range turns {
				all[i] = turn.ID
			}
			var survivors []int64
			for _, id := range all {
				if !slices.Contains(want, id) {
					survivors = append(survivors, id)
				}
			}
			if got := remainingIDs(t, store, chatID); !slices.Equal(got, survivors) {
				t.Fatalf("survivors = %v, want %v", got, survivors)
			}
		})
	}
}

// TestDeleteChatTurnRangeImages pins the image contract: kept rows re-anchor
// to the nearest surviving turn below the range (NULL when none), and an
// includeImages delete returns the removed rows with their paths.
func TestDeleteChatTurnRangeImages(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	store := newManager(t)
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	turns := seedFive(t, store, chatID)
	third, fourth := turns[2], turns[3]
	fourthID := fourth.ID
	lateImage, err := store.CreateImage(ctx, chatID, storage.ImageRecord{
		Position: 4500, AnchorTurnID: &fourthID, Status: "ready", Origin: "manual", Path: "late.png",
	})
	if err != nil {
		t.Fatalf("CreateImage late: %v", err)
	}
	firstID := turns[0].ID
	earlyImage, err := store.CreateImage(ctx, chatID, storage.ImageRecord{
		Position: 500, AnchorTurnID: &firstID, Status: "ready", Origin: "manual", Path: "early.png",
	})
	if err != nil {
		t.Fatalf("CreateImage early: %v", err)
	}

	// [turn3, turn5) keeps the image row and moves it below the range: turn3 is
	// deleted too, so the nearest survivor is turn2.
	hi := edge(turns[4])
	ids, removed, err := store.DeleteChatTurnRange(ctx, chatID, edge(third), &hi, false)
	if err != nil {
		t.Fatalf("DeleteChatTurnRange keep-images: %v", err)
	}
	if want := []int64{third.ID, fourth.ID}; !slices.Equal(ids, want) {
		t.Fatalf("deleted ids = %v, want %v", ids, want)
	}
	if removed != nil {
		t.Fatalf("removed images = %v, want nil", removed)
	}
	image, err := store.GetImage(ctx, chatID, lateImage)
	if err != nil {
		t.Fatalf("GetImage late: %v", err)
	}
	if image.AnchorTurnID == nil || *image.AnchorTurnID != turns[1].ID {
		t.Fatalf("late image anchor = %v, want %d", image.AnchorTurnID, turns[1].ID)
	}

	// [turn1, turn3) with includeImages removes both images: the early one is
	// anchored to turn1, the moved one to turn2.
	hi = edge(turns[2])
	ids, removed, err = store.DeleteChatTurnRange(ctx, chatID, edge(turns[0]), &hi, true)
	if err != nil {
		t.Fatalf("DeleteChatTurnRange with images: %v", err)
	}
	if want := []int64{turns[0].ID, turns[1].ID}; !slices.Equal(ids, want) {
		t.Fatalf("deleted ids = %v, want %v", ids, want)
	}
	gotImages := make(map[int64]string, len(removed))
	for _, rec := range removed {
		gotImages[rec.ID] = rec.Path
	}
	if len(gotImages) != 2 || gotImages[lateImage] != "late.png" || gotImages[earlyImage] != "early.png" {
		t.Fatalf("removed images = %+v", removed)
	}
	for _, id := range []int64{lateImage, earlyImage} {
		if _, err := store.GetImage(ctx, chatID, id); !errors.Is(err, storage.ErrNotFound) {
			t.Fatalf("image %d survived delete: %v", id, err)
		}
	}
	if got, want := remainingIDs(t, store, chatID), []int64{turns[4].ID}; !slices.Equal(got, want) {
		t.Fatalf("survivors = %v, want %v", got, want)
	}
}

// TestDeleteChatTurnRangeImageNullAnchor pins the first-turn case: a kept
// image with no surviving turn below the range anchors to NULL.
func TestDeleteChatTurnRangeImageNullAnchor(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	store := newManager(t)
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	first := seedTurnAt(t, store, chatID, "first", 1000)
	second := seedTurnAt(t, store, chatID, "second", 2000)
	firstID := first.ID
	imageID, err := store.CreateImage(ctx, chatID, storage.ImageRecord{
		Position: 500, AnchorTurnID: &firstID, Status: "ready", Origin: "manual", Path: "one.png",
	})
	if err != nil {
		t.Fatalf("CreateImage: %v", err)
	}
	hi := edge(second)
	ids, _, err := store.DeleteChatTurnRange(ctx, chatID, edge(first), &hi, false)
	if err != nil {
		t.Fatalf("DeleteChatTurnRange: %v", err)
	}
	if want := []int64{first.ID}; !slices.Equal(ids, want) {
		t.Fatalf("deleted ids = %v, want %v", ids, want)
	}
	image, err := store.GetImage(ctx, chatID, imageID)
	if err != nil {
		t.Fatalf("GetImage: %v", err)
	}
	if image.AnchorTurnID != nil {
		t.Fatalf("image anchor = %d, want NULL", *image.AnchorTurnID)
	}
}

// TestDeleteChatTurnRangeParents pins the parent cleanup: surviving parent_ids
// drop the deleted ids and the self-FK nulls parent_id.
func TestDeleteChatTurnRangeParents(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	store := newManager(t)
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	turns := seedFive(t, store, chatID)
	db, err := store.Chat(ctx, chatID)
	if err != nil {
		t.Fatalf("Chat: %v", err)
	}
	parentIDs := fmt.Sprintf("[%d,%d]", turns[1].ID, turns[2].ID)
	if _, err := db.ExecContext(ctx,
		`UPDATE chatlog SET parent_id = ?, parent_ids = ? WHERE id = ?`,
		turns[2].ID, parentIDs, turns[3].ID); err != nil {
		t.Fatalf("set parents: %v", err)
	}

	// [turn2, turn4) deletes turn2 and turn3 but not the dependent turn4.
	hi := edge(turns[3])
	ids, _, err := store.DeleteChatTurnRange(ctx, chatID, edge(turns[1]), &hi, false)
	if err != nil {
		t.Fatalf("DeleteChatTurnRange: %v", err)
	}
	if want := []int64{turns[1].ID, turns[2].ID}; !slices.Equal(ids, want) {
		t.Fatalf("deleted ids = %v, want %v", ids, want)
	}
	kept, err := store.ChatTurnByID(ctx, chatID, turns[3].ID)
	if err != nil {
		t.Fatalf("ChatTurnByID: %v", err)
	}
	if kept.ParentID != 0 {
		t.Fatalf("parent_id = %d, want 0 (FK NULL)", kept.ParentID)
	}
	if len(kept.ParentIDs) != 0 {
		t.Fatalf("parent_ids = %v, want empty", kept.ParentIDs)
	}
	if got, want := remainingIDs(t, store, chatID),
		[]int64{turns[0].ID, turns[3].ID, turns[4].ID}; !slices.Equal(got, want) {
		t.Fatalf("survivors = %v, want %v", got, want)
	}
}
