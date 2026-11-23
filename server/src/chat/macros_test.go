package chat

import (
	"context"
	"reflect"
	"testing"

	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/regex"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/user"
)

// TestPromptRulesUserPersona pins {{user}} resolution: the chat's user-row
// persona wins over the profile name, and clearing it falls back.
func TestPromptRulesUserPersona(t *testing.T) {
	t.Parallel()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	ctx := context.Background()
	chars := character.New(store)
	users := user.New(store)
	m := &Manager{store: store, characters: chars, users: users}
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	mira, err := chars.Create(ctx, character.Character{Name: "Mira"})
	if err != nil {
		t.Fatalf("create Mira: %v", err)
	}
	if _, err := users.Update(ctx, user.Profile{Name: "Player"}); err != nil {
		t.Fatalf("profile: %v", err)
	}
	if err := store.PutPartyMember(ctx, chatID, storage.PartyMember{ID: 0, Persona: mira.ID}); err != nil {
		t.Fatalf("PutPartyMember: %v", err)
	}
	if got := m.promptRules(ctx, chatID).User; got != "Mira" {
		t.Fatalf("prompt user = %q, want Mira", got)
	}
	if got, _ := m.applyResponse(ctx, chatID, "hello {{user}}", regex.TargetToUserResponse); got != "hello Mira" {
		t.Fatalf("response user = %q", got)
	}

	if err := store.PutPartyMember(ctx, chatID, storage.PartyMember{ID: 0, Persona: 0}); err != nil {
		t.Fatalf("reset user row: %v", err)
	}
	if got := m.promptRules(ctx, chatID).User; got != "Player" {
		t.Fatalf("prompt user fallback = %q, want Player", got)
	}
}

// TestRosterDisplayNames pins the {{allparty}} list: user row first,
// persona-over-profile for the user, every other named row (disabled and
// offstage included), unnamed rows skipped, and profile fallback when the
// user persona is unset.
func TestRosterDisplayNames(t *testing.T) {
	t.Parallel()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Fatalf("storage close: %v", err)
		}
	})
	ctx := context.Background()
	chars := character.New(store)
	users := user.New(store)
	m := &Manager{store: store, characters: chars, users: users}

	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	knace, err := chars.Create(ctx, character.Character{Name: "Knace"})
	if err != nil {
		t.Fatalf("create Knace: %v", err)
	}
	mira, err := chars.Create(ctx, character.Character{Name: "Mira"})
	if err != nil {
		t.Fatalf("create Mira: %v", err)
	}
	jax, err := chars.Create(ctx, character.Character{Name: "Jax"})
	if err != nil {
		t.Fatalf("create Jax: %v", err)
	}
	if _, err := users.Update(ctx, user.Profile{Name: "Player"}); err != nil {
		t.Fatalf("update profile: %v", err)
	}

	rows := []storage.PartyMember{
		{ID: 0, Persona: knace.ID, Config: `{"enabled":false}`},
		{ID: 1, Persona: mira.ID, Config: `{"enabled":false}`},
		{ID: 2, Persona: jax.ID, Config: `{"state":{"present":false}}`},
		{ID: 3, Persona: 0}, // slot without a character: no name
	}
	for _, row := range rows {
		if err := store.PutPartyMember(ctx, chatID, row); err != nil {
			t.Fatalf("PutPartyMember %d: %v", row.ID, err)
		}
	}

	want := []string{"Knace", "Mira", "Jax"}
	got, hasUser := m.rosterDisplayNames(ctx, chatID)
	if !reflect.DeepEqual(got, want) || !hasUser {
		t.Fatalf("roster = %v, want %v", got, want)
	}

	// Clearing the user persona falls back to the profile name.
	if err := store.PutPartyMember(ctx, chatID, storage.PartyMember{ID: 0, Persona: 0}); err != nil {
		t.Fatalf("reset user row: %v", err)
	}
	want = []string{"Player", "Mira", "Jax"}
	got, hasUser = m.rosterDisplayNames(ctx, chatID)
	if !reflect.DeepEqual(got, want) || !hasUser {
		t.Fatalf("roster fallback = %v, want %v", got, want)
	}
}
