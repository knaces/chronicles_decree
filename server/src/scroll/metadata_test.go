package scroll_test

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/src/scroll"
)

// TestPayloadMetadata pins the window-budget fields the context meter
// relies on: envelope, RB, and the turn counter since the checkpoint.
func TestPayloadMetadata(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()

	first, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	if first.MaxWindow != scroll.DefaultMaxWindow {
		t.Fatalf("max_window = %d, want %d", first.MaxWindow, scroll.DefaultMaxWindow)
	}
	if first.RebuildTurns != scroll.AutoRebuildTurns(scroll.DefaultMaxWindow) {
		t.Fatalf("rebuild_turns = %d, want auto %d", first.RebuildTurns, scroll.AutoRebuildTurns(scroll.DefaultMaxWindow))
	}
	if first.TurnsSinceRebuild != 0 {
		t.Fatalf("turns_since_rebuild = %d after rebuild, want 0", first.TurnsSinceRebuild)
	}

	// Appends roll without a rebuild: the counter tracks logical turns.
	turns := addTurns(t, store, chatID, 3)
	m.Notify(chatID, scroll.Change{Kind: scroll.ChangeAppended})
	second, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow 2: %v", err)
	}
	if second.TurnsSinceRebuild != 3 {
		t.Fatalf("turns_since_rebuild = %d, want 3", second.TurnsSinceRebuild)
	}

	// A dirty edit forces a rebuild and resets the counter.
	touched := turns[len(turns)-1].ID
	if touched == 0 {
		t.Fatal("no turn block to touch")
	}
	m.Notify(chatID, scroll.Change{Kind: scroll.ChangeEdited, OldestTouched: touched})
	third, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow 3: %v", err)
	}
	if third.TurnsSinceRebuild != 0 {
		t.Fatalf("turns_since_rebuild after rebuild = %d, want 0", third.TurnsSinceRebuild)
	}
}

// TestPayloadMarksCompressedTurns pins the compressed flag: middle-buffer
// turns that used compressed_text are reported as such, raw ones are not.
func TestPayloadMarksCompressedTurns(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()

	// Long turns so older history overflows the verbatim bucket, leaving
	// the oldest fitted turns in the compression bucket.
	m.MaxWindow = 12000
	member := int64(0)
	text := strings.Repeat("word ", 120) // ~600 runes
	var ids []int64
	for i := 0; i < 20; i++ {
		turn, err := store.AppendChatTurn(ctx, chatID, "user", &member, text, "")
		if err != nil {
			t.Fatalf("AppendChatTurn: %v", err)
		}
		ids = append(ids, turn.ID)
	}

	// The oldest compression-bucket turn.
	target := ids[4]
	if err := store.SetCompressedText(ctx, chatID, target, "tiny"); err != nil {
		t.Fatalf("SetCompressedText: %v", err)
	}

	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	var seen, compressed int
	for _, b := range payload.Blocks {
		if b.Source != scroll.SourceChatTurn {
			continue
		}
		seen++
		if b.Compressed {
			compressed++
			if b.TurnID != target {
				t.Fatalf("unexpected compressed turn %d", b.TurnID)
			}
			if b.Text != "tiny" {
				t.Fatalf("compressed block text = %q", b.Text)
			}
		}
	}
	if seen == 0 {
		t.Fatal("no turn blocks in payload")
	}
	if compressed != 1 {
		t.Fatalf("compressed blocks = %d, want 1", compressed)
	}
}
