package compressor

import (
	"context"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/src/storage"
)

func TestServiceScan(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	for i := 0; i < 10; i++ {
		text := strings.Repeat("The dark forest hides a sword. ", 8)
		if _, err := store.AppendChatTurn(ctx, chatID, "assistant", nil, text, ""); err != nil {
			t.Fatalf("append: %v", err)
		}
	}

	svc := New(store, func(context.Context) Config { return DefaultConfig() }, nil)
	cfg := DefaultConfig()
	cfg.KeepTurns = 2
	cfg.MinChars = 20
	cfg.MaxPerScan = 20
	cfg.Provider = "heuristic"
	cfg.Rate = 0.5
	cfg.Timeout = 5 * time.Second
	svc.scan(chatID, cfg)

	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	for i, turn := range turns {
		if i < len(turns)-2 {
			if !turn.Compressed || turn.CompressedText == nil || *turn.CompressedText == "" {
				t.Fatalf("turn %d not compressed: %+v", turn.ID, turn)
			}
			if len([]rune(*turn.CompressedText)) >= len([]rune(turn.Text)) {
				t.Fatalf("turn %d did not shrink", turn.ID)
			}
		} else if turn.Compressed {
			t.Fatalf("newest turn %d was compressed", turn.ID)
		}
	}

	// Disabled config does nothing.
	if err := store.ClearCompressedText(ctx, chatID, turns[0].ID); err != nil {
		t.Fatalf("clear: %v", err)
	}
	disabled := cfg
	disabled.Enabled = false
	svc.scan(chatID, disabled)
	turns, _ = store.ListChatTurns(ctx, chatID)
	if turns[0].Compressed {
		t.Fatal("disabled service compressed a turn")
	}
}

// TestServiceSkipsLeasedTurns pins the edit lease: a turn the user is editing
// is never compressed and never written, and the next scan (lease released)
// compresses it.
func TestServiceSkipsLeasedTurns(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	for i := 0; i < 3; i++ {
		text := strings.Repeat("The dark forest hides a sword. ", 8)
		if _, err := store.AppendChatTurn(ctx, chatID, "assistant", nil, text, ""); err != nil {
			t.Fatalf("append: %v", err)
		}
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil || len(turns) != 3 {
		t.Fatalf("turns = %+v, err=%v", turns, err)
	}

	svc := New(store, func(context.Context) Config { return DefaultConfig() }, nil)
	leased := map[int64]bool{turns[0].ID: true, turns[1].ID: true}
	svc.SetLeaseChecker(func(_ int64, turnID int64) bool { return leased[turnID] })

	cfg := DefaultConfig()
	cfg.KeepTurns = 0
	cfg.MinChars = 20
	cfg.MaxPerScan = 10
	cfg.Provider = "heuristic"
	cfg.Rate = 0.5
	cfg.Timeout = 5 * time.Second
	svc.scan(chatID, cfg)

	turns, _ = store.ListChatTurns(ctx, chatID)
	for i := 0; i < 2; i++ {
		if turns[i].Compressed {
			t.Fatalf("leased turn %d was compressed", i)
		}
	}
	if !turns[2].Compressed {
		t.Fatal("unleased turn was not compressed")
	}

	// Releasing the lease lets the next scan pick the turns up.
	leased = map[int64]bool{}
	svc.scan(chatID, cfg)
	turns, _ = store.ListChatTurns(ctx, chatID)
	for i := 0; i < 2; i++ {
		if !turns[i].Compressed || turns[i].CompressedText == nil {
			t.Fatalf("released turn %d not compressed", i)
		}
	}
}
