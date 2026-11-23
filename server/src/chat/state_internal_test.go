package chat

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/src/action"
	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/storage"
)

// TestApplyStateWrites pins the model-write contract: only enabled,
// writable notes update; unknown/disabled/locked/over-long/empty updates
// are ignored; the chat-level toggle disables writes.
func TestApplyStateWrites(t *testing.T) {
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
	m := New(store, nil, nil, nil)

	off := false
	entries := []chatsettings.StateEntry{
		{Name: "Scene", Text: "Old scene.", Writable: true},
		{Name: "Locked", Text: "Keep me."},
		{Name: "Hidden", Text: "Off.", Writable: true, Enabled: &off},
	}
	if err := store.ReplaceChatState(ctx, chatID, chatsettings.ToRecords(entries)); err != nil {
		t.Fatalf("seed state: %v", err)
	}
	if err := m.applyStateWrites(ctx, chatID, map[string]string{
		"Scene":   "  Rain.  ",
		"Locked":  "nope",
		"Hidden":  "nope",
		"Unknown": "nope",
		"Empty":   "   ",
	}); err != nil {
		t.Fatalf("applyStateWrites: %v", err)
	}
	stored, err := m.ListState(ctx, chatID)
	if err != nil {
		t.Fatalf("ListState: %v", err)
	}
	byName := map[string]string{}
	for _, e := range stored {
		byName[e.Name] = e.Text
	}
	if byName["Scene"] != "Rain." {
		t.Fatalf("writable note not updated: %+v", stored)
	}
	if byName["Locked"] != "Keep me." || byName["Hidden"] != "Off." {
		t.Fatalf("locked/disabled note changed: %+v", stored)
	}
	if _, ok := byName["Unknown"]; ok {
		t.Fatalf("unknown note was created: %+v", stored)
	}

	// Over-long updates are ignored.
	if err := m.applyStateWrites(ctx, chatID, map[string]string{
		"Scene": strings.Repeat("x", maxStateTextLen+1),
	}); err != nil {
		t.Fatalf("long update: %v", err)
	}
	stored, _ = m.ListState(ctx, chatID)
	var scene string
	for _, entry := range stored {
		if entry.Name == "Scene" {
			scene = entry.Text
		}
	}
	if scene != "Rain." {
		t.Fatalf("over-long text applied: %+v", stored)
	}

	// The chat-level toggle disables all writes.
	if err := store.SetUniverseSetting(ctx, chatID, chatsettings.StateToggle, "false"); err != nil {
		t.Fatalf("toggle: %v", err)
	}
	if err := m.applyStateWrites(ctx, chatID, map[string]string{"Scene": "Sun."}); err != nil {
		t.Fatalf("disabled apply: %v", err)
	}
	stored, _ = m.ListState(ctx, chatID)
	scene = ""
	for _, entry := range stored {
		if entry.Name == "Scene" {
			scene = entry.Text
		}
	}
	if scene != "Rain." {
		t.Fatalf("write applied while disabled: %+v", stored)
	}
}

// TestExtractReplyBlocks pins stripping + member gating: state writes
// happen only for main replies.
func TestExtractReplyBlocks(t *testing.T) {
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
	m := New(store, nil, nil, nil)
	if err := store.ReplaceChatState(ctx, chatID, chatsettings.ToRecords(
		[]chatsettings.StateEntry{{Name: "Scene", Text: "Old.", Writable: true}})); err != nil {
		t.Fatalf("seed state: %v", err)
	}

	final := "The gate opens.\n<db>/lastreply field=summary text=gate</db>\n<state>\n## Scene\nGate open.\n</state>"
	result := m.extractReplyBlocks(ctx, chatID, final, true, action.ReplyContext{})
	if result.Visible != "The gate opens." {
		t.Fatalf("stripped=%q", result.Visible)
	}
	if len(result.Blocks[chatsettings.DBActionTag]) != 1 {
		t.Fatalf("db block = %#v", result.Blocks)
	}
	if got := stateScene(t, m, ctx, chatID); got != "Gate open." {
		t.Fatalf("main reply did not write state: %q", got)
	}

	// Party/member variants strip the block but never write.
	result = m.extractReplyBlocks(ctx, chatID,
		"Party line.\n<state>\n## Scene\nParty overwrite.\n</state>", false, action.ReplyContext{})
	if result.Visible != "Party line." {
		t.Fatalf("party stripped = %q", result.Visible)
	}
	if scene := stateScene(t, m, ctx, chatID); scene != "Gate open." {
		t.Fatalf("party reply wrote state: %q", scene)
	}
}

// stateScene returns the Scene note text ("" when absent).
func stateScene(t *testing.T, m *Manager, ctx context.Context, chatID int64) string {
	t.Helper()
	entries, err := m.ListState(ctx, chatID)
	if err != nil {
		t.Fatalf("ListState: %v", err)
	}
	for _, entry := range entries {
		if entry.Name == "Scene" {
			return entry.Text
		}
	}
	return ""
}
