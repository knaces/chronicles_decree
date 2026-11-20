package scroll_test

import (
	"context"
	"strconv"
	"strings"
	"testing"

	"chronicles-decree/server/src/api"
)

// TestBakedLoreBudgetDropsOversizedEntries pins the 25% MCW cap.
func TestBakedLoreBudgetDropsOversizedEntries(t *testing.T) {
	t.Parallel()
	card := `{"name":"CYOA","lorebook":{"Huge":{"description":"` +
		strings.Repeat("lore ", 3000) + `","on_turn_count":1}}}`
	m, store, chatID := newStackCard(t, card)
	ctx := context.Background()

	apis := api.New(store)
	apiRow, err := apis.CreateAPI(ctx, api.API{
		Connection: "http://127.0.0.1:9", Protocol: "openai",
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	conn, err := apis.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "small", APIID: apiRow.ID,
		Config: &api.ConnectionConfig{
			Model: "test",
			Params: map[string]any{api.SectionChat: map[string]any{
				"context_size": 4000,
			}},
		},
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	if err := store.SetUniverseSetting(ctx, chatID, "connection.chat", strconv.FormatInt(conn.ID, 10)); err != nil {
		t.Fatalf("set connection: %v", err)
	}

	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	if payload.LoreBudget != 1000 {
		t.Fatalf("lore budget = %d, want 1000", payload.LoreBudget)
	}
	if len(payload.LoreDropped) != 1 || payload.LoreDropped[0] != "Huge" {
		t.Fatalf("dropped = %v, want [Huge]", payload.LoreDropped)
	}
	if payload.LoreWarning == "" {
		t.Fatal("missing lore warning")
	}
	if payload.Budget == nil || payload.Budget.LoreBudget != 1000 {
		t.Fatalf("budget = %+v, want lore_budget 1000", payload.Budget)
	}
}

// TestLoreStarvesBeforeHistory pins the lowest-priority rule: when CT/MRT
// consume the room, the lore ceiling is re-trimmed instead of overflowing the
// window.
func TestLoreStarvesBeforeHistory(t *testing.T) {
	t.Parallel()
	card := `{"name":"CYOA","instructions":[{"name":"base","instructions":"` +
		strings.Repeat("word ", 200) + `","default_toggle":true}],` +
		`"lorebook":{` +
		`"A":{"description":"` + strings.Repeat("lore ", 300) + `","on_turn_count":1},` +
		`"B":{"description":"` + strings.Repeat("lore ", 300) + `","on_turn_count":1},` +
		`"C":{"description":"` + strings.Repeat("lore ", 300) + `","on_turn_count":1},` +
		`"D":{"description":"` + strings.Repeat("lore ", 300) + `","on_turn_count":1},` +
		`"E":{"description":"` + strings.Repeat("lore ", 300) + `","on_turn_count":1}}}`
	m, store, chatID := newStackCard(t, card)
	ctx := context.Background()

	apis := api.New(store)
	apiRow, err := apis.CreateAPI(ctx, api.API{
		Connection: "http://127.0.0.1:9", Protocol: "openai",
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	conn, err := apis.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "small", APIID: apiRow.ID,
		Config: &api.ConnectionConfig{
			Model: "test",
			Params: map[string]any{api.SectionChat: map[string]any{
				"context_size": 4000,
			}},
		},
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	if err := store.SetUniverseSetting(ctx, chatID, "connection.chat", strconv.FormatInt(conn.ID, 10)); err != nil {
		t.Fatalf("set connection: %v", err)
	}
	member := int64(0)
	text := strings.Repeat("word ", 1000)
	for i := 0; i < 6; i++ {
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
	if payload.LoreBakedTokens >= payload.LoreBudget {
		t.Fatalf("lore not starved: baked=%d ceiling=%d", payload.LoreBakedTokens, payload.LoreBudget)
	}
	found := false
	for _, warning := range payload.Warnings {
		if strings.Contains(warning, "lore trimmed to fit") {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("missing lore starvation warning: %v", payload.Warnings)
	}
}

// TestTotalLoreCapIncludesTransient pins the combined LORE_BUDGET ceiling:
// baked + transient usage must stay within the total, not just their separate
// sub-caps.
func TestTotalLoreCapIncludesTransient(t *testing.T) {
	t.Parallel()
	entry := func() string { return `"description":"` + strings.Repeat("lore ", 300) + `"` }
	card := `{"name":"CYOA","lorebook":{` +
		`"A":{` + entry() + `},"B":{` + entry() + `},` +
		`"C":{` + entry() + `,"transient":true},"D":{` + entry() + `,"transient":true},` +
		`"E":{` + entry() + `,"transient":true},"F":{` + entry() + `,"transient":true}}}`
	m, store, chatID := newStackCard(t, card)
	ctx := context.Background()

	apis := api.New(store)
	apiRow, err := apis.CreateAPI(ctx, api.API{
		Connection: "http://127.0.0.1:9", Protocol: "openai",
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	conn, err := apis.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "small", APIID: apiRow.ID,
		Config: &api.ConnectionConfig{
			Model: "test",
			Params: map[string]any{api.SectionChat: map[string]any{
				"context_size": 4000,
			}},
		},
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	if err := store.SetUniverseSetting(ctx, chatID, "connection.chat", strconv.FormatInt(conn.ID, 10)); err != nil {
		t.Fatalf("set connection: %v", err)
	}

	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	if payload.Budget == nil || payload.LoreBudget <= 0 {
		t.Fatalf("missing lore budget: %+v", payload)
	}
	if payload.Budget.Hard.Lore > payload.LoreBudget {
		t.Fatalf("LB = %d exceeds total ceiling %d", payload.Budget.Hard.Lore, payload.LoreBudget)
	}
	if payload.Budget.Hard.LoreBaked == 0 || payload.Budget.Hard.LoreTransient == 0 {
		t.Fatalf("expected baked and transient usage: %+v", payload.Budget.Hard)
	}
}

// TestHardErrorWhenInstructionsConsumeWindow pins the protected minimum:
// when INSTRUCT + CT cannot fit, the pull fails instead of returning a
// warning-only payload.
func TestHardErrorWhenInstructionsConsumeWindow(t *testing.T) {
	t.Parallel()
	card := `{"name":"CYOA","instructions":[{"name":"huge","instructions":"` +
		strings.Repeat("word ", 3000) + `","default_toggle":true}]}`
	m, store, chatID := newStackCard(t, card)
	ctx := context.Background()

	apis := api.New(store)
	apiRow, err := apis.CreateAPI(ctx, api.API{
		Connection: "http://127.0.0.1:9", Protocol: "openai",
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	conn, err := apis.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "small", APIID: apiRow.ID,
		Config: &api.ConnectionConfig{
			Model: "test",
			Params: map[string]any{api.SectionChat: map[string]any{
				"context_size": 2000,
			}},
		},
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	if err := store.SetUniverseSetting(ctx, chatID, "connection.chat", strconv.FormatInt(conn.ID, 10)); err != nil {
		t.Fatalf("set connection: %v", err)
	}

	if _, err := m.ContextWindow(ctx, chatID); err == nil {
		t.Fatal("ContextWindow succeeded; want a hard budget error")
	}
}
