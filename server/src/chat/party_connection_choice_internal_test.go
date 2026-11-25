package chat

import (
	"context"
	"strconv"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/storage"
)

// TestPartyConnectionChoice pins the one party precedence table: a member's
// own card wins, then the chat party-response override, then the chat
// connection; grouped reactions use the party connection only when the group
// connection is set to party.
func TestPartyConnectionChoice(t *testing.T) {
	t.Parallel()
	settings := PartySettings{
		PartyResponseConnectionID:   7,
		PartyGenerationConnectionID: 8,
		GroupConnection:             PartyConnParty,
	}
	member := func(connID int64) *partyMember {
		return &partyMember{Cfg: PartyConfig{ConnectionID: connID}}
	}
	tests := []struct {
		name string
		set  PartySettings
		pm   *partyMember
		want int64
	}{
		{name: "member card wins", set: settings, pm: member(9), want: 9},
		{name: "member inherits chat override", set: settings, pm: member(0), want: 7},
		{name: "member falls back to chat", set: PartySettings{}, pm: member(0), want: 0},
		{name: "grouped party connection", set: settings, pm: nil, want: 8},
		{name: "grouped chat connection", set: PartySettings{GroupConnection: PartyConnChat, PartyGenerationConnectionID: 8}, pm: nil, want: 0},
		{name: "grouped party without override", set: PartySettings{GroupConnection: PartyConnParty}, pm: nil, want: 0},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := partyConnectionChoice(tc.set, tc.pm); got != tc.want {
				t.Fatalf("partyConnectionChoice = %d, want %d", got, tc.want)
			}
		})
	}
}

// TestResolvePartyGenerationFallsBackToChat pins that a stale inherited party
// connection id (deleted connection) retargets the chat connection instead of
// failing the turn.
func TestResolvePartyGenerationFallsBackToChat(t *testing.T) {
	t.Parallel()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	apis := api.New(store)
	ctx := context.Background()

	created, err := apis.CreateAPI(ctx, api.API{
		Name: "test", Protocol: api.ProviderOpenAI, Connection: "https://chat.example/v1",
		Config: &api.APIConfig{AuthSchemeField: "none"},
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	conn, err := apis.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "chat", APIID: created.ID,
		Config: &api.ConnectionConfig{Model: "m"},
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	if err := store.SetUniverseSettings(ctx, chatID,
		map[string]string{SettingConnection: strconv.FormatInt(conn.ID, 10)}); err != nil {
		t.Fatalf("SetUniverseSettings: %v", err)
	}

	m := New(store, nil, apis, nil)
	t.Cleanup(func() { m.Close(ctx) })

	gen, err := m.resolvePartyGeneration(ctx, chatID, 9999)
	if err != nil {
		t.Fatalf("stale party connection should fall back to chat: %v", err)
	}
	if gen.rc.ID != conn.ID {
		t.Fatalf("fallback connection = %d, want chat %d", gen.rc.ID, conn.ID)
	}

	gen, err = m.resolvePartyGeneration(ctx, chatID, 0)
	if err != nil || gen.rc.ID != conn.ID {
		t.Fatalf("chat connection = (%v, %v), want %d", gen, err, conn.ID)
	}
}
