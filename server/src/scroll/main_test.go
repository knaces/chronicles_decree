package scroll_test

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
)

// appendMainRows writes one two-round chat and returns its rows in order.
func appendMainRows(t *testing.T, store *storage.Manager, chatID int64) []storage.ChatTurn {
	t.Helper()
	ctx := context.Background()
	user := int64(0)
	texts := []struct {
		role string
		body string
	}{
		{"user", "first prompt"},
		{"assistant", "first reply"},
		{"user", "second prompt"},
		{"assistant", "second reply"},
	}
	rows := make([]storage.ChatTurn, 0, len(texts))
	for _, item := range texts {
		var member *int64
		if item.role == "user" {
			member = &user
		}
		meta := storage.TurnMeta{}
		if item.role == "assistant" {
			meta = storage.TurnMeta{Slot: "main", Phase: "reply", OwnerKind: "universe", TargetKind: "user"}
		}
		row, err := store.AppendChatTurnMeta(ctx, chatID, item.role, member, item.body, "", "", meta)
		if err != nil {
			t.Fatalf("append %s: %v", item.role, err)
		}
		rows = append(rows, row)
	}
	return rows
}

// blockTexts returns every block text of a payload, main included: the whole
// request as the provider sees it.
func blockTexts(payload scroll.Payload) []string {
	out := make([]string, 0, len(payload.Blocks)+len(payload.Main))
	for _, block := range payload.Blocks {
		out = append(out, block.Text)
	}
	for _, block := range payload.Main {
		out = append(out, block.Text)
	}
	return out
}

// TestWindowMainText pins the new-message pull: every row is history and the
// text is a synthetic user main charged as the current turn.
func TestWindowMainText(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()
	appendMainRows(t, store, chatID)

	payload, err := m.Window(ctx, chatID, scroll.Window{
		Main: scroll.Main{Kind: scroll.MainText, Text: "fresh prompt"},
	})
	if err != nil {
		t.Fatalf("Window: %v", err)
	}
	if len(payload.Main) != 1 {
		t.Fatalf("main blocks = %+v, want one", payload.Main)
	}
	if main := payload.Main[0]; main.Role != "user" || main.Text != "fresh prompt" {
		t.Fatalf("main = %+v", main)
	}
	for _, block := range payload.Blocks {
		if strings.Contains(block.Text, "fresh prompt") {
			t.Fatalf("main leaked into the history blocks: %+v", block)
		}
	}
	// The newest committed user row is still history: MainText strips nothing.
	if payload.Budget == nil || payload.Budget.Hard.CurrentTurn != len("fresh prompt") {
		t.Fatalf("CT charge = %+v, want the main text", payload.Budget)
	}
}

// TestWindowMainRefsStripsRef pins the reference pull: the referenced row and
// everything after it leave history, and the row text appears exactly once.
func TestWindowMainRefsStripsRef(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()
	rows := appendMainRows(t, store, chatID)
	ref := rows[2]

	win := scroll.Window{Main: scroll.Main{Kind: scroll.MainTurnRefs, TurnIDs: []int64{ref.ID}}}
	payload, err := m.Window(ctx, chatID, win)
	if err != nil {
		t.Fatalf("Window: %v", err)
	}
	for _, block := range payload.Blocks {
		if block.TurnID != 0 && block.TurnID >= ref.ID {
			t.Fatalf("row %d at/after the ref reached history: %+v", block.TurnID, block)
		}
	}
	if len(payload.Main) != 1 || payload.Main[0].Role != "user" || payload.Main[0].Text != ref.Text {
		t.Fatalf("main = %+v, want the referenced row", payload.Main)
	}
	if n := countTexts(blockTexts(payload), ref.Text); n != 1 {
		t.Fatalf("main text appears %d times, want exactly once: %v", n, blockTexts(payload))
	}

	// A repeated identical pull does not accumulate a second main block.
	again, err := m.Window(ctx, chatID, win)
	if err != nil {
		t.Fatalf("Window 2: %v", err)
	}
	if n := countTexts(blockTexts(again), ref.Text); n != 1 {
		t.Fatalf("second pull duplicated the main: %d", n)
	}
}

// TestWindowMainRefsForcesRebuild pins the frontier reset: a changed reference
// rebuilds instead of rolling an append, so a row appended after the first
// pull cannot be counted as a new round.
func TestWindowMainRefsForcesRebuild(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()
	rows := appendMainRows(t, store, chatID)

	// Build with a new-message pull.
	if _, err := m.Window(ctx, chatID, scroll.Window{
		Main: scroll.Main{Kind: scroll.MainText, Text: "prompt"},
	}); err != nil {
		t.Fatalf("Window: %v", err)
	}
	// A row lands after the build: a roll-append would report one new round.
	if _, err := store.AppendChatTurnMeta(ctx, chatID, "user", nil, "late row", "", "",
		storage.TurnMeta{OwnerKind: "user"}); err != nil {
		t.Fatalf("append late row: %v", err)
	}
	payload, err := m.Window(ctx, chatID, scroll.Window{
		Main: scroll.Main{Kind: scroll.MainTurnRefs, TurnIDs: []int64{rows[2].ID}},
	})
	if err != nil {
		t.Fatalf("Window refs: %v", err)
	}
	if payload.TurnsSinceRebuild != 0 {
		t.Fatalf("reference pull rolled an append: turnsSinceRebuild = %d, want 0", payload.TurnsSinceRebuild)
	}
}

func countTexts(texts []string, want string) int {
	n := 0
	for _, text := range texts {
		n += strings.Count(text, want)
	}
	return n
}
