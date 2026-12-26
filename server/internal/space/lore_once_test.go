package space

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/universe"
)

// Lore from the card (also when an attached book repeats it), a book listed
// twice, a character sheet, and a character that comes with the universe (also
// when the library and the party already have it) is in every built prompt once, through triggers, an edit, a rebuild, and a party call.
func TestLoreFromEverySourceIsSentOnce(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	apiID := seedProviderAPIInternal(t, sp)
	conn := createConnectionInternal(t, sp, apiID, "once-conn", 16384)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	keyed := func(text, keyword string) json.RawMessage {
		return json.RawMessage(`{"description":"` + text + `","match":{"keyword":{"list":["` + keyword + `"]}}}`)
	}
	sheet, err := sp.Characters.Create(ctx, character.SheetInput{Name: "Mira", Data: character.SheetData{
		Description: character.Entry{Spec: lore.Spec{Description: "SHEET-DESC"}},
		Entries:     []character.LoreEntry{{Key: "scar", Spec: keyed("SHEET-ENTRY", "river")}},
	}})
	must(err)
	bundled := character.SheetInput{Name: "Dorn", Data: character.SheetData{
		Description: character.Entry{Spec: lore.Spec{Description: "BUNDLED-DESC"}},
		Entries:     []character.LoreEntry{{Key: "map", Spec: keyed("BUNDLED-ENTRY", "river")}},
	}}
	card, err := sp.Universes.Create(ctx, universe.CardInput{Name: "World", Data: universe.CardData{
		Lorebook:   []universe.LoreEntry{{Key: "river", Spec: keyed("CARD-LORE", "river")}},
		Characters: []universe.Character{{Key: "dorn", SheetInput: bundled}},
	}})
	must(err)
	// The library has the bundled character already; adding it reuses that one.
	added, err := sp.Catalog.AddUniverseCharacters(ctx, card.ID, []string{"dorn"})
	must(err)
	dorn := added.Results[0].ID
	copied, err := sp.Lorebooks.CreateBook(ctx, lorebook.BookInput{Name: "Copy of the card's lorebook"})
	must(err)
	_, err = sp.Lorebooks.CreateEntry(ctx, copied.ID, lorebook.EntryInput{Key: "river", Spec: keyed("CARD-LORE", "river")})
	must(err)
	book, err := sp.Lorebooks.CreateBook(ctx, lorebook.BookInput{Name: "Shared"})
	must(err)
	entry, err := sp.Lorebooks.CreateEntry(ctx, book.ID, lorebook.EntryInput{Key: "ford", Spec: keyed("BOOK-LORE", "river")})
	must(err)
	created, err := sp.CreateChat(ctx, chat.CreateInput{
		Name: "Once", ConnectionID: conn.ID, UniverseID: card.ID, LorebookRefs: []string{book.ID, copied.ID, book.ID},
		PartyCharacterIDs: []string{dorn},
	}, []string{"dorn"})
	must(err)
	roster, err := sp.Party.Get(ctx, created.ID)
	must(err)
	if len(roster.Members) != 1 || roster.Members[0].CharacterID != dorn {
		t.Fatalf("party has %+v, want the bundled character once", roster.Members)
	}
	_, err = sp.Party.Put(ctx, created.ID, party.PutInput{
		ExpectedRevision: roster.Revision, User: party.UserInput{Name: "Reader"},
		Members: []party.MemberInput{{Name: "Mira", CharacterID: sheet.ID, Enabled: internalBoolPtr(true), TriggerMode: "normal"},
			{ID: roster.Members[0].ID, Name: "Dorn", CharacterID: dorn, TriggerMode: "normal"}},
		Order: party.OrderRoster, ResponseMode: party.ResponseIndividual, UniverseReaction: party.UniverseReactionUser,
	})
	must(err)
	snap, err := sp.ScrollConnection(ctx, conn.ID)
	must(err)
	say := func(role, text string) {
		_, err := sp.Chat.AppendRow(ctx, created.ID, chat.RowInput{Role: role, Text: text})
		must(err)
	}
	pull := func(step string, profile scroll.ProfileKind, scope, want string) {
		t.Helper()
		time.Sleep(60 * time.Millisecond) // change notifications arrive on their own goroutine
		p, err := sp.Scroll.Pull(ctx, sp.promptSource, scroll.PullRequest{
			Window:     scroll.Window{ChatID: created.ID, ConnID: conn.ID, Profile: profile, ScopeID: scope},
			Connection: snap,
		})
		must(err)
		var got []string
		for _, mark := range []string{"SHEET-DESC", "SHEET-ENTRY", "BUNDLED-DESC", "BUNDLED-ENTRY", "CARD-LORE", "BOOK-LORE", "BOOK-EDIT"} {
			for _, b := range p.Blocks {
				for i := 0; i < strings.Count(b.Text, mark); i++ {
					got = append(got, mark)
				}
			}
		}
		if s := strings.Join(got, " "); s != want {
			t.Errorf("%s: prompt has %q, want %q", step, s, want)
		}
	}
	const all = "SHEET-DESC SHEET-ENTRY BUNDLED-DESC BUNDLED-ENTRY CARD-LORE BOOK-LORE"
	say("user", "hello")
	pull("start", scroll.ProfileScene, "main", "SHEET-DESC BUNDLED-DESC")
	say("user", "the river")
	pull("trigger", scroll.ProfileScene, "main", all)
	say("assistant", "ok")
	say("user", "the river again")
	pull("trigger again", scroll.ProfileScene, "main", all)
	pull("party", scroll.ProfilePartyShort, "party:mira", all)

	_, err = sp.Lorebooks.UpdateEntry(ctx, book.ID, entry.ID, entry.Revision, lorebook.EntryUpdate{Spec: keyed("BOOK-EDIT", "river")})
	must(err)
	pull("edit", scroll.ProfileScene, "main", all+" BOOK-EDIT")
	pull("after edit", scroll.ProfileScene, "main", all+" BOOK-EDIT")
	sp.Scroll.ApplyChange(ctx, scroll.Change{ChatID: created.ID, Kind: scroll.ChangeSettings})
	pull("rebuild", scroll.ProfileScene, "main", "SHEET-DESC SHEET-ENTRY BUNDLED-DESC BUNDLED-ENTRY CARD-LORE BOOK-EDIT")
}
