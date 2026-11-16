package storage_test

import (
	"context"
	"fmt"
	"testing"

	"chronicles-decree/server/src/storage"
)

// seedWindowTurns inserts `n` turns with alternating roles and origins.
func seedWindowTurns(t *testing.T, store *storage.Manager, ctx context.Context, chatID int64, n int) []storage.ChatTurn {
	t.Helper()
	member := int64(0)
	other := int64(2)
	out := make([]storage.ChatTurn, 0, n)
	for i := 0; i < n; i++ {
		role := "user"
		origin := ""
		m := &member
		switch i % 3 {
		case 1:
			role = "assistant"
			origin = "party"
			m = &other
		case 2:
			role = "assistant"
			origin = "universe"
			m = nil
		}
		turn, err := store.AppendChatTurnOrigin(ctx, chatID, role, m, fmt.Sprintf("turn %02d body", i), "", origin)
		if err != nil {
			t.Fatalf("append %d: %v", i, err)
		}
		out = append(out, turn)
	}
	return out
}

func TestTurnWindowPaginationAndFilters(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	seeded := seedWindowTurns(t, store, ctx, chatID, 12)

	// Newest window with a limit; rows stay in display order.
	win, err := store.ListChatTurnsWindow(ctx, chatID, storage.TurnWindowQuery{Limit: 4})
	if err != nil {
		t.Fatalf("newest window: %v", err)
	}
	if len(win.Turns) != 4 || !win.HasMore {
		t.Fatalf("newest window = %d has_more=%v", len(win.Turns), win.HasMore)
	}
	if win.Turns[0].ID != seeded[8].ID || win.Turns[3].ID != seeded[11].ID {
		t.Fatalf("newest ids = %v", turnIDs(win.Turns))
	}
	if win.NextBefore != seeded[8].Position {
		t.Fatalf("next_before = %v, want %v", win.NextBefore, seeded[8].Position)
	}

	// Before cursor walks backwards without overlap.
	older, err := store.ListChatTurnsWindow(ctx, chatID, storage.TurnWindowQuery{
		Before: win.NextBefore, Limit: 4,
	})
	if err != nil {
		t.Fatalf("older window: %v", err)
	}
	if len(older.Turns) != 4 || !older.HasMore {
		t.Fatalf("older window = %d has_more=%v", len(older.Turns), older.HasMore)
	}
	if older.Turns[3].ID != seeded[7].ID {
		t.Fatalf("older tail = %d, want %d", older.Turns[3].ID, seeded[7].ID)
	}
	if older.NextBefore != seeded[4].Position {
		t.Fatalf("older next_before = %v", older.NextBefore)
	}

	// Final window has no continuation.
	last, err := store.ListChatTurnsWindow(ctx, chatID, storage.TurnWindowQuery{
		Before: older.NextBefore, Limit: 4,
	})
	if err != nil {
		t.Fatalf("last window: %v", err)
	}
	if len(last.Turns) != 4 || last.HasMore {
		t.Fatalf("last window = %d has_more=%v", len(last.Turns), last.HasMore)
	}

	// Past the oldest row: empty window.
	empty, err := store.ListChatTurnsWindow(ctx, chatID, storage.TurnWindowQuery{
		Before: 0.5, Limit: 4,
	})
	if err != nil {
		t.Fatalf("empty window: %v", err)
	}
	if len(empty.Turns) != 0 || empty.HasMore {
		t.Fatalf("empty window = %+v", empty)
	}

	// A focus window ends at (and includes) the focused turn.
	focus, err := store.ListChatTurnsWindow(ctx, chatID, storage.TurnWindowQuery{
		Focus: seeded[5].ID, Limit: 3,
	})
	if err != nil {
		t.Fatalf("focus window: %v", err)
	}
	if len(focus.Turns) != 3 || focus.Turns[2].ID != seeded[5].ID {
		t.Fatalf("focus ids = %v", turnIDs(focus.Turns))
	}

	// Role/origin/member filters apply inside the window.
	party, err := store.ListChatTurnsWindow(ctx, chatID, storage.TurnWindowQuery{
		Origin: "party", Limit: 50,
	})
	if err != nil {
		t.Fatalf("origin filter: %v", err)
	}
	if len(party.Turns) == 0 {
		t.Fatal("party filter returned no turns")
	}
	for _, turn := range party.Turns {
		if turn.Origin != "party" {
			t.Fatalf("origin filter leaked %q", turn.Origin)
		}
	}

	assistant, err := store.ListChatTurnsWindow(ctx, chatID, storage.TurnWindowQuery{
		Role: "assistant", Limit: 50,
	})
	if err != nil {
		t.Fatalf("role filter: %v", err)
	}
	if len(assistant.Turns) != 8 {
		t.Fatalf("assistant turns = %d, want 8", len(assistant.Turns))
	}

	internal, err := store.ListChatTurnsWindow(ctx, chatID, storage.TurnWindowQuery{
		MemberNone: true, Limit: 50,
	})
	if err != nil {
		t.Fatalf("member filter: %v", err)
	}
	if len(internal.Turns) != 4 {
		t.Fatalf("internal turns = %d, want 4", len(internal.Turns))
	}

	query, err := store.ListChatTurnsWindow(ctx, chatID, storage.TurnWindowQuery{
		Query: "05", Limit: 50,
	})
	if err != nil {
		t.Fatalf("text filter: %v", err)
	}
	if len(query.Turns) != 1 || query.Turns[0].ID != seeded[5].ID {
		t.Fatalf("text filter = %v", turnIDs(query.Turns))
	}
}

func TestImageWindowPagination(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	for i := 0; i < 7; i++ {
		if _, err := store.CreateImage(ctx, chatID, storage.ImageRecord{
			TS: int64(i), Position: float64((i + 1) * 1000), Status: "ready", Origin: "manual",
		}); err != nil {
			t.Fatalf("create image %d: %v", i, err)
		}
	}
	win, err := store.ListImagesWindow(ctx, chatID, storage.ImageWindowQuery{Limit: 3})
	if err != nil {
		t.Fatalf("image window: %v", err)
	}
	if len(win.Images) != 3 || !win.HasMore {
		t.Fatalf("image window = %d has_more=%v", len(win.Images), win.HasMore)
	}
	if win.Images[0].Position != 5000 || win.Images[2].Position != 7000 {
		t.Fatalf("image positions = %v", []float64{win.Images[0].Position, win.Images[2].Position})
	}
	older, err := store.ListImagesWindow(ctx, chatID, storage.ImageWindowQuery{
		Before: win.NextBefore, Limit: 10,
	})
	if err != nil {
		t.Fatalf("older images: %v", err)
	}
	if len(older.Images) != 4 || older.HasMore {
		t.Fatalf("older images = %d has_more=%v", len(older.Images), older.HasMore)
	}
}

func BenchmarkTurnWindow10k(b *testing.B) {
	store, err := storage.Open(b.TempDir())
	if err != nil {
		b.Fatal(err)
	}
	defer func() { _ = store.Close() }()
	ctx := context.Background()
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		b.Fatal(err)
	}
	member := int64(0)
	for i := 0; i < 10_000; i++ {
		if _, err := store.AppendChatTurnOrigin(ctx, chatID, "user", &member, fmt.Sprintf("turn %d", i), "", ""); err != nil {
			b.Fatal(err)
		}
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, err := store.ListChatTurnsWindow(ctx, chatID, storage.TurnWindowQuery{Limit: 200}); err != nil {
			b.Fatal(err)
		}
	}
}
