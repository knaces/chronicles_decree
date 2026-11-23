package chat_test

import (
	"context"
	"errors"
	"testing"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/user"
)

// TestPartySeedFromProfile pins user.config.characters defaults.
func TestPartySeedFromProfile(t *testing.T) {
	t.Parallel()
	m, _, store := newStack(t)
	ctx := context.Background()
	chars := character.New(store)
	mira, err := chars.Create(ctx, character.Character{Name: "Mira", Description: character.Entry{Content: "Scout."}})
	if err != nil {
		t.Fatalf("Create character: %v", err)
	}
	self, err := chars.Create(ctx, character.Character{Name: "Self", Persona: true})
	if err != nil {
		t.Fatalf("Create self persona: %v", err)
	}
	users := user.New(store)
	if _, err := users.Update(ctx, user.Profile{
		Name:   "Knace",
		Config: map[string]any{"characters": []any{mira.Name, self.Name, "Missing"}},
	}); err != nil {
		t.Fatalf("profile: %v", err)
	}
	m.SetCharacterDeps(chars, users)

	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{UniverseName: "CYOA"})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	party, err := m.ListParty(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListParty: %v", err)
	}
	if len(party) != 2 { // row 0 + Mira (missing skipped)
		t.Fatalf("party = %+v", party)
	}
	if party[0].ID != 0 || party[1].ID != 1 || party[1].Persona != mira.ID {
		t.Fatalf("party = %+v, want row0 + Mira(id=%d)", party, mira.ID)
	}
}

// TestPartyConfigAndNotifications pins id assignment, config validation,
// and ChangeParty notifications.
func TestPartyConfigAndNotifications(t *testing.T) {
	t.Parallel()
	m, fs, store := newStack(t)
	ctx := context.Background()
	chars := character.New(store)
	ch, err := chars.Create(ctx, character.Character{Name: "Mira", Description: character.Entry{Content: "Scout."}})
	if err != nil {
		t.Fatalf("Create character: %v", err)
	}
	m.SetCharacterDeps(chars, nil)

	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{UniverseName: "CYOA"})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	fs.notifies = nil

	member, err := m.AddPartyMember(ctx, info.ID, ch.ID,
		`{"triggers":{"probability":{"chance":0.4}},"connection_id":4,"enabled":false,"state":{"mood":"wary"}}`)
	if err != nil {
		t.Fatalf("AddPartyMember: %v", err)
	}
	if member.ID != 1 || member.Persona != ch.ID {
		t.Fatalf("member = %+v", member)
	}
	if len(fs.notifies) != 1 || fs.notifies[0].Kind != scroll.ChangeParty {
		t.Fatalf("notifies = %+v", fs.notifies)
	}
	cfg := chat.ParsePartyConfig(member.Config)
	if cfg.Triggers == nil || cfg.Triggers.Probability == nil ||
		cfg.Triggers.Probability.Chance != 0.4 || cfg.ConnectionID != 4 {
		t.Fatalf("config = %+v", cfg)
	}
	if cfg.IsEnabled() {
		t.Fatal("explicit enabled=false ignored")
	}
	if cfg.State["mood"] != "wary" {
		t.Fatalf("state = %+v", cfg.State)
	}

	// Invalid trigger / non-object config -> validation errors.
	if _, err := m.AddPartyMember(ctx, info.ID, ch.ID, `{"triggers":{"turn":{"basis":"bogus"}}}`); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("bad basis = %v", err)
	}
	if _, err := m.AddPartyMember(ctx, info.ID, ch.ID, `{"triggers":{"probability":{"chance":1.5}}}`); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("bad probability = %v", err)
	}
	if _, err := m.AddPartyMember(ctx, info.ID, ch.ID, `{"triggers":{"turn":{"every":-1}}}`); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("bad turn counter = %v", err)
	}
	// Unknown persona -> validation.
	if _, err := m.AddPartyMember(ctx, info.ID, 999, ""); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("unknown persona = %v", err)
	}

	// Updating the user row with a persona is allowed and row 0 is
	// removable too (historical turns keep member 0 attribution).
	userRow := storage.PartyMember{ID: 0, Persona: ch.ID}
	if err := m.PutPartyMember(ctx, info.ID, userRow); err != nil {
		t.Fatalf("PutPartyMember user: %v", err)
	}
	if err := m.DeletePartyMember(ctx, info.ID, 0); err != nil {
		t.Fatalf("delete user row: %v", err)
	}
	if roster, err := m.ListParty(ctx, info.ID); err != nil {
		t.Fatalf("ListParty: %v", err)
	} else {
		for _, row := range roster {
			if row.ID == 0 {
				t.Fatalf("row 0 still present after delete")
			}
		}
	}
	// Party ids are monotonic: deleting the highest row must not recycle
	// its id (historical swipes/anchor rows stay unambiguous).
	if err := m.DeletePartyMember(ctx, info.ID, member.ID); err != nil {
		t.Fatalf("delete member: %v", err)
	}
	reused, err := m.AddPartyMember(ctx, info.ID, ch.ID, "")
	if err != nil {
		t.Fatalf("AddPartyMember after delete: %v", err)
	}
	if reused.ID <= member.ID {
		t.Fatalf("party id recycled: %d after %d", reused.ID, member.ID)
	}

	// NPC rows require a persona.
	if err := m.PutPartyMember(ctx, info.ID, storage.PartyMember{ID: 2, Persona: 0}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("npc persona 0 = %v", err)
	}
}

// TestPartyMutationValidationKeepsDrafts pins C-09: a rejected roster mutation
// must not finalize pending drafts (or cancel queued work) before validating.
func TestPartyMutationValidationKeepsDrafts(t *testing.T) {
	t.Parallel()
	m, _, _, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&scriptedTransport{replies: []string{"pending reply"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "hi", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	if groups, err := m.ListDraftGroups(ctx, chatID); err != nil || len(groups) == 0 {
		t.Fatalf("fixture has no open group: %+v, %v", groups, err)
	}

	if _, err := m.AddPartyMember(ctx, chatID, 0, ""); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("empty persona = %v", err)
	}
	if err := m.PutPartyMember(ctx, chatID, storage.PartyMember{ID: -1}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("negative id = %v", err)
	}
	if err := m.DeletePartyMember(ctx, chatID, 99999); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("unknown member = %v", err)
	}

	if groups, err := m.ListDraftGroups(ctx, chatID); err != nil || len(groups) == 0 {
		t.Fatalf("rejected roster mutation committed the open group: %+v, %v", groups, err)
	}
}

// TestGeneratePartyErrorFinalizesGroup pins C-10: a party-phase error must
// still finalize the group (transient + autosave), so the tail cannot stay
// "generating" forever.
func TestGeneratePartyErrorFinalizesGroup(t *testing.T) {
	t.Parallel()
	m, _, _, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&scriptedTransport{replies: []string{"reply"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "hi", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	commitDrafts(t, m, chatID)
	if err := m.GenerateParty(ctx, chatID, 999, noopEmit); err == nil {
		t.Fatal("unknown party member should fail")
	}
	groups, err := m.ListDraftGroups(ctx, chatID)
	if err != nil {
		t.Fatalf("ListDraftGroups: %v", err)
	}
	if len(groups) != 1 {
		t.Fatalf("groups after failed party phase = %+v", groups)
	}
	if groups[0].State != "transient" {
		t.Fatalf("group state = %q, want transient (timer armed)", groups[0].State)
	}
}
