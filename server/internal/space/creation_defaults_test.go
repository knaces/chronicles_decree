package space

import (
	"context"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/scroll"
)

func patchProfileInternal(t *testing.T, sp *Space, patch map[string]any) {
	t.Helper()
	snap, err := sp.Profile.Get(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := sp.Profile.Patch(context.Background(), snap.Revision, patch, nil); err != nil {
		t.Fatal(err)
	}
}

func TestChatHoldsTheDefaultsItWasMadeWith(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	apiID := seedProviderAPIInternal(t, sp)
	conn := createConnectionInternal(t, sp, apiID, "main", 8192)
	patchProfileInternal(t, sp, map[string]any{
		"image.width": 640, "speech.read": "dialogue", "speech.auto": true, "expressions.mode": "off",
		"chat.internet_pictures": "never",
		"scroll.lore.percent":    30, "scroll.lore.tokens": 900, "scroll.recall.max_tokens": 500,
		"scroll.examples.mode": "periodic", "scroll.examples.turns": 40,
	})
	made, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Made", ConnectionID: conn.ID})
	if err != nil {
		t.Fatal(err)
	}
	patchProfileInternal(t, sp, map[string]any{
		"image.width": 512, "speech.read": "all", "speech.auto": false, "expressions.mode": "model",
		"chat.internet_pictures": "always",
		"scroll.lore.percent":    0, "scroll.lore.tokens": 0, "scroll.recall.max_tokens": 0,
		"scroll.lore.append_percent": 3, "scroll.examples.mode": "always", "scroll.examples.turns": 0,
	})
	check := func(stage string, width, percent, tokens, recall int, examples scroll.ExampleSettings) {
		t.Helper()
		snap, err := sp.promptSource.Snapshot(ctx, made.ID)
		if err != nil {
			t.Fatal(err)
		}
		lore := snap.Scroll.Lore
		if lore.Percent != percent || lore.Tokens != tokens || snap.Scroll.RecallTokens != recall {
			t.Fatalf("%s: lore %d%%/%d, recall %d", stage, lore.Percent, lore.Tokens, snap.Scroll.RecallTokens)
		}
		if snap.Scroll.Examples != examples {
			t.Fatalf("%s: examples %+v", stage, snap.Scroll.Examples)
		}
		if lore.AppendPercent != 3 { // nobody tunes it per chat, so it stays with the profile
			t.Fatalf("%s: append percent %d", stage, lore.AppendPercent)
		}
		own, err := sp.Chat.GetSettings(ctx, made.ID)
		if err != nil {
			t.Fatal(err)
		}
		if got := own.Values["image.width"]; got != float64(width) {
			t.Fatalf("%s: width %v", stage, got)
		}
		if got := own.Values["speech.auto"]; got != true {
			t.Fatalf("%s: auto-read %v", stage, got)
		}
		if got := own.Values["chat.internet_pictures"]; got != "never" {
			t.Fatalf("%s: internet pictures %v", stage, got)
		}
	}
	check("after new defaults", 640, 30, 900, 500, scroll.ExampleSettings{Mode: scroll.ExamplePeriodic, Turns: 40})

	own, err := sp.Chat.GetSettings(ctx, made.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := sp.Chat.PatchSettings(ctx, made.ID, own.Revision, nil, []string{
		"image.width", "scroll.lore.percent", "scroll.lore.tokens", "scroll.recall.max_tokens",
		"scroll.examples.mode", "scroll.examples.turns",
	}); err != nil {
		t.Fatal(err)
	}
	check("after taking them over", 512, 0, 0, 0, scroll.ExampleSettings{Mode: scroll.ExampleAlways})
}

func TestConnectionHoldsThePromptBudgetItWasMadeWith(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	apiID := seedProviderAPIInternal(t, sp)
	rounds := func(id string) (string, string, int) {
		t.Helper()
		got, err := sp.ScrollConnection(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		n := -1
		if got.Scroll.Budget.RecentRounds != nil {
			n = *got.Scroll.Budget.RecentRounds
		}
		return got.Scroll.Budget.Mode, got.Scroll.Budget.Preset, n
	}
	simple := createConnectionInternal(t, sp, apiID, "simple", 8192)
	patchProfileInternal(t, sp, map[string]any{
		"scroll.connection.budget.mode": "advanced", "scroll.connection.budget.preset": "traditional",
		"scroll.connection.budget.recent_rounds": 9,
	})
	advanced := createConnectionInternal(t, sp, apiID, "advanced", 8192)
	patchProfileInternal(t, sp, map[string]any{"scroll.connection.budget.recent_rounds": 2})
	if mode, preset, _ := rounds(simple.ID); mode != "simple" || preset != "balanced" {
		t.Fatalf("Settings reached an existing connection: %s %s", mode, preset)
	}
	if mode, preset, n := rounds(advanced.ID); mode != "advanced" || preset != "traditional" || n != 9 {
		t.Fatalf("new connection = %s %s %d", mode, preset, n)
	}
}

func TestReplaceConnectionMovesDefaultsChatsAndMembers(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	apiID := seedProviderAPIInternal(t, sp)
	old := createConnectionInternal(t, sp, apiID, "old", 8192)
	next := createConnectionInternal(t, sp, apiID, "next", 8192)
	picture := createTypedConnectionInternal(t, sp, apiID, "picture", "image", 4096)
	patchProfileInternal(t, sp, map[string]any{"chat.connection_id": old.ID, "guided.connection_id": old.ID})
	uses := func(conn provider.Connection) (int, int) {
		t.Helper()
		got, err := sp.ConnectionUses(ctx, conn.ID)
		if err != nil {
			t.Fatal(err)
		}
		return len(got.Defaults), len(got.Chats)
	}

	main, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Main"})
	if err != nil {
		t.Fatal(err)
	}
	member, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Member", ConnectionID: next.ID})
	if err != nil {
		t.Fatal(err)
	}
	roster, err := sp.Party.Get(ctx, member.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := sp.Party.Put(ctx, member.ID, party.PutInput{
		ExpectedRevision: roster.Revision, Fallback: roster.Fallback, Order: roster.Order,
		ResponseMode: roster.ResponseMode, UniverseReaction: roster.UniverseReaction,
		Members: []party.MemberInput{{Name: "Ada", ConnectionID: old.ID,
			Overrides: map[string]any{"response_connection_id": old.ID}}},
	}); err != nil {
		t.Fatal(err)
	}
	if d, c := uses(old); d != 2 || c != 2 {
		t.Fatalf("uses = %d defaults, %d chats", d, c)
	}
	for _, with := range []string{old.ID, picture.ID, "missing", ""} {
		if _, err := sp.ReplaceConnection(ctx, old.ID, with); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("replace with %q err = %v, want validation", with, err)
		}
	}
	if _, err := sp.ReplaceConnection(ctx, old.ID, next.ID); err != nil {
		t.Fatal(err)
	}
	if d, c := uses(old); d != 0 || c != 0 {
		t.Fatalf("still used by %d defaults, %d chats", d, c)
	}
	own, err := sp.Chat.GetSettings(ctx, main.ID)
	if err != nil || own.Values["connection_id"] != next.ID {
		t.Fatalf("chat connection = %v, %v", own.Values["connection_id"], err)
	}
	roster, err = sp.Party.Get(ctx, member.ID)
	if err != nil || len(roster.Members) != 1 || roster.Members[0].ConnectionID != next.ID ||
		roster.Members[0].Overrides["response_connection_id"] != next.ID {
		t.Fatalf("member = %+v, %v", roster.Members, err)
	}
	if err := sp.Providers.DeleteConnectionWithRevision(ctx, old.ID, old.Revision); err != nil {
		t.Fatalf("delete after moving: %v", err)
	}
}
