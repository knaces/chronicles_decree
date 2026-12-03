package scroll_test

import (
	"context"
	"strconv"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/notify"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/user"
)

// connectWithScroll attaches a chat connection carrying an explicit Scroll
// block.
func connectWithScroll(t *testing.T, store *storage.Manager, chatID int64, contextSize int, blockscroll *defaults.ConnectionScroll) api.Connection {
	t.Helper()
	ctx := context.Background()
	apis := api.New(store)
	apiRow, err := apis.CreateAPI(ctx, api.API{
		Connection: "http://127.0.0.1:9", Protocol: "openai",
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	conn, err := apis.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "scroll", APIID: apiRow.ID,
		Config: &api.ConnectionConfig{
			Model: "test",
			Params: map[string]any{api.SectionChat: map[string]any{
				"context_size": contextSize,
			}},
			Scroll: blockscroll,
		},
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	if err := store.SetUniverseSetting(ctx, chatID, "connection.chat", strconv.FormatInt(conn.ID, 10)); err != nil {
		t.Fatalf("set connection: %v", err)
	}
	return conn
}

// TestConnectionBudgetOverridesShipped pins the connection-owned budget: the
// stored block wins over the shipped connection.scroll block.
func TestConnectionBudgetOverridesShipped(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()
	connectWithScroll(t, store, chatID, 48000, &defaults.ConnectionScroll{
		Budget: defaults.ConnectionBudget{
			Mode: "advanced", Preset: "traditional",
			RebuildTurns: 9, RecentRounds: 2, RampMin: 1000, RampMax: 2000,
			Shares: defaults.BudgetShares{
				Reserved: f64(0.2), Verbatim: f64(0.6), Compression: f64(0.2),
			},
		},
	})

	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	if payload.Budget == nil || payload.Budget.Mode != "advanced" ||
		payload.Budget.Preset != "traditional" || payload.RebuildTurns != 9 {
		t.Fatalf("connection budget not used: %+v rb=%d", payload.Budget, payload.RebuildTurns)
	}
}

// TestNilConnectionScrollUsesShippedDefaults pins the nil fallback: a
// connection with no config.scroll uses SetConnectionDefaults, never a profile
// budget.
func TestNilConnectionScrollUsesShippedDefaults(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	m.SetConnectionDefaults(defaults.ConnectionScroll{
		Budget: defaults.ConnectionBudget{
			Mode: "advanced", Preset: "traditional", RecentRounds: 7,
			CurrentTurnPercent: 5, RampMin: 8192, RampMax: 65536,
			Shares: defaults.BudgetShares{
				Reserved: f64(0.2), Verbatim: f64(0.8), Compression: f64(0),
			},
		},
	})
	ctx := context.Background()
	connectWithScroll(t, store, chatID, 48000, nil)

	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	if payload.Budget == nil || payload.Budget.Mode != "advanced" ||
		payload.Budget.Preset != "traditional" {
		t.Fatalf("shipped connection defaults not used: %+v", payload.Budget)
	}
}

// TestProfileLoreSurvivesConnectionBudget pins the split: lore stays
// profile-wide while the budget is connection-owned.
func TestProfileLoreSurvivesConnectionBudget(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()
	connectWithScroll(t, store, chatID, 48000, &defaults.ConnectionScroll{
		Budget: defaults.ConnectionBudget{
			Mode: "advanced", Preset: "balanced", RecentRounds: 4,
			CurrentTurnPercent: 5, RampMin: 8192, RampMax: 65536,
			Shares: defaults.BudgetShares{
				Reserved: f64(0.2), Verbatim: f64(0.6), Compression: f64(0.2),
			},
		},
	})
	profile := user.New(store)
	name := "User"
	if _, err := profile.Patch(ctx, user.ProfilePatch{Name: &name, Config: map[string]any{
		"scroll": map[string]any{"lore": map[string]any{"tokens": 0, "percent": 10}},
	}}); err != nil {
		t.Fatalf("lore patch: %v", err)
	}
	m.NotifyAll(scroll.Change{Kind: scroll.ChangeSettings})

	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	if payload.Budget == nil || payload.Budget.LoreBudget != 4800 {
		t.Fatalf("profile lore not used: %+v", payload.Budget)
	}
}

// TestConnectionWriteInvalidatesOpenEngine pins KindConnections: editing the
// connection budget rebuilds the already-open engine.
func TestConnectionWriteInvalidatesOpenEngine(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	bus := notify.New()
	m.Subscribe(bus)
	ctx := context.Background()
	apis := api.New(store)
	apis.SetNotifier(bus.Publish)
	apiRow, err := apis.CreateAPI(ctx, api.API{
		Connection: "http://127.0.0.1:9", Protocol: "openai",
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	conn, err := apis.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "scroll", APIID: apiRow.ID,
		Config: &api.ConnectionConfig{
			Model: "test",
			Params: map[string]any{api.SectionChat: map[string]any{
				"context_size": 48000,
			}},
		},
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	if err := store.SetUniverseSetting(ctx, chatID, "connection.chat", strconv.FormatInt(conn.ID, 10)); err != nil {
		t.Fatalf("set connection: %v", err)
	}

	first, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("first ContextWindow: %v", err)
	}
	if first.Budget == nil || first.Budget.Mode != "simple" {
		t.Fatalf("first budget = %+v", first.Budget)
	}

	cfg := conn.Config
	if cfg == nil {
		cfg = &api.ConnectionConfig{}
	}
	cfg.Scroll = &defaults.ConnectionScroll{Budget: defaults.ConnectionBudget{
		Mode: "advanced", Preset: "traditional", RecentRounds: 4,
		CurrentTurnPercent: 5, RampMin: 8192, RampMax: 65536,
		Shares: defaults.BudgetShares{
			Reserved: f64(0.2), Verbatim: f64(0.8), Compression: f64(0),
		},
	}}
	if _, err := apis.UpdateConnection(ctx, conn.ID, api.Connection{
		Type: conn.Type, Name: conn.Name, APIID: conn.APIID, Config: cfg,
	}); err != nil {
		t.Fatalf("UpdateConnection: %v", err)
	}

	second, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("second ContextWindow: %v", err)
	}
	if second.Budget == nil || second.Budget.Mode != "advanced" {
		t.Fatalf("connection edit did not rebuild the engine: %+v", second.Budget)
	}
}
