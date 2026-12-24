package space_test

import (
	"context"
	"testing"
	"time"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/space"
	"chronicles-decree/server/internal/universe"
)

func TestSpaceChatManagerWiringAndCloseFlushOrdering(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	clk := newTestClock()
	m := space.NewManager(dataDir, loadShippedDefaults(t), clk.Now, space.Options{IdleTTL: time.Hour})
	t.Cleanup(func() { _ = m.Close(ctx) })

	sp, release, err := m.BeginUse(ctx, "acct-chat")
	if err != nil {
		t.Fatalf("BeginUse: %v", err)
	}
	if sp.Chat == nil || sp.Chats == nil {
		t.Fatal("space did not expose Chat manager and Chats store")
	}
	card, err := sp.Universes.Create(ctx, universe.CardInput{
		Name: "Chat World",
		Data: universe.CardData{Scenarios: []universe.Scenario{{Name: "night", Greetings: []string{"Hello space"}}}},
	})
	if err != nil {
		t.Fatalf("Universes.Create: %v", err)
	}
	created, err := sp.Chat.Create(ctx, chat.CreateInput{
		Name: "Space Chat", UniverseID: card.ID, Scenario: "night",
	})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	st, err := sp.Chat.State(ctx, created.ID, 0)
	if err != nil {
		t.Fatalf("Chat.State: %v", err)
	}
	if len(st.Rows) != 1 || st.Rows[0].Origin != "greeting" || st.Rows[0].Text != "Hello space" ||
		st.Rows[0].Author != card.DisplayName {
		t.Fatalf("space chat greeting row = %+v (card display %q)", st.Rows, card.DisplayName)
	}
	if st.Settings.Values["universe_id"] != card.ID || st.Settings.Values["scenario"] != "night" {
		t.Fatalf("space chat settings = %+v", st.Settings.Values)
	}
	hits, err := sp.Chat.SearchChat(ctx, created.ID, "Hello", 0)
	if err != nil || len(hits) != 1 || hits[0].Row.Text != "Hello space" {
		t.Fatalf("space chat search = %+v, %v", hits, err)
	}

	if err := sp.Close(); err != nil {
		t.Fatalf("Space.Close: %v", err)
	}
	release()
}
