package party

import (
	"context"
	"reflect"
	"testing"

	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

func TestPromptRosterOrderNamesAndUserRow(t *testing.T) {
	env := newPartyEnv(t)
	env.chars["pc"] = Character{ID: "pc", Name: "Mira"}
	env.chars["c1"] = Character{ID: "c1", Name: "Alice Sheet"}
	env.conns["conn1"] = true
	env.personaID = "pc"
	env.personaName = ""
	env.createChat("chat1")

	env.put("chat1", PutInput{
		ExpectedRevision: 1,
		User:             UserInput{Name: "Mira", CharacterID: "pc"},
		Order:            OrderRoster,
		ResponseMode:     ResponseIndividual,
		UniverseReaction: UniverseReactionOff,
		Members: []MemberInput{
			{
				Name: "Bob", Present: boolPtr(true), ConnectionID: "conn1",
				Overrides: map[string]any{
					"response_connection_id": "conn1",
					"instruction_append":     "  stay terse  ",
				},
			},
			{Name: "Alice", CharacterID: "c1", Enabled: boolPtr(false)},
			{Name: "Resolved", CharacterID: "c1"},
		},
	})
	// Simulate a stored member whose name is empty and must resolve from the
	// character hook at read time.
	env.withWrite("chat1", func(ctx context.Context, tx storage.Tx) error {
		if _, err := tx.Exec(ctx,
			`UPDATE party_member SET name = '' WHERE member_id = '3'`); err != nil {
			return err
		}
		_, err := tx.Exec(ctx,
			`UPDATE party_member SET present = 0 WHERE member_id = 'user'`)
		return err
	})

	var roster scroll.PartyRoster
	env.withRead("chat1", func(ctx context.Context, tx storage.Tx) error {
		var err error
		roster, err = env.mgr.PromptRoster(ctx, tx)
		return err
	})
	if len(roster.Members) != 4 {
		t.Fatalf("roster members = %+v", roster.Members)
	}
	want := []scroll.PartyMember{
		{
			ID: UserMemberID, Name: "Mira", CharacterID: "pc", Enabled: true,
			Present: true, IsUser: true, Persona: "Mira", Overrides: map[string]any{},
		},
		{
			ID: "1", Name: "Bob", Enabled: true, Present: true, ConnectionID: "conn1",
			Overrides: map[string]any{
				"response_connection_id": "conn1",
				"instruction_append":     "stay terse",
			},
		},
		{ID: "2", Name: "Alice", CharacterID: "c1", Enabled: false, Present: false, Overrides: map[string]any{}},
		{ID: "3", Name: "Alice Sheet", CharacterID: "c1", Enabled: true, Present: false, Overrides: map[string]any{}},
	}
	if !reflect.DeepEqual(roster.Members, want) {
		t.Fatalf("roster members = %+v\nwant = %+v", roster.Members, want)
	}
	wantNames := map[string]string{
		UserMemberID: "Mira",
		"1":          "Bob",
		"2":          "Alice",
		"3":          "Alice Sheet",
	}
	if !reflect.DeepEqual(roster.Names, wantNames) {
		t.Fatalf("roster names = %+v, want %+v", roster.Names, wantNames)
	}

	// Overrides are shallow-cloned per PromptRoster result.
	roster.Members[1].Overrides["instruction_append"] = "mutated"
	var second scroll.PartyRoster
	env.withRead("chat1", func(ctx context.Context, tx storage.Tx) error {
		var err error
		second, err = env.mgr.PromptRoster(ctx, tx)
		return err
	})
	if got := second.Members[1].Overrides["instruction_append"]; got != "stay terse" {
		t.Fatalf("PromptRoster overrides leaked mutation: %v", got)
	}
	if got := roster.Members[0].Overrides; got != nil {
		// Mutating one roster's user overrides map must not affect another.
		got["x"] = true
	}
	env.withRead("chat1", func(ctx context.Context, tx storage.Tx) error {
		var third scroll.PartyRoster
		var err error
		third, err = env.mgr.PromptRoster(ctx, tx)
		if err != nil {
			return err
		}
		if _, leaked := third.Members[0].Overrides["x"]; leaked {
			t.Fatalf("PromptRoster user overrides leaked mutation")
		}
		return nil
	})
}

func TestPromptRosterEmptyNonNil(t *testing.T) {
	env := newPartyEnv(t)
	env.createChat("empty")
	// Delete the user row to exercise an empty roster result.
	env.withWrite("empty", func(ctx context.Context, tx storage.Tx) error {
		_, err := tx.Exec(ctx, `DELETE FROM party_member`)
		return err
	})
	var roster scroll.PartyRoster
	env.withRead("empty", func(ctx context.Context, tx storage.Tx) error {
		var err error
		roster, err = env.mgr.PromptRoster(ctx, tx)
		return err
	})
	if roster.Members == nil || len(roster.Members) != 0 {
		t.Fatalf("members = %#v, want non-nil empty", roster.Members)
	}
	if roster.Names == nil || len(roster.Names) != 0 {
		t.Fatalf("names = %#v, want non-nil empty", roster.Names)
	}
}
