package space

import (
	"context"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/universe"
)

// The chats of a renamed scenario go along, those of other scenarios and cards
// stay, and two scenarios can swap their names.
func TestRenamedScenarioKeepsItsChats(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	apiID := seedProviderAPIInternal(t, sp)
	conn := createConnectionInternal(t, sp, apiID, "rename-conn", 8192)
	input := func(names ...string) universe.CardInput {
		in := universe.CardInput{Name: "World"}
		for _, name := range names {
			in.Data.Scenarios = append(in.Data.Scenarios, universe.Scenario{
				Name: name, Instruction: "At " + name, Greetings: []string{"Hello from " + name},
			})
		}
		return in
	}
	card, err := sp.Universes.Create(ctx, input("Night", "Day"))
	if err != nil {
		t.Fatal(err)
	}
	other, err := sp.Universes.Create(ctx, universe.CardInput{Name: "Other", Data: input("Night").Data})
	if err != nil {
		t.Fatal(err)
	}
	open := func(universeID, scenario string) string {
		c, err := sp.Chat.Create(ctx, chat.CreateInput{Name: scenario, UniverseID: universeID, Scenario: scenario, ConnectionID: conn.ID})
		if err != nil {
			t.Fatal(err)
		}
		return c.ID
	}
	night, day, foreign := open(card.ID, "Night"), open(card.ID, "Day"), open(other.ID, "Night")
	expect := func(chatID, want string) {
		t.Helper()
		st, err := sp.Chat.State(ctx, chatID, 50)
		if err != nil {
			t.Fatal(err)
		}
		if got := st.Settings.Values[chat.SettingScenario]; got != want || len(st.Rows) != 1 {
			t.Fatalf("scenario = %v with %d rows, want %q and the one greeting", got, len(st.Rows), want)
		}
	}

	card, err = sp.UpdateUniverse(ctx, card.ID, card.Revision, input("Midnight", "Day"), map[string]string{"Night": "Midnight"})
	if err != nil {
		t.Fatal(err)
	}
	expect(night, "Midnight")
	expect(day, "Day")
	expect(foreign, "Night")
	snap, err := sp.promptSource.Snapshot(ctx, night)
	if err != nil || snap.Scenario == nil || snap.Scenario.Instruction != "At Midnight" {
		t.Fatalf("scenario in the prompt = %+v, %v", snap.Scenario, err)
	}
	chats, err := sp.Chat.ListPreviews(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range chats {
		if c.ID == night && c.Preview.Scenario != "Midnight" {
			t.Fatalf("listed scenario = %q", c.Preview.Scenario)
		}
	}

	card, err = sp.UpdateUniverse(ctx, card.ID, card.Revision, input("Day", "Midnight"), map[string]string{"Midnight": "Day", "Day": "Midnight"})
	if err != nil {
		t.Fatal(err)
	}
	expect(night, "Day")
	expect(day, "Midnight")

	_, err = sp.UpdateUniverse(ctx, card.ID, card.Revision, input("Day"), map[string]string{"Midnight": "Dusk"})
	if !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("rename to a scenario that is not there = %v, want validation", err)
	}
	if now, err := sp.Universes.Get(ctx, card.ID); err != nil || now.Revision != card.Revision {
		t.Fatalf("the refused save changed the card: %+v, %v", now.Revision, err)
	}
}
