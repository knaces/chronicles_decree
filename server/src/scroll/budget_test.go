package scroll_test

import (
	"context"
	"strconv"
	"strings"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/user"
)

// TestLoreBudgetForClampsAndRounds pins the one lore-ceiling formula shared by
// the engine and the preview: nearest-token rounding, the settings clamps, and
// the default window when MCW is unknown.
func TestLoreBudgetForClampsAndRounds(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name string
		mcw  int
		cfg  defaults.Budget
		want int
	}{
		{"percent rounds down", 48001, defaults.Budget{LorePercent: 10}, 4800},
		{"percent rounds up", 48005, defaults.Budget{LorePercent: 10}, 4801},
		{"token side wins when smaller", 48000, defaults.Budget{LoreTokens: 2048, LorePercent: 10}, 2048},
		{"percent side wins when smaller", 16000, defaults.Budget{LoreTokens: 4000, LorePercent: 10}, 1600},
		{"tokens are clamped", 48000, defaults.Budget{LoreTokens: 999999}, 64000},
		{"percent is clamped", 48000, defaults.Budget{LorePercent: 200}, 38400},
		{"both zero is uncapped", 48000, defaults.Budget{}, 0},
		{"unknown mcw uses the default window", 0, defaults.Budget{LorePercent: 10}, 4800},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := scroll.LoreBudgetFor(tc.mcw, tc.cfg); got != tc.want {
				t.Fatalf("LoreBudgetFor(%d, %+v) = %d, want %d", tc.mcw, tc.cfg, got, tc.want)
			}
		})
	}
}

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
	text := strings.Repeat("word ", 700)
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

// TestIgnoreBudgetLoreIsAlwaysKept pins the hard-insert rule: an
// ignore_budget entry is kept even when it alone exceeds the lore ceiling.
func TestIgnoreBudgetLoreIsAlwaysKept(t *testing.T) {
	t.Parallel()
	card := `{"name":"CYOA","lorebook":{"Pinned":{"description":"` +
		strings.Repeat("lore ", 2000) + `","on_turn_count":1,"ignore_budget":true}}}`
	m, store, chatID := newStackCard(t, card)
	ctx := context.Background()
	connectSmall(t, store, chatID, 4000)

	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	if payload.LoreBakedTokens <= payload.LoreBudget {
		t.Fatalf("ignore_budget lore was trimmed: baked=%d ceiling=%d",
			payload.LoreBakedTokens, payload.LoreBudget)
	}
	if len(payload.LoreDropped) != 0 {
		t.Fatalf("ignore_budget entry dropped: %v", payload.LoreDropped)
	}
	if payload.Budget == nil || payload.Budget.LoreLive <= payload.LoreBudget {
		t.Fatalf("live lore not reported over the ceiling: %+v", payload.Budget)
	}
}

// TestTransientStealsUnusedStaticShare pins the soft split: regular transient
// entries may exceed their sub-cap when static uses less than its share.
func TestTransientStealsUnusedStaticShare(t *testing.T) {
	t.Parallel()
	entry := func(transient bool) string {
		flag := ""
		if transient {
			flag = `,"transient":true`
		}
		return `"description":"` + strings.Repeat("lore ", 250) + `"` + flag
	}
	card := `{"name":"CYOA","lorebook":{` +
		`"Baked":{"description":"` + strings.Repeat("lore ", 200) + `","on_turn_count":1},` +
		`"T1":{` + entry(true) + `},"T2":{` + entry(true) + `},"T3":{` + entry(true) + `}}}`
	m, store, chatID := newStackCard(t, card)
	ctx := context.Background()
	connectSmall(t, store, chatID, 4000)

	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	if payload.Budget == nil {
		t.Fatal("missing budget report")
	}
	// 25% of 4000 = 1000 ceiling, 40% sub-cap = 400. Baked is under its
	// share, so transient should use more than 400 but stay under 1000 total.
	if payload.Budget.Hard.LoreTransient <= 400 {
		t.Fatalf("transient did not steal unused static share: %+v", payload.Budget.Hard)
	}
	if payload.Budget.Hard.Lore > payload.LoreBudget {
		t.Fatalf("lore %d exceeds ceiling %d", payload.Budget.Hard.Lore, payload.LoreBudget)
	}
}

// TestHardErrorWhenIgnoreBudgetLoreExceedsWindow pins the loud failure when
// forced lore plus the protected minimum cannot fit MCW.
func TestHardErrorWhenIgnoreBudgetLoreExceedsWindow(t *testing.T) {
	t.Parallel()
	card := `{"name":"CYOA","lorebook":{"Pinned":{"description":"` +
		strings.Repeat("lore ", 2000) + `","on_turn_count":1,"ignore_budget":true}}}`
	m, store, chatID := newStackCard(t, card)
	ctx := context.Background()
	connectSmall(t, store, chatID, 1000)

	if _, err := m.ContextWindow(ctx, chatID); err == nil {
		t.Fatal("ContextWindow succeeded; want a hard budget error")
	}
}

// TestOverageAppendIgnoresGlobalRoom pins that allowed overage only applies
// the configured append cap, not the already-full global lore room.
func TestOverageAppendIgnoresGlobalRoom(t *testing.T) {
	t.Parallel()
	card := `{"name":"CYOA","lorebook":{"Pinned":{"description":"` +
		strings.Repeat("lore ", 12000) + `","on_turn_count":1,"ignore_budget":true}}}`
	m, store, chatID := newStackCard(t, card)
	ctx := context.Background()
	connectSmall(t, store, chatID, 48000)
	profile := user.New(store)
	name := "User"
	if _, err := profile.Patch(ctx, user.ProfilePatch{Name: &name, Config: map[string]any{
		"scroll": map[string]any{"lore": map[string]any{"allow_overage": true}},
	}}); err != nil {
		t.Fatalf("enable overage: %v", err)
	}
	if _, err := m.ContextWindow(ctx, chatID); err != nil {
		t.Fatalf("first ContextWindow: %v", err)
	}
	addLore(t, store, chatID, "Gate", lorebooks.Spec{
		Description: strings.Repeat("gate ", 1000),
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"gate"}}},
	})
	member := int64(0)
	if _, err := store.AppendChatTurn(ctx, chatID, "user", &member, "the gate opens", ""); err != nil {
		t.Fatalf("append: %v", err)
	}
	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	appends := blocksBySource(payload, scroll.SourceLorebookAppend)
	if len(appends) == 0 {
		t.Fatalf("overage append was blocked by the full global room: %+v", payload.Warnings)
	}
}

// connectSmall attaches a chat connection with the given context window.
func connectSmall(t *testing.T, store *storage.Manager, chatID int64, contextSize int) api.Connection {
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
		Type: "chat", Name: "small", APIID: apiRow.ID,
		Config: &api.ConnectionConfig{
			Model: "test",
			Params: map[string]any{api.SectionChat: map[string]any{
				"context_size": contextSize,
			}},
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
