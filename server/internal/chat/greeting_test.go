package chat

import (
	"context"
	"testing"

	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

func TestGreetingRowsExpandMacros(t *testing.T) {
	ctx := context.Background()
	env := newChatEnv(t)
	userName := "Aria"
	seeded := false
	env.mgr.hooks.InitChat = append(env.mgr.hooks.InitChat, func(context.Context, storage.Tx) error {
		seeded = true
		return nil
	})
	env.mgr.hooks.GreetingRoster = func(context.Context, storage.Tx) (scroll.PartyRoster, error) {
		if !seeded {
			t.Fatal("greeting expanded before the roster was seeded")
		}
		return scroll.PartyRoster{Members: []scroll.PartyMember{
			{ID: "0", Name: userName, IsUser: true}, {ID: "1", Name: "Bram"},
		}}, nil
	}
	env.addUniverse("u1", "Mira",
		UniverseScenario{Name: "night", Greetings: []string{"{{universe}} greets {{user}}.", "{{self}} sees {{firstnotuser}}, {{odd}}."}},
		UniverseScenario{Name: "day", Greetings: []string{"Morning, {{user}}."}},
	)
	chat := env.createChat(CreateInput{Name: "G", UniverseID: "u1", Scenario: "night"})
	check := func(step, want string) {
		t.Helper()
		rows := env.rows(chat.ID)
		if got := rows[len(rows)-1].Text; got != want {
			t.Fatalf("%s: greeting = %q, want %q", step, got, want)
		}
	}
	check("create", "Mira greets Aria.")

	settings, err := env.mgr.PatchSettings(ctx, chat.ID, 1, map[string]any{"greeting_index": 1}, nil)
	if err != nil {
		t.Fatal(err)
	}
	check("greeting swap", "Mira sees Bram, {{odd}}.")
	if got := settingsStrings(t, settings, "greetings"); got[0] != "{{universe}} greets {{user}}." {
		t.Fatalf("settings lost the authored greeting: %q", got)
	}

	env.appendRow(chat.ID, RowInput{Role: "user", Text: "hello"})
	if _, err := env.mgr.PatchSettings(ctx, chat.ID, settings.Revision, map[string]any{"scenario": "day"}, nil); err != nil {
		t.Fatal(err)
	}
	check("scenario swap", "Morning, Aria.")
}

func TestRefreshGreetingFollowsRosterUntilTheStoryStarts(t *testing.T) {
	ctx := context.Background()
	env := newChatEnv(t)
	name := ""
	env.mgr.hooks.GreetingRoster = func(context.Context, storage.Tx) (scroll.PartyRoster, error) {
		return scroll.PartyRoster{Members: []scroll.PartyMember{{ID: "user", Name: name, IsUser: true}}}, nil
	}
	env.addUniverse("u1", "Mira", UniverseScenario{Name: "s", Greetings: []string{"Hello, {{user}}."}})
	chat := env.createChat(CreateInput{Name: "G", UniverseID: "u1", Scenario: "s"})
	rename := func(next, want string) {
		t.Helper()
		sess, err := env.mgr.acquireExisting(ctx, chat.ID)
		if err != nil {
			t.Fatal(err)
		}
		err = sess.DB.Write(ctx, func(tx storage.Tx) error {
			return env.mgr.RefreshGreetingTx(ctx, tx, func() error { name = next; return nil })
		})
		sess.Release()
		if err != nil {
			t.Fatal(err)
		}
		if got := env.rows(chat.ID)[0].Text; got != want {
			t.Fatalf("greeting = %q, want %q", got, want)
		}
	}
	rename("Aria", "Hello, Aria.")
	row := env.rows(chat.ID)[0]
	if _, err := env.mgr.EditRow(ctx, chat.ID, row.ID, row.Revision, "Edited for Aria."); err != nil {
		t.Fatal(err)
	}
	rename("Bram", "Edited for Aria.")
	row = env.rows(chat.ID)[0]
	if _, err := env.mgr.EditRow(ctx, chat.ID, row.ID, row.Revision, "Hello, Bram."); err != nil {
		t.Fatal(err)
	}
	env.appendRow(chat.ID, RowInput{Role: "user", Text: "hi"})
	rename("Cole", "Hello, Bram.")
}
