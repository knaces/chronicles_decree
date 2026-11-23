package scroll_test

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/user"
)

// payloadTokens sums the emitted block tokens: the fit policy must keep the
// whole payload inside MCW.
func payloadTokens(p scroll.Payload) int {
	total := 0
	for _, block := range p.Blocks {
		total += block.Tokens
	}
	return total
}

func warnContains(warnings []string, want string) bool {
	for _, warning := range warnings {
		if strings.Contains(warning, want) {
			return true
		}
	}
	return false
}

// TestWindowFitTrimsLoreBeforeRecentRounds pins the sacrifice order: when the
// hard blocks would exceed MCW, lore is trimmed first and the configured recent
// rounds are kept.
func TestWindowFitTrimsLoreBeforeRecentRounds(t *testing.T) {
	t.Parallel()
	card := `{"name":"CYOA","instructions":[{"name":"base","instructions":"` +
		strings.Repeat("word ", 100) + `","default_toggle":true}],` +
		`"lorebook":{"A":{"description":"` + strings.Repeat("lore ", 250) +
		`","on_turn_count":1}}}`
	m, store, chatID := newStackCard(t, card)
	ctx := context.Background()
	connectSmall(t, store, chatID, 1200)

	member := int64(0)
	text := strings.Repeat("word ", 190)
	for i := 0; i < 5; i++ {
		if _, err := store.AppendChatTurn(ctx, chatID, "user", &member, text, ""); err != nil {
			t.Fatalf("AppendChatTurn: %v", err)
		}
	}

	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	if got := payloadTokens(payload); got > payload.MaxWindow {
		t.Fatalf("payload = %d tokens, want <= %d", got, payload.MaxWindow)
	}
	if !warnContains(payload.Warnings, "lore trimmed to fit") {
		t.Fatalf("missing lore trim warning: %v", payload.Warnings)
	}
	if warnContains(payload.Warnings, "recent rounds trimmed") {
		t.Fatalf("recent rounds trimmed before lore: %v", payload.Warnings)
	}
}

// TestWindowFitDropsRecentRounds pins the concession: once all available lore
// is gone, the oldest recent rounds may be dropped (at most half) so the
// payload still fits MCW.
func TestWindowFitDropsRecentRounds(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStackCard(t, `{"name":"CYOA"}`)
	ctx := context.Background()
	connectSmall(t, store, chatID, 800)

	member := int64(0)
	text := strings.Repeat("word ", 190)
	for i := 0; i < 5; i++ {
		if _, err := store.AppendChatTurn(ctx, chatID, "user", &member, text, ""); err != nil {
			t.Fatalf("AppendChatTurn: %v", err)
		}
	}

	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	if got := payloadTokens(payload); got > payload.MaxWindow {
		t.Fatalf("payload = %d tokens, want <= %d", got, payload.MaxWindow)
	}
	if !warnContains(payload.Warnings, "recent rounds trimmed") {
		t.Fatalf("missing round trim warning: %v", payload.Warnings)
	}
}

// TestWindowFitFloorErrors pins the limit: dropping up to half the recent
// rounds is the concession; needing more is a hard error.
func TestWindowFitFloorErrors(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStackCard(t, `{"name":"CYOA"}`)
	ctx := context.Background()
	connectSmall(t, store, chatID, 400)

	member := int64(0)
	text := strings.Repeat("word ", 200)
	for i := 0; i < 5; i++ {
		if _, err := store.AppendChatTurn(ctx, chatID, "user", &member, text, ""); err != nil {
			t.Fatalf("AppendChatTurn: %v", err)
		}
	}

	_, err := m.ContextWindow(ctx, chatID)
	if err == nil {
		t.Fatal("ContextWindow succeeded; want a hard fit error")
	}
	if !strings.Contains(err.Error(), "prompt cannot fit") {
		t.Fatalf("err = %v, want the fit error", err)
	}
}

// TestStarvedWindowStillBuilds pins that AT starvation is a warning, not an
// error: the hard blocks fit, there is simply no room left for history or
// appends.
func TestStarvedWindowStillBuilds(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStackCard(t, `{"name":"CYOA"}`)
	ctx := context.Background()
	connectSmall(t, store, chatID, 600)

	member := int64(0)
	text := strings.Repeat("word ", 195)
	for i := 0; i < 3; i++ {
		if _, err := store.AppendChatTurn(ctx, chatID, "user", &member, text, ""); err != nil {
			t.Fatalf("AppendChatTurn: %v", err)
		}
	}

	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	if payload.Budget == nil {
		t.Fatal("missing budget report")
	}
	if payload.Budget.AT >= payload.MaxWindow/2 {
		t.Fatalf("AT = %d, want a starved window for this fixture", payload.Budget.AT)
	}
	if got := payloadTokens(payload); got > payload.MaxWindow {
		t.Fatalf("payload = %d tokens, want <= %d", got, payload.MaxWindow)
	}
}

// TestOverageModeStillRespectsWindow pins that allow_lore_overage relaxes the
// lore budget, never MCW.
func TestOverageModeStillRespectsWindow(t *testing.T) {
	t.Parallel()
	entry := `{"description":"` + strings.Repeat("lore ", 300) + `","on_turn_count":1}`
	card := `{"name":"CYOA","lorebook":{"A":` + entry + `,"B":` + entry +
		`,"C":` + entry + `,"D":` + entry + `,"E":` + entry + `}}`
	m, store, chatID := newStackCard(t, card)
	ctx := context.Background()
	connectSmall(t, store, chatID, 1000)

	profile := user.New(store)
	name := "User"
	if _, err := profile.Patch(ctx, user.ProfilePatch{Name: &name, Config: map[string]any{
		"scroll": map[string]any{"budget": map[string]any{"allow_lore_overage": true}},
	}}); err != nil {
		t.Fatalf("enable overage: %v", err)
	}
	member := int64(0)
	text := strings.Repeat("word ", 90)
	for i := 0; i < 3; i++ {
		if _, err := store.AppendChatTurn(ctx, chatID, "user", &member, text, ""); err != nil {
			t.Fatalf("AppendChatTurn: %v", err)
		}
	}

	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	if got := payloadTokens(payload); got > payload.MaxWindow {
		t.Fatalf("payload = %d tokens, want <= %d", got, payload.MaxWindow)
	}
	if !warnContains(payload.Warnings, "lore trimmed to fit") {
		t.Fatalf("missing lore trim warning: %v", payload.Warnings)
	}
}
