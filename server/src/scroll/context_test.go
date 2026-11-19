package scroll_test

import (
	"context"
	"testing"
)

// TestContextSettingsBudgetOverride pins that a chat-level context
// override wins over the manager envelope and is reported in the payload.
func TestContextSettingsBudgetOverride(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	addTurns(t, store, chatID, 4)
	ctx := context.Background()
	if err := store.SetUniverseSetting(ctx, chatID, "context.settings",
		`{"max_tokens":12000,"rebuild_turns":3}`); err != nil {
		t.Fatalf("stamp context settings: %v", err)
	}

	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	if payload.MaxWindow != 12000 || payload.RebuildTurns != 3 {
		t.Fatalf("budget = %d/%d, want 12000/3", payload.MaxWindow, payload.RebuildTurns)
	}
	if payload.TurnsSinceRebuild != 0 {
		t.Fatalf("turns since rebuild = %d", payload.TurnsSinceRebuild)
	}
}
