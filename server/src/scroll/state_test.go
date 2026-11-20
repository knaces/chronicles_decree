package scroll_test

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/user"
)

// setState stores chat state notes and the chat-level toggle.
func setState(t *testing.T, store *storage.Manager, chatID int64, entries []chatsettings.StateEntry) {
	t.Helper()
	if err := store.ReplaceChatState(context.Background(), chatID, chatsettings.ToRecords(entries)); err != nil {
		t.Fatalf("store state: %v", err)
	}
}

// sourcesOf flattens block provenance for order assertions.
func sourcesOf(payload scroll.Payload) []string {
	out := make([]string, 0, len(payload.Blocks))
	for _, b := range payload.Blocks {
		out = append(out, string(b.Source))
	}
	return out
}

// TestContributorOrderPinned guards the KV-cache-critical block order.
// Every contributor must keep its slot; state notes join their section
// without moving anything else.
func TestContributorOrderPinned(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()
	if _, err := user.New(store).Update(ctx, user.Profile{Name: "Knace"}); err != nil {
		t.Fatalf("set profile name: %v", err)
	}
	setState(t, store, chatID, []chatsettings.StateEntry{
		{Name: "inventory", Text: "Torch, rope.", Section: chatsettings.StateSectionStatic},
		{Name: "scene", Text: "Rain over the harbor."},
		{Name: "omen", Text: "A bell rings once.", Section: chatsettings.StateSectionTransient},
	})
	addTurns(t, store, chatID, 6)

	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	want := []string{
		"card-instruction",
		"scenario-instruction",
		"chat-define",
		"state", // static placement closes the cached prefix
		"chat-turn",
		"state", // transient placement
		"state", // volatile placement
		"chat-turn", "chat-turn", "chat-turn", "chat-turn", "chat-turn",
		"scenario-post-instruction",
		"card-post-instruction",
	}
	got := sourcesOf(payload)
	if len(got) != len(want) {
		t.Fatalf("block order changed:\n got %v\nwant %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("block %d = %q, want %q\ngot %v", i, got[i], want[i], got)
		}
	}

	// Sections still arrive in prompt order.
	rank := map[scroll.Section]int{
		scroll.SectionStatic: 0, scroll.SectionScroll: 1,
		scroll.SectionTransient: 2, scroll.SectionVolatile: 3,
	}
	last := -1
	for _, b := range payload.Blocks {
		if rank[b.Section] < last {
			t.Fatalf("section order broken at %s", b.Source)
		}
		last = rank[b.Section]
	}
	if !strings.Contains(payload.Flatten(), "Torch, rope.") {
		t.Fatalf("static state missing from payload")
	}
}

// TestStateWriterBlock pins the model-writer instruction: it appears only
// when a note is writable and sits before the volatile notes.
func TestStateWriterBlock(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()
	setState(t, store, chatID, []chatsettings.StateEntry{
		{Name: "scene", Text: "Rain over the harbor.", Writable: true},
	})
	addTurns(t, store, chatID, 2)
	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	writer, state := -1, -1
	for i, b := range payload.Blocks {
		if b.Source == scroll.SourceStateWriter {
			writer = i
		}
		if b.Source == scroll.SourceState && b.Section == scroll.SectionVolatile {
			state = i
		}
	}
	if writer < 0 {
		t.Fatalf("writer block missing: %v", sourcesOf(payload))
	}
	if state < 0 || writer > state {
		t.Fatalf("writer should precede volatile notes (writer=%d state=%d)", writer, state)
	}
	flat := payload.Flatten()
	if !strings.Contains(flat, "<state>") || !strings.Contains(flat, "Only these notes may be updated: scene") {
		t.Fatalf("writer instruction missing:\n%s", flat)
	}

	// A non-writable note must not produce the instruction.
	setState(t, store, chatID, []chatsettings.StateEntry{
		{Name: "scene", Text: "Rain over the harbor."},
	})
	m.Notify(chatID, scroll.Change{Kind: scroll.ChangeState})
	payload, err = m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow 2: %v", err)
	}
	for _, b := range payload.Blocks {
		if b.Source == scroll.SourceStateWriter {
			t.Fatalf("writer block rendered without writable notes: %v", sourcesOf(payload))
		}
	}
}

