package api_test

import (
	"context"
	"errors"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/notify"
)

func floatPtr(v float64) *float64 { return &v }

// TestConnectionScrollValidation pins the write-time guard for the
// connection-owned budget/cache block.
func TestConnectionScrollValidation(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	account := newTestAPI(t, m)

	cases := []struct {
		name string
		cfg  *defaults.ConnectionScroll
	}{
		{"mode", &defaults.ConnectionScroll{Budget: defaults.ConnectionBudget{Mode: "weird"}}},
		{"preset", &defaults.ConnectionScroll{Budget: defaults.ConnectionBudget{Preset: "weird"}}},
		{"rebuild", &defaults.ConnectionScroll{Budget: defaults.ConnectionBudget{RebuildTurns: 257}}},
		{"recent", &defaults.ConnectionScroll{Budget: defaults.ConnectionBudget{RecentRounds: -1}}},
		{"ramp", &defaults.ConnectionScroll{Budget: defaults.ConnectionBudget{RampMin: 9000, RampMax: 8000}}},
		{"share", &defaults.ConnectionScroll{Budget: defaults.ConnectionBudget{
			Shares: defaults.BudgetShares{Verbatim: floatPtr(1.5)},
		}}},
		{"advanced missing", &defaults.ConnectionScroll{Budget: defaults.ConnectionBudget{
			Mode: "advanced",
			Shares: defaults.BudgetShares{Verbatim: floatPtr(0.5)},
		}}},
		{"advanced over", &defaults.ConnectionScroll{Budget: defaults.ConnectionBudget{
			Mode: "advanced",
			Shares: defaults.BudgetShares{
				Reserved: floatPtr(0.5), Verbatim: floatPtr(0.4), Compression: floatPtr(0.2),
			},
		}}},
		{"ttl", &defaults.ConnectionScroll{Cache: defaults.ScrollCache{TTLSecs: -1}}},
		{"cache mode", &defaults.ConnectionScroll{Cache: defaults.ScrollCache{PromptCacheKey: "sometimes"}}},
	}
	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			if _, err := m.CreateConnection(ctx, api.Connection{
				Type: "chat", Name: tc.name, APIID: account.ID,
				Config: &api.ConnectionConfig{Model: "m", Scroll: tc.cfg},
			}); !errors.Is(err, apperr.ErrValidation) {
				t.Fatalf("err = %v, want ErrValidation", err)
			}
		})
	}
}

// TestResolveConnectionCopiesScroll pins the resolver copy: the engine reads
// rc.Scroll, not the raw connection record.
func TestResolveConnectionCopiesScroll(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	account := newTestAPI(t, m)
	block := &defaults.ConnectionScroll{
		Budget: defaults.ConnectionBudget{
			Mode: "advanced", Preset: "traditional", RebuildTurns: 6,
			CurrentTurnPercent: 5, RecentRounds: 3, RampMin: 1000, RampMax: 2000,
			Shares: defaults.BudgetShares{
				Reserved: floatPtr(0.2), Verbatim: floatPtr(0.8), Compression: floatPtr(0),
			},
		},
		Cache: defaults.ScrollCache{TTLSecs: 60, DeathSecs: 120, PromptCacheKey: "off"},
	}
	conn, err := m.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "scroll", APIID: account.ID,
		Config: &api.ConnectionConfig{Model: "m", Scroll: block},
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	rc, err := m.ResolveConnection(ctx, conn.ID)
	if err != nil {
		t.Fatalf("ResolveConnection: %v", err)
	}
	if rc.Scroll == nil || rc.Scroll.Budget.Mode != "advanced" ||
		rc.Scroll.Cache.PromptCacheKey != "off" {
		t.Fatalf("resolved scroll = %+v", rc.Scroll)
	}
}

// TestMaterializeScrollDefaults pins the one-time copy: chat-capable rows with
// no block receive the legacy budget/cache, existing blocks are untouched, and
// one KindConnections is published.
func TestMaterializeScrollDefaults(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	account := newTestAPI(t, m)
	plain, err := m.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "plain", APIID: account.ID,
		Config: &api.ConnectionConfig{Model: "m"},
	})
	if err != nil {
		t.Fatalf("CreateConnection plain: %v", err)
	}
	image, err := m.CreateConnection(ctx, api.Connection{
		Type: "image", Name: "image", APIID: account.ID,
		Config: &api.ConnectionConfig{Model: "img"},
	})
	if err != nil {
		t.Fatalf("CreateConnection image: %v", err)
	}
	ownBlock := &defaults.ConnectionScroll{Budget: defaults.ConnectionBudget{
		Mode: "advanced",
		Shares: defaults.BudgetShares{
			Reserved: floatPtr(0.2), Verbatim: floatPtr(0.6), Compression: floatPtr(0.2),
		},
	}}
	owned, err := m.CreateConnection(ctx, api.Connection{
		Type: "multimodal", Name: "owned", APIID: account.ID,
		Config: &api.ConnectionConfig{Model: "mm", Scroll: ownBlock},
	})
	if err != nil {
		t.Fatalf("CreateConnection owned: %v", err)
	}

	var events int
	m.SetNotifier(func(c notify.Change) {
		if c.Kind == notify.KindConnections {
			events++
		}
	})
	budget := defaults.ConnectionBudget{
		Mode: "advanced", Preset: "traditional", RecentRounds: 6,
		Shares: defaults.BudgetShares{
			Reserved: floatPtr(0.2), Verbatim: floatPtr(0.8), Compression: floatPtr(0),
		},
	}
	cache := defaults.ScrollCache{TTLSecs: 30, DeathSecs: 60}
	changed, err := m.MaterializeScrollDefaults(ctx, budget, cache)
	if err != nil {
		t.Fatalf("MaterializeScrollDefaults: %v", err)
	}
	if changed != 1 || events != 1 {
		t.Fatalf("changed = %d events = %d, want 1/1", changed, events)
	}

	got, err := m.GetConnection(ctx, plain.ID)
	if err != nil {
		t.Fatalf("GetConnection plain: %v", err)
	}
	if got.Config == nil || got.Config.Scroll == nil ||
		got.Config.Scroll.Budget.Mode != "advanced" ||
		got.Config.Scroll.Cache.TTLSecs != 30 {
		t.Fatalf("plain connection not materialized: %+v", got.Config)
	}
	img, err := m.GetConnection(ctx, image.ID)
	if err != nil {
		t.Fatalf("GetConnection image: %v", err)
	}
	if img.Config != nil && img.Config.Scroll != nil {
		t.Fatalf("image connection received scroll: %+v", img.Config.Scroll)
	}
	kept, err := m.GetConnection(ctx, owned.ID)
	if err != nil {
		t.Fatalf("GetConnection owned: %v", err)
	}
	if kept.Config == nil || kept.Config.Scroll == nil ||
		kept.Config.Scroll.Budget.Mode != "advanced" ||
		kept.Config.Scroll.Budget.RecentRounds != 0 {
		t.Fatalf("existing connection block was overwritten: %+v", kept.Config.Scroll)
	}
}
