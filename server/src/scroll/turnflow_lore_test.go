package scroll_test

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/scroll"
)

// TestF18LoreNoRow pins the lore/instruction invariant (F18): an active
// lorebook entry and the card instruction render as profile blocks in the
// payload, while the chatlog row count (and the main slot) stay untouched.
// Lore is injected context, never written history; its counts are details.
func TestF18LoreNoRow(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()
	addTurns(t, store, chatID, 2)
	addLore(t, store, chatID, "Gate", lorebooks.Spec{
		Description: "The gate is sealed at dusk.",
		OnTurnCount: intPtr(1),
	})
	before, err := store.CountChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("CountChatTurns: %v", err)
	}

	payload := mustContext(t, m, chatID)

	baked := blocksBySource(payload, scroll.SourceLorebookBaked)
	if len(baked) != 1 {
		t.Fatalf("baked lore blocks = %d, want 1", len(baked))
	}
	if baked[0].Section != scroll.SectionStatic ||
		!strings.Contains(baked[0].Text, "The gate is sealed at dusk.") {
		t.Fatalf("baked lore block = %+v", baked[0])
	}
	if appends := blocksBySource(payload, scroll.SourceLorebookAppend); len(appends) != 0 {
		t.Fatalf("lore wrote an append block instead of the rebuild block: %+v", appends)
	}

	instructions := blocksBySource(payload, scroll.SourceCardInstruction)
	found := false
	for _, block := range instructions {
		if strings.Contains(block.Text, "Narrate vividly.") {
			found = true
		}
	}
	if !found {
		t.Fatalf("card instruction block missing: %+v", instructions)
	}

	after, err := store.CountChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("CountChatTurns after pull: %v", err)
	}
	if after != before {
		t.Fatalf("chatlog rows = %d, want %d (lore is not a row)", after, before)
	}
	if payload.LoreBakedTokens <= 0 {
		t.Fatalf("lore details count missing: %d", payload.LoreBakedTokens)
	}
	for _, block := range payload.Main {
		if strings.Contains(block.Text, "The gate is sealed at dusk.") {
			t.Fatalf("lore entered the main slot: %+v", block)
		}
	}
}
