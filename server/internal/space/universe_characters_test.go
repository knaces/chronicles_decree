package space

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/universe"
)

var uniTestPNG = []byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01")

func describedSheet(name, text string) character.SheetInput {
	return character.SheetInput{Name: name, Data: character.SheetData{
		Description: character.Entry{Spec: lore.Spec{Description: text}},
	}}
}

func createWorld(t *testing.T, sp *Space, data universe.CardData) universe.Card {
	t.Helper()
	data.Instructions = []universe.InstructionSet{{Name: "rules", Instructions: "WORLD-RULES", DefaultToggle: true}}
	data.Lorebook = []universe.LoreEntry{{Key: "gate", Spec: json.RawMessage(`{"description":"WORLD-LORE"}`)}}
	data.Characters = []universe.Character{
		{Key: "mira", SheetInput: describedSheet("Mira", "MIRA-SHEET")},
		{Key: "jax", SheetInput: describedSheet("Jax", "JAX-SHEET")},
	}
	card, err := sp.Universes.Create(context.Background(), universe.CardInput{Name: "World", Data: data})
	if err != nil {
		t.Fatal(err)
	}
	return card
}

func memberNames(t *testing.T, sp *Space, chatID string) string {
	t.Helper()
	state, err := sp.Party.Get(context.Background(), chatID)
	if err != nil {
		t.Fatal(err)
	}
	names := []string{}
	for _, member := range state.Members {
		if member.CharacterID == "" || !member.Enabled || member.Present {
			t.Fatalf("member = %+v", member)
		}
		names = append(names, member.Name)
	}
	return strings.Join(names, ",")
}

