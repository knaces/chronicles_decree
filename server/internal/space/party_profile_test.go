package space_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/space"
	"chronicles-decree/server/internal/universe"
)

func TestSpacePartyProfilePersonaInitialization(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	clk := newTestClock()
	m := space.NewManager(dataDir, loadShippedDefaults(t), clk.Now, space.Options{IdleTTL: time.Hour})
	t.Cleanup(func() { _ = m.Close(ctx) })
	sp, release, err := m.BeginUse(ctx, "acct-persona")
	if err != nil {
		t.Fatalf("BeginUse: %v", err)
	}
	defer release()

	// Default empty profile persona yields an empty user row.
	defaultChat, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Default Persona"})
	if err != nil {
		t.Fatalf("Chat.Create default: %v", err)
	}
	defaultParty, err := sp.Party.Get(ctx, defaultChat.ID)
	if err != nil {
		t.Fatalf("Party.Get default: %v", err)
	}
	if defaultParty.User.Name != "" || defaultParty.User.CharacterID != "" {
		t.Fatalf("default party user = %+v, want empty", defaultParty.User)
	}

	sheet, err := sp.Characters.Create(ctx, character.SheetInput{
		Name:    "Profile Mim",
		Persona: true,
		Data: character.SheetData{
			Description: character.Entry{Spec: lore.Spec{Description: "The player persona."}},
		},
	})
	if err != nil {
		t.Fatalf("Characters.Create: %v", err)
	}
	profileSnap, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, profileSnap.Revision, map[string]any{
		"party.user_character_id": sheet.ID,
	}, nil); err != nil {
		t.Fatalf("Profile.Patch persona: %v", err)
	}
	personaChat, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Persona Chat"})
	if err != nil {
		t.Fatalf("Chat.Create persona: %v", err)
	}
	personaParty, err := sp.Party.Get(ctx, personaChat.ID)
	if err != nil {
		t.Fatalf("Party.Get persona: %v", err)
	}
	if personaParty.User.CharacterID != sheet.ID || personaParty.User.Name != sheet.DisplayName {
		t.Fatalf("party user = %+v, want id=%s name=%s", personaParty.User, sheet.ID, sheet.DisplayName)
	}

	// A persona picked for the chat wins over the profile, is in place before
	// the greeting is written, and may be none.
	card, err := sp.Universes.Create(ctx, universe.CardInput{Name: "Inn", Data: universe.CardData{
		Scenarios: []universe.Scenario{{Name: "door", Greetings: []string{"Welcome, {{user}}."}}},
	}})
	if err != nil {
		t.Fatalf("Universes.Create: %v", err)
	}
	other, err := sp.Characters.Create(ctx, character.SheetInput{Name: "Other Self"})
	if err != nil {
		t.Fatalf("Characters.Create other: %v", err)
	}
	none := ""
	for _, tc := range []struct {
		persona  *string
		id, name string
		greeting string
	}{
		{nil, sheet.ID, sheet.DisplayName, "Welcome, " + sheet.DisplayName + "."},
		{&other.ID, other.ID, other.DisplayName, "Welcome, " + other.DisplayName + "."},
		{&none, "", "", "Welcome, User."},
	} {
		created, err := sp.Chat.Create(ctx, chat.CreateInput{
			Name: "Picked", UniverseID: card.ID, Scenario: "door", UserCharacterID: tc.persona,
		})
		if err != nil {
			t.Fatalf("Chat.Create picked %q: %v", tc.id, err)
		}
		state, err := sp.Party.Get(ctx, created.ID)
		if err != nil {
			t.Fatalf("Party.Get picked %q: %v", tc.id, err)
		}
		if state.User.CharacterID != tc.id || state.User.Name != tc.name {
			t.Fatalf("picked party user = %+v, want id=%q name=%q", state.User, tc.id, tc.name)
		}
		rows, err := sp.Chat.AllRows(ctx, created.ID)
		if err != nil || len(rows) != 1 || rows[0].Text != tc.greeting {
			t.Fatalf("greeting rows = %+v, %v, want %q", rows, err, tc.greeting)
		}
	}
	unknown := "missing-pick"
	if _, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Bad pick", UserCharacterID: &unknown}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Chat.Create unknown persona err = %v, want validation", err)
	}

	// An unknown persona character id fails chat creation and rolls back.
	profileSnap, err = sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get second: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, profileSnap.Revision, map[string]any{
		"party.user_character_id": "missing-character",
	}, nil); err != nil {
		t.Fatalf("Profile.Patch invalid persona: %v", err)
	}
	beforeChats, err := sp.Chat.List(ctx)
	if err != nil {
		t.Fatalf("Chat.List before: %v", err)
	}
	chatFilesBefore := chatDirFileNames(t, dataDir, "acct-persona")
	_, err = sp.Chat.Create(ctx, chat.CreateInput{Name: "Bad Persona Chat"})
	if !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Chat.Create invalid persona err = %v, want validation", err)
	}
	if ae, ok := apperr.From(err); !ok || ae.Message != "invalid profile persona" ||
		!strings.Contains(func() string { d, _ := ae.Details["detail"].(string); return d }(), "missing-character") {
		t.Fatalf("invalid persona error = %v", err)
	}
	afterChats, err := sp.Chat.List(ctx)
	if err != nil {
		t.Fatalf("Chat.List after: %v", err)
	}
	if len(afterChats) != len(beforeChats) {
		t.Fatalf("failed chat creation registered: before=%d after=%d", len(beforeChats), len(afterChats))
	}
	if chatFilesAfter := chatDirFileNames(t, dataDir, "acct-persona"); !sameStringList(chatFilesBefore, chatFilesAfter) {
		t.Fatalf("failed chat creation left chat files: before=%v after=%v", chatFilesBefore, chatFilesAfter)
	}
}
