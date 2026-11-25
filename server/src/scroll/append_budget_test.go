package scroll_test

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/user"
)

// TestAppendCapFiniteWithUncappedLore pins that the append budget always
// exists: with the lore ceiling explicitly uncapped (0/0), the append
// percentage applies to MCW instead of leaving appends unbounded.
func TestAppendCapFiniteWithUncappedLore(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()

	profile := user.New(store)
	name := "User"
	if _, err := profile.Patch(ctx, user.ProfilePatch{Name: &name, Config: map[string]any{
		"scroll": map[string]any{"budget": map[string]any{
			"mode": "advanced", "lore_tokens": 0, "lore_percent": 0,
		}},
	}}); err != nil {
		t.Fatalf("uncapped lore patch: %v", err)
	}
	addTurns(t, store, chatID, 2)
	mustContext(t, m, chatID)

	addLore(t, store, chatID, "Huge", lorebooks.Spec{
		Description: strings.Repeat("lore ", 10000),
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"gate"}}},
	})
	member := int64(0)
	if _, err := store.AppendChatTurn(ctx, chatID, "user", &member, "the gate opens", ""); err != nil {
		t.Fatalf("append: %v", err)
	}
	payload := mustContext(t, m, chatID)
	if appends := blocksBySource(payload, scroll.SourceLorebookAppend); len(appends) != 0 {
		t.Fatalf("uncapped lore left the append budget unbounded: %+v", appends)
	}
	deferred := false
	for _, warning := range payload.Warnings {
		if strings.Contains(warning, "append budget deferred") {
			deferred = true
		}
	}
	if !deferred {
		t.Fatalf("missing deferral warning: %v", payload.Warnings)
	}
}

// TestAppendOrderIgnoreFirstThenPriority pins the fill order: ignore-budget
// references are inserted first (they may exceed the budget), then the rest
// fill it in priority order.
func TestAppendOrderIgnoreFirstThenPriority(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()

	addTurns(t, store, chatID, 2)
	mustContext(t, m, chatID)
	addLore(t, store, chatID, "ignore", lorebooks.Spec{
		Description:  "IGNORE marker.",
		Match:        &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"gate"}}},
		IgnoreBudget: true,
		Priority:     intPtr(5000),
	})
	addLore(t, store, chatID, "high", lorebooks.Spec{
		Description: "HIGH marker.",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"gate"}}},
		Priority:    intPtr(10),
	})
	addLore(t, store, chatID, "low", lorebooks.Spec{
		Description: "LOW marker.",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"gate"}}},
		Priority:    intPtr(1000),
	})
	member := int64(0)
	if _, err := store.AppendChatTurn(ctx, chatID, "user", &member, "the gate opens", ""); err != nil {
		t.Fatalf("append: %v", err)
	}
	payload := mustContext(t, m, chatID)
	var order []string
	for _, block := range blocksBySource(payload, scroll.SourceLorebookAppend) {
		switch {
		case strings.Contains(block.Text, "IGNORE"):
			order = append(order, "ignore")
		case strings.Contains(block.Text, "HIGH"):
			order = append(order, "high")
		case strings.Contains(block.Text, "LOW"):
			order = append(order, "low")
		}
	}
	want := "ignore,high,low"
	if got := strings.Join(order, ","); got != want {
		t.Fatalf("append order = %q, want %q", got, want)
	}
}