func TestCreateChatWithUniverseCharacters(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	card := createWorld(t, sp, universe.CardData{})
	own, err := sp.Characters.Create(ctx, character.SheetInput{Name: "Own"})
	if err != nil {
		t.Fatal(err)
	}
	create := func(in chat.CreateInput, keys []string) chat.Chat {
		t.Helper()
		in.Name = "Chat"
		if in.UniverseID == "" {
			in.UniverseID = card.ID
		}
		created, err := sp.CreateChat(ctx, in, keys)
		if err != nil {
			t.Fatal(err)
		}
		return created
	}

	plain := create(chat.CreateInput{}, nil)
	if got := memberNames(t, sp, plain.ID); got != "" {
		t.Fatalf("default party = %s", got)
	}
	picked := create(chat.CreateInput{PartyCharacterIDs: []string{own.ID}}, []string{"jax", "mira"})
	if got := memberNames(t, sp, picked.ID); got != "Own,Jax,Mira" {
		t.Fatalf("picked party = %s", got)
	}
	state, err := sp.Party.Get(ctx, picked.ID)
	if err != nil {
		t.Fatal(err)
	}
	updated, err := sp.Party.Put(ctx, picked.ID, party.PutInput{
		ExpectedRevision: state.Revision,
		User:             party.UserInput{Name: "Knace"},
		Members:          []party.MemberInput{{ID: "3", Name: "Mira", CharacterID: state.Members[2].CharacterID}, {Name: "Juno"}},
		Order:            party.OrderRoster, ResponseMode: party.ResponseParallel, UniverseReaction: party.UniverseReactionOff,
	})
	if err != nil || updated.Members[1].ID != "4" {
		t.Fatalf("member ids do not continue: %+v, %v", updated.Members, err)
	}

	on := createWorld(t, sp, universe.CardData{CharactersDefaultOn: true})
	if got := memberNames(t, sp, create(chat.CreateInput{UniverseID: on.ID}, nil).ID); got != "Mira,Jax" {
		t.Fatalf("card default party = %s", got)
	}
	if got := memberNames(t, sp, create(chat.CreateInput{UniverseID: on.ID}, []string{}).ID); got != "" {
		t.Fatalf("party with none picked = %s", got)
	}
	sheets, err := sp.Characters.List(ctx)
	if err != nil {
		t.Fatal(err)
	}
	copies := map[string]int{}
	for _, sheet := range sheets {
		copies[sheet.DisplayName]++
	}
	if copies["Mira"] != 1 || copies["Jax"] != 1 {
		t.Fatalf("library copies = %v", copies)
	}

	// A refused chat copies nothing into the library.
	if _, err := sp.CreateChat(ctx, chat.CreateInput{Name: "Bad", UniverseID: card.ID, Scenario: "missing"}, []string{"mira"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("bad scenario err = %v", err)
	}
	if _, err := sp.CreateChat(ctx, chat.CreateInput{Name: "Bad", UniverseID: card.ID, PartyCharacterIDs: []string{"missing"}}, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown character err = %v", err)
	}
	chats, err := sp.Chat.List(ctx)
	if err != nil || len(chats) != 4 {
		t.Fatalf("chats = %d, %v, want 4", len(chats), err)
	}
}

// The pictures of a bundled character go with the character and the universe.
func TestUniverseCharacterPictureLifetime(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	card := createWorld(t, sp, universe.CardData{})
	owner := universe.CharacterMediaID(card.ID, "mira")
	if _, err := sp.Media.Add(ctx, "universe", owner, uniTestPNG, nil, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := sp.Media.Add(ctx, "universe", universe.CharacterMediaID(card.ID, "ghost"), uniTestPNG, nil, ""); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("unknown bundled character err = %v", err)
	}
	count := func() int {
		t.Helper()
		files, err := sp.Media.ExportAssets(ctx, "universe", owner, false)
		if err != nil {
			t.Fatal(err)
		}
		return len(files)
	}
	if count() == 0 {
		t.Fatal("picture missing")
	}
	data := card.Data
	data.Characters = data.Characters[1:]
	if _, err := sp.Universes.Update(ctx, card.ID, card.Revision, universe.CardInput{Name: card.Name, Data: data}); err != nil {
		t.Fatal(err)
	}
	if count() != 0 {
		t.Fatal("picture of a removed character stayed")
	}
}

type promptProbe struct {
	t    *testing.T
	sp   *Space
	chat string
	win  scroll.Window
	conn scroll.ConnectionSnapshot
}

func newPromptProbe(t *testing.T, sp *Space, create func(connID string) string) promptProbe {
	t.Helper()
	conn := createConnectionInternal(t, sp, seedProviderAPIInternal(t, sp), "probe", 8192)
	id := create(conn.ID)
	snap, err := sp.ScrollConnection(context.Background(), conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	return promptProbe{t: t, sp: sp, chat: id, conn: snap,
		win: scroll.Window{ChatID: id, ConnID: conn.ID, Profile: scroll.ProfileScene, ScopeID: "main"}}
}

// want pulls the next prompt and checks whether it was rebuilt and which marks
// it holds: a leading "!" means absent.
func (p promptProbe) want(step string, rebuilt bool, marks ...string) {
	p.t.Helper()
	time.Sleep(60 * time.Millisecond)
	payload, err := p.sp.Scroll.Pull(context.Background(), p.sp.promptSource, scroll.PullRequest{Window: p.win, Connection: p.conn})
	if err != nil {
		p.t.Fatalf("%s: %v", step, err)
	}
	if payload.Rebuilt != rebuilt {
		p.t.Fatalf("%s: rebuilt = %v, want %v", step, payload.Rebuilt, rebuilt)
	}
	text := joinPreviewBlocks(payload.Blocks)
	for _, mark := range marks {
		name, absent := strings.CutPrefix(mark, "!")
		if strings.Contains(text, name) == absent {
			p.t.Fatalf("%s: want %s in\n%s", step, mark, text)
		}
	}
}

func TestLorebookSwitch(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	card := createWorld(t, sp, universe.CardData{})
	off := createWorld(t, sp, universe.CardData{LorebookDefaultOff: true})
	setting := func(id string) bool {
		t.Helper()
		settings, err := sp.Chat.GetSettings(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		return !chat.LorebookOff(settings.Values, chat.LorebookToggleUniverse)
	}
	yes := true
	for _, tc := range []struct {
		card   string
		choice *bool
		want   bool
	}{{card.ID, nil, true}, {off.ID, nil, false}, {off.ID, &yes, true}} {
		created, err := sp.CreateChat(ctx, chat.CreateInput{Name: "Pick", UniverseID: tc.card, UniverseLorebook: tc.choice}, nil)
		if err != nil {
			t.Fatal(err)
		}
		if got := setting(created.ID); got != tc.want {
			t.Fatalf("lorebook of %s with %v = %v", tc.card, tc.choice, got)
		}
	}

	p := newPromptProbe(t, sp, func(connID string) string {
		created, err := sp.CreateChat(ctx, chat.CreateInput{Name: "Lore", UniverseID: card.ID, ConnectionID: connID}, nil)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := sp.Chat.AppendRow(ctx, created.ID, chat.RowInput{Role: "user", Text: "hello"}); err != nil {
			t.Fatal(err)
		}
		if _, err := sp.Chat.CreateLorebookEntry(ctx, created.ID, chat.LorebookEntryInput{
			Key: "inn", Spec: json.RawMessage(`{"description":"CHAT-LORE"}`),
		}); err != nil {
			t.Fatal(err)
		}
		return created.ID
	})
	set := func(chatID string, values map[string]any) {
		t.Helper()
		settings, err := sp.Chat.GetSettings(ctx, chatID)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := sp.Chat.PatchSettings(ctx, chatID, settings.Revision, map[string]any{chat.SettingTogglesLorebook: values}, nil); err != nil {
			t.Fatal(err)
		}
	}
	p.want("first", true, "WORLD-RULES", "WORLD-LORE", "CHAT-LORE")
	p.want("unchanged", false)
	set(p.chat, map[string]any{"universe": false})
	p.want("universe lore off", true, "WORLD-RULES", "!WORLD-LORE", "CHAT-LORE")
	p.want("off, next turn", false, "!WORLD-LORE")
	set(p.chat, map[string]any{"universe": true, chat.LorebookToggleChat: false})
	p.want("chat lore off", true, "WORLD-LORE", "!CHAT-LORE")

	// An imported chat keeps its choices, but the file
	// cannot bring the permission to load pictures from outside.
	own, err := sp.Chat.GetSettings(ctx, p.chat)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := sp.Chat.PatchSettings(ctx, p.chat, own.Revision, map[string]any{chat.SettingInternetPictures: "always"}, nil); err != nil {
		t.Fatal(err)
	}
	transcript, err := sp.Chat.Export(ctx, p.chat, false, nil)
	if err != nil {
		t.Fatal(err)
	}
	imported, _, err := sp.Chat.Import(ctx, transcript, chat.ImportOptions{})
	if err != nil {
		t.Fatal(err)
	}
	entries, err := sp.Chat.LorebookEntries(ctx, imported.ID)
	if err != nil || len(entries) != 1 || entries[0].Key != "inn" {
		t.Fatalf("imported entries = %+v, %v", entries, err)
	}
	settings, err := sp.Chat.GetSettings(ctx, imported.ID)
	if err != nil || !chat.LorebookOff(settings.Values, chat.LorebookToggleChat) {
		t.Fatalf("imported toggles = %+v, %v", settings.Values[chat.SettingTogglesLorebook], err)
	}
	if got := settings.Values[chat.SettingInternetPictures]; got != "ask" {
		t.Fatalf("imported internet pictures = %v", got)
	}
}

// Every attached member is part of the story: the switches only decide who
// replies, and only removing a member takes the sheet out of the prompt.
func TestPartySwitchesKeepThePrompt(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	card := createWorld(t, sp, universe.CardData{})
	p := newPromptProbe(t, sp, func(connID string) string {
		created, err := sp.CreateChat(ctx, chat.CreateInput{Name: "Party", UniverseID: card.ID, ConnectionID: connID}, []string{"mira", "jax"})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := sp.Chat.AppendRow(ctx, created.ID, chat.RowInput{Role: "user", Text: "hello"}); err != nil {
			t.Fatal(err)
		}
		return created.ID
	})
	put := func(change func(*party.PutInput)) {
		t.Helper()
		state, err := sp.Party.Get(ctx, p.chat)
		if err != nil {
			t.Fatal(err)
		}
		in := party.PutInput{ExpectedRevision: state.Revision, User: party.UserInput{Name: state.User.Name},
			Order: party.OrderRoster, ResponseMode: party.ResponseParallel, UniverseReaction: party.UniverseReactionOff}
		for _, member := range state.Members {
			in.Members = append(in.Members, party.MemberInput{ID: member.ID, Name: member.Name, CharacterID: member.CharacterID, TriggerMode: member.TriggerMode})
		}
		change(&in)
		if _, err := sp.Party.Put(ctx, p.chat, in); err != nil {
			t.Fatal(err)
		}
	}
	both := []string{"- Mira", "- Jax", "MIRA-SHEET", "JAX-SHEET"}
	p.want("first", true, both...)
	put(func(in *party.PutInput) { in.Members[1].Enabled = internalBoolPtr(false) })
	p.want("cannot reply", false, both...)
	put(func(in *party.PutInput) { in.Members[0].Present = internalBoolPtr(true) })
	p.want("in the scene", false, both...)
	put(func(in *party.PutInput) {
		in.Members[1].Enabled, in.Members[0].Present = internalBoolPtr(true), internalBoolPtr(false)
	})
	p.want("back", false, both...)
	put(func(in *party.PutInput) { in.Members = in.Members[:1] })
	p.want("removed", true, "- Mira", "MIRA-SHEET", "!Jax", "!JAX-SHEET")
	p.want("removed, next turn", false)

	// A member who can reply but is not in the scene answers when called on.
	put(func(in *party.PutInput) { in.Members[0].Triggers = []string{"keyword:mira"} })
	p.want("trigger", false, "MIRA-SHEET")
	for reply, want := range map[string]int{"Mira, your turn.": 1, "Nobody speaks.": 0} {
		sel, err := sp.Party.Select(ctx, p.chat, party.TriggerContext{Story: lore.Context{Chat: []lore.Turn{{Role: "assistant", Text: reply}}}})
		if err != nil || len(sel.Members) != want {
			t.Fatalf("selection after %q = %+v, %v", reply, sel.Members, err)
		}
	}
}

// A chat switches single lore entries and optional instructions, from its first
// prompt on; the card and the library lorebook stay as they are.
func TestEntryAndInstructionSwitches(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	mira := describedSheet("Mira", "MIRA-SHEET")
	mira.Data.Instructions = []universe.InstructionSet{{Name: "speech", Instructions: "MIRA-SPEECH", DefaultToggle: true}}
	card, err := sp.Universes.Create(ctx, universe.CardInput{Name: "World", Data: universe.CardData{
		Instructions: []universe.InstructionSet{
			{Name: "rules", Instructions: "WORLD-RULES", DefaultToggle: true, Required: true},
			{Name: "weather", Instructions: "WORLD-WEATHER"},
			{Name: "style", Instructions: "WORLD-STYLE", DefaultToggle: true},
		},
		Lorebook: []universe.LoreEntry{
			{Key: "gate", Spec: json.RawMessage(`{"description":"GATE-LORE"}`)},
			{Key: "well", Spec: json.RawMessage(`{"description":"WELL-LORE","enabled":false}`)},
		},
		Characters: []universe.Character{{Key: "mira", SheetInput: mira}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	book, err := sp.Lorebooks.CreateBook(ctx, lorebook.BookInput{Name: "Town"})
	if err != nil {
		t.Fatal(err)
	}
	entry := func(key, spec string) string {
		t.Helper()
		created, err := sp.Lorebooks.CreateEntry(ctx, book.ID, lorebook.EntryInput{Key: key, Spec: json.RawMessage(spec)})
		if err != nil {
			t.Fatal(err)
		}
		return "book:" + created.ID
	}
	inn := entry("inn", `{"description":"INN-LORE"}`)
	entry("mill", `{"description":"MILL-LORE"}`)
	entry("gate", `{"description":"GATE-LORE"}`)

	p := newPromptProbe(t, sp, func(connID string) string {
		created, err := sp.CreateChat(ctx, chat.CreateInput{
			Name: "Switched", UniverseID: card.ID, ConnectionID: connID, LorebookRefs: []string{book.ID},
			Settings: map[string]any{
				chat.SettingTogglesInstructions: map[string]any{"rules": false, "weather": true, "style": false, "universe:mira/speech": false},
				chat.SettingTogglesLoreEntries:  map[string]any{"card:well": true, inn: false},
			},
		}, []string{"mira"})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := sp.Chat.AppendRow(ctx, created.ID, chat.RowInput{Role: "user", Text: "hello"}); err != nil {
			t.Fatal(err)
		}
		return created.ID
	})
	p.want("first", true, "WORLD-RULES", "WORLD-WEATHER", "!WORLD-STYLE", "MIRA-SHEET", "!MIRA-SPEECH",
		"GATE-LORE", "WELL-LORE", "!INN-LORE", "MILL-LORE")

	patch := func(values map[string]any) {
		t.Helper()
		settings, err := sp.Chat.GetSettings(ctx, p.chat)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := sp.Chat.PatchSettings(ctx, p.chat, settings.Revision, map[string]any{chat.SettingTogglesLoreEntries: values}, nil); err != nil {
			t.Fatal(err)
		}
	}
	// The same entry of the attached book takes the place of a card entry that is off.
	patch(map[string]any{"card:gate": false})
	p.want("card entry off", true, "GATE-LORE", "!WELL-LORE", "INN-LORE")
	p.want("next turn", false, "!WELL-LORE")

	settings, err := sp.Chat.GetSettings(ctx, p.chat)
	if err != nil {
		t.Fatal(err)
	}
	state, err := sp.Party.Get(ctx, p.chat)
	if err != nil {
		t.Fatal(err)
	}
	toggles, _ := settings.Values[chat.SettingTogglesInstructions].(map[string]any)
	if on, set := toggles[state.Members[0].CharacterID+"/speech"].(bool); !set || on || len(toggles) != 4 {
		t.Fatalf("instruction switches = %v", toggles)
	}
	if _, err := sp.CreateChat(ctx, chat.CreateInput{Name: "Bad", UniverseID: card.ID,
		Settings: map[string]any{chat.SettingGreetingIndex: 0}}, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("setting that is not chosen here err = %v", err)
	}
}

// An entry the user took out of a chat never comes back by itself: not with an
// update of the card, a new import, or a lorebook that loses and regains it.
func TestRemovedLoreEntryStaysRemoved(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	data := func(gate string) universe.CardData {
		return universe.CardData{Lorebook: []universe.LoreEntry{
			{Key: "gate", Spec: json.RawMessage(`{"description":"` + gate + `"}`)},
			{Key: "wall", Spec: json.RawMessage(`{"description":"WALL-LORE"}`)},
		}}
	}
	card, err := sp.Universes.Create(ctx, universe.CardInput{Name: "World", Data: data("GATE-LORE")})
	if err != nil {
		t.Fatal(err)
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	town := func(inn string) lorebook.BundleItem {
		return lorebook.BundleItem{Name: "Town", Entries: []lorebook.EntryInput{
			{Key: "inn", Spec: json.RawMessage(`{"description":"` + inn + `"}`)},
			{Key: "well", Spec: json.RawMessage(`{"description":"WELL-LORE"}`)},
		}}
	}
	var book lorebook.Book
	var entries []lorebook.EntryRecord
	must(sp.DB.Write(ctx, func(tx storage.Tx) error {
		var err error
		book, entries, err = sp.Lorebooks.CreateBookWithEntriesTx(ctx, tx, town("INN-LORE"))
		return err
	}))
	p := newPromptProbe(t, sp, func(connID string) string {
		created, err := sp.CreateChat(ctx, chat.CreateInput{
			Name: "Removed", UniverseID: card.ID, ConnectionID: connID, LorebookRefs: []string{book.ID},
		}, nil)
		must(err)
		_, err = sp.Chat.AppendRow(ctx, created.ID, chat.RowInput{Role: "user", Text: "hello"})
		must(err)
		return created.ID
	})
	patch := func(changes map[string]any) {
		t.Helper()
		settings, err := sp.Chat.GetSettings(ctx, p.chat)
		must(err)
		_, err = sp.Chat.PatchSettings(ctx, p.chat, settings.Revision, map[string]any{chat.SettingLoreChanges: changes}, nil)
		must(err)
	}
	p.want("first", true, "GATE-LORE", "WALL-LORE", "INN-LORE", "WELL-LORE")
	patch(map[string]any{
		"card:gate":             map[string]any{"name": "gate", "book": "universe", "base": map[string]any{"description": "GATE-LORE"}, "removed": true},
		"book:" + entries[0].ID: map[string]any{"name": "inn", "book": book.ID, "base": map[string]any{"description": "INN-LORE"}, "removed": true},
		"book:" + entries[1].ID: map[string]any{"name": "well", "book": book.ID, "base": map[string]any{"description": "WELL-LORE"}, "spec": map[string]any{"description": "MY-WELL"}},
	})
	p.want("removed", true, "!GATE-LORE", "WALL-LORE", "!INN-LORE", "MY-WELL")

	update := func(next universe.CardData) {
		t.Helper()
		stored, err := sp.Universes.Get(ctx, card.ID)
		must(err)
		_, err = sp.Universes.Update(ctx, card.ID, stored.Revision, universe.CardInput{Name: stored.Name, CreatedDate: stored.CreatedDate, Data: next})
		must(err)
	}
	update(data("GATE-TWO"))
	p.want("card update", false, "!GATE-", "WALL-LORE")
	without := data("")
	without.Lorebook = without.Lorebook[1:]
	update(without)
	p.want("card lost it", false, "!GATE-")
	update(data("GATE-THREE"))
	p.want("card has it again", false, "!GATE-")

	// A new name does not bring it back: given in the editor, which sends the id,
	// or in a file without ids whose text is the same.
	renamed := data("GATE-FOUR")
	renamed.Lorebook[0].ID, renamed.Lorebook[0].Key = "gate", "Great gate"
	update(renamed)
	p.want("renamed in the editor", false, "!GATE-", "WALL-LORE")
	renamed.Lorebook[0].ID, renamed.Lorebook[0].Key = "", "Iron gate"
	update(renamed)
	p.want("renamed in a file", false, "!GATE-")
	update(data("GATE-THREE"))
	p.want("an older file", false, "!GATE-")

	// The import that replaces a lorebook keeps the ids of its entries.
	must(sp.DB.Write(ctx, func(tx storage.Tx) error {
		current, err := sp.Lorebooks.GetBookTx(ctx, tx, book.ID)
		if err != nil {
			return err
		}
		_, _, err = sp.Lorebooks.ReplaceBookWithEntriesTx(ctx, tx, book.ID, current.Revision, town("INN-TWO"))
		return err
	}))
	p.want("lorebook imported again", false, "!INN-", "MY-WELL", "!WELL-LORE")
	other := town("INN-THREE")
	other.Entries[0].ID, other.Entries[0].Key = entries[0].ID, "tavern"
	other.Entries[1].Key = "old well"
	must(sp.DB.Write(ctx, func(tx storage.Tx) error {
		current, err := sp.Lorebooks.GetBookTx(ctx, tx, book.ID)
		if err != nil {
			return err
		}
		_, _, err = sp.Lorebooks.ReplaceBookWithEntriesTx(ctx, tx, book.ID, current.Revision, other)
		return err
	}))
	p.want("lorebook imported with new names", false, "!INN-", "MY-WELL", "!WELL-LORE")

	// Only the user brings them back, as their lorebooks say now.
	patch(map[string]any{})
	p.want("brought back", false, "GATE-THREE", "INN-THREE", "(Updated) WELL-LORE")
}

func TestLoreEntryChanges(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	lores := func(gate string) universe.CardData {
		return universe.CardData{Lorebook: []universe.LoreEntry{
			{Key: "gate", Spec: json.RawMessage(gate)},
			{Key: "well", Spec: json.RawMessage(`{"description":"WELL-LORE","match":{"keyword":{"list":["bucket"],"fuzzy":true}}}`)},
			{Key: "wall", Spec: json.RawMessage(`{"description":"WALL-LORE"}`)},
		}}
	}
	card, err := sp.Universes.Create(ctx, universe.CardInput{Name: "World", Data: lores(`{"description":"GATE-LORE"}`)})
	if err != nil {
		t.Fatal(err)
	}
	book, err := sp.Lorebooks.CreateBook(ctx, lorebook.BookInput{Name: "Town"})
	if err != nil {
		t.Fatal(err)
	}
	inn, err := sp.Lorebooks.CreateEntry(ctx, book.ID, lorebook.EntryInput{Key: "inn", Spec: json.RawMessage(`{"description":"INN-LORE"}`)})
	if err != nil {
		t.Fatal(err)
	}
	p := newPromptProbe(t, sp, func(connID string) string {
		created, err := sp.CreateChat(ctx, chat.CreateInput{
			Name: "Changed", UniverseID: card.ID, ConnectionID: connID, LorebookRefs: []string{book.ID},
		}, nil)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := sp.Chat.AppendRow(ctx, created.ID, chat.RowInput{Role: "user", Text: "hello"}); err != nil {
			t.Fatal(err)
		}
		return created.ID
	})
	patch := func(changes map[string]any) error {
		t.Helper()
		settings, err := sp.Chat.GetSettings(ctx, p.chat)
		if err != nil {
			t.Fatal(err)
		}
		_, err = sp.Chat.PatchSettings(ctx, p.chat, settings.Revision, map[string]any{chat.SettingLoreChanges: changes}, nil)
		return err
	}
	change := func(name string, spec map[string]any) map[string]any {
		return map[string]any{"name": name, "book": "universe", "base": map[string]any{"description": "OLD-" + strings.ToUpper(name)}, "spec": spec}
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	p.want("first", true, "GATE-LORE", "WALL-LORE", "INN-LORE", "!WELL-LORE")

	// Values the sent text does not depend on leave the prompt as it is.
	changes := map[string]any{"card:gate": change("gate", map[string]any{"priority": 5})}
	must(patch(changes))
	p.want("priority", false, "GATE-LORE")

	// A changed keyword and a changed text join behind what was sent.
	changes["card:well"] = change("well", map[string]any{"match": map[string]any{"keyword": map[string]any{"list": []string{"hello"}}}})
	changes["card:wall"] = change("wall", map[string]any{"description": "MY-WALL"})
	changes["book:"+inn.ID] = map[string]any{"name": "inn", "book": book.ID, "base": map[string]any{"description": "INN-LORE"}, "spec": map[string]any{"description": "MY-INN"}}
	must(patch(changes))
	p.want("keyword and texts", false, "WELL-LORE", "MY-WALL", "MY-INN")

	// The card itself is as it was, and its later changes still arrive.
	stored, err := sp.Universes.Get(ctx, card.ID)
	must(err)
	if strings.Contains(string(stored.Data.Lorebook[2].Spec), "MY-WALL") {
		t.Fatal("the change reached the card")
	}
	_, err = sp.Universes.Update(ctx, card.ID, stored.Revision, universe.CardInput{Name: stored.Name, CreatedDate: stored.CreatedDate,
		Data: lores(`{"description":"NEW-GATE"}`)})
	must(err)
	p.want("card update", false, "NEW-GATE", "MY-WALL")

	// An exported chat takes its changes along.
	transcript, err := sp.Chat.Export(ctx, p.chat, false, nil)
	must(err)
	imported, _, err := sp.Chat.Import(ctx, transcript, chat.ImportOptions{})
	must(err)
	settings, err := sp.Chat.GetSettings(ctx, imported.ID)
	must(err)
	if got := chat.LoreChanges(settings.Values); len(got) != 4 || got["card:wall"].Spec["description"] != "MY-WALL" {
		t.Fatalf("imported changes = %v", got)
	}

	// A change that no longer fits what the card says now keeps the entry as the
	// chat last had it, and one whose entry the card lost keeps that entry.
	delete(changes, "card:gate")
	changes["card:gate"] = change("gate", map[string]any{"probability_gate": true})
	changes["card:gate"].(map[string]any)["base"] = map[string]any{"description": "OLD-GATE", "probability": 100, "match": map[string]any{"keyword": map[string]any{"list": []string{"hello"}}}}
	changes["card:gone"] = change("gone", map[string]any{"priority": 5})
	must(patch(changes))
	p.want("no fit and gone", true, "OLD-GATE", "OLD-GONE", "MY-WALL", "MY-INN")

	// Its own switch works for it too.
	settings, err = sp.Chat.GetSettings(ctx, p.chat)
	must(err)
	_, err = sp.Chat.PatchSettings(ctx, p.chat, settings.Revision, map[string]any{chat.SettingTogglesLoreEntries: map[string]any{"card:gone": false}}, nil)
	must(err)
	p.want("gone, switched off", true, "!OLD-GONE", "MY-WALL")

	// An entry deleted in the library stays as well; the lorebook and the card
	// themselves cannot go while a chat uses them.
	must(sp.Lorebooks.DeleteEntry(ctx, book.ID, inn.ID, inn.Revision))
	p.want("library entry deleted", false, "MY-INN")
	town, err := sp.Lorebooks.GetBook(ctx, book.ID)
	must(err)
	if err := sp.Lorebooks.DeleteBook(ctx, book.ID, town.Revision); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("delete a lorebook a chat uses: %v, want conflict", err)
	}
	if err := sp.Universes.Delete(ctx, card.ID, stored.Revision+1); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("delete a card a chat uses: %v, want conflict", err)
	}

	for name, bad := range map[string]map[string]any{
		"no fields":     {"card:gate": change("gate", map[string]any{})},
		"enabled":       {"card:gate": change("gate", map[string]any{"enabled": false})},
		"empty text":    {"card:gate": change("gate", map[string]any{"description": nil})},
		"unknown field": {"card:gate": change("gate", map[string]any{"color": "red"})},
		"wrong type":    {"card:gate": change("gate", map[string]any{"priority": "high"})},
		"wrong book":    {"book:x": change("gate", map[string]any{"priority": 1})},
		"no base":       {"card:gate": map[string]any{"name": "gate", "book": "universe", "spec": map[string]any{"priority": 1}}},
		"wrong ref":     {"gate": change("gate", map[string]any{"priority": 1})},
	} {
		if err := patch(bad); !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("%s: err = %v", name, err)
		}
	}
}
