package scroll_test

import (
	"context"
	"strconv"
	"strings"
	"testing"

	"chronicles-decree/server/src/api"
)

// TestBakedLoreBudgetDropsOversizedEntries pins the 25% target-window cap.
func TestBakedLoreBudgetDropsOversizedEntries(t *testing.T) {
	t.Parallel()
	card := `{"name":"CYOA","lorebook":{"Huge":{"description":"` +
		strings.Repeat("lore ", 3000) + `","on_turn_count":1}}}`
	m, store, chatID := newStackCard(t, card)
	ctx := context.Background()

	apis := api.New(store)
	apiRow, err := apis.CreateAPI(ctx, api.API{
		Type: "chat", Connection: "http://127.0.0.1:9", Protocol: "openai",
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
				"min_window":   4000,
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
}

// warning: a large static instruction block over the target window leaves no
// history room and must be reported.
// TestBudgetWarningWhenInstructionsConsumeTarget pins the working-budget
// warning: a large static instruction block over the target window leaves no
// history room and must be reported.
func TestBudgetWarningWhenInstructionsConsumeTarget(t *testing.T) {
	t.Parallel()
	card := `{"name":"CYOA","instructions":[{"name":"huge","instructions":"` +
		strings.Repeat("word ", 3000) + `","default_toggle":true}]}`
	m, store, chatID := newStackCard(t, card)
	ctx := context.Background()

	apis := api.New(store)
	apiRow, err := apis.CreateAPI(ctx, api.API{
		Type: "chat", Connection: "http://127.0.0.1:9", Protocol: "openai",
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
				"min_window":   2000,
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
	if payload.BudgetWarning == "" {
		t.Fatalf("missing budget warning: target=%d working=%d", payload.TargetWindow, payload.WorkingTokens)
	}
	if payload.WorkingTokens > 0 {
		t.Fatalf("working tokens = %d, want <= 0", payload.WorkingTokens)
	}
}