// TestStateVolatileEditDoesNotRebuild pins the cheap path: editing a
// volatile note re-renders without touching the cached static prefix.
func TestStateVolatileEditDoesNotRebuild(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()
	setState(t, store, chatID, []chatsettings.StateEntry{
		{Name: "scene", Text: "Rain over the harbor."},
	})
	addTurns(t, store, chatID, 6)

	first, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	firstStatic := countSection(first, scroll.SectionStatic)

	setState(t, store, chatID, []chatsettings.StateEntry{
		{Name: "scene", Text: "Sun breaks over the harbor."},
	})
	m.Notify(chatID, scroll.Change{Kind: scroll.ChangeState})

	second, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow 2: %v", err)
	}
	if countSection(second, scroll.SectionStatic) != firstStatic {
		t.Fatal("volatile note edit rebuilt the static prefix")
	}
	flat := second.Flatten()
	if !strings.Contains(flat, "Sun breaks over the harbor.") {
		t.Fatalf("updated note missing:\n%s", flat)
	}
	if strings.Contains(flat, "Rain over the harbor.") {
		t.Fatalf("stale note still present:\n%s", flat)
	}
}

// TestStateStaticEditRebuilds pins the other half: a static-placement
// edit changes the cached prefix and rebuilds.
func TestStateStaticEditRebuilds(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()
	setState(t, store, chatID, []chatsettings.StateEntry{
		{Name: "inventory", Text: "Torch, rope.", Section: chatsettings.StateSectionStatic},
	})
	addTurns(t, store, chatID, 6)
	first, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	if !strings.Contains(first.Flatten(), "Torch, rope.") {
		t.Fatal("static note missing from first payload")
	}

	setState(t, store, chatID, []chatsettings.StateEntry{
		{Name: "inventory", Text: "Torch, rope, lantern.", Section: chatsettings.StateSectionStatic},
	})
	m.Notify(chatID, scroll.Change{Kind: scroll.ChangeState})
	second, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow 2: %v", err)
	}
	flat := second.Flatten()
	if !strings.Contains(flat, "Torch, rope, lantern.") {
		t.Fatalf("static edit not applied:\n%s", flat)
	}
	if strings.Contains(flat, "Torch, rope.\n") {
		t.Fatalf("stale static note still present:\n%s", flat)
	}
}

// TestStateToggleDisablesAll pins the chat-level toggle.
func TestStateToggleDisablesAll(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()
	setState(t, store, chatID, []chatsettings.StateEntry{
		{Name: "scene", Text: "Rain over the harbor."},
	})
	if err := store.SetUniverseSetting(ctx, chatID, chatsettings.StateToggle, "false"); err != nil {
		t.Fatalf("toggle: %v", err)
	}
	addTurns(t, store, chatID, 2)
	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	if strings.Contains(payload.Flatten(), "Rain over the harbor.") {
		t.Fatal("disabled state should not render")
	}
}

// TestStateOrderStable pins the (order, name) render order and skips
// disabled entries.
func TestStateOrderStable(t *testing.T) {
	t.Parallel()
	off := false
	rendered := chatsettings.RenderState([]chatsettings.StateEntry{
		{Name: "zeta", Text: "z", Order: 2},
		{Name: "alpha", Text: "a", Order: 1},
		{Name: "hidden", Text: "h", Enabled: &off},
		{Name: "empty", Text: "   "},
	}, chatsettings.StateSectionVolatile)
	if strings.Index(rendered, "## alpha") > strings.Index(rendered, "## zeta") {
		t.Fatalf("order not respected:\n%s", rendered)
	}
	if strings.Contains(rendered, "hidden") || strings.Contains(rendered, "## empty") {
		t.Fatalf("disabled/empty entries rendered:\n%s", rendered)
	}
}
