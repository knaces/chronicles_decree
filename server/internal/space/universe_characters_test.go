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
		files, err := sp.Media.ExportAssets(ctx, "universe", owner)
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

	var book chat.ChatLorebook
	p := newPromptProbe(t, sp, func(connID string) string {
		created, err := sp.CreateChat(ctx, chat.CreateInput{Name: "Lore", UniverseID: card.ID, ConnectionID: connID}, nil)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := sp.Chat.AppendRow(ctx, created.ID, chat.RowInput{Role: "user", Text: "hello"}); err != nil {
			t.Fatal(err)
		}
		if book, err = sp.Chat.CreateLorebook(ctx, created.ID, "Places"); err != nil {
			t.Fatal(err)
		}
		if _, err := sp.Chat.CreateLorebookEntry(ctx, created.ID, book.ID, chat.LorebookEntryInput{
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
	set(p.chat, map[string]any{"universe": true, book.ID: false})
	p.want("chat book off", true, "WORLD-LORE", "!CHAT-LORE")

	// An imported chat gets new book ids and keeps its choices, but the file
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
	books, err := sp.Chat.ListLorebooks(ctx, imported.ID)
	if err != nil || len(books) != 1 {
		t.Fatalf("imported books = %+v, %v", books, err)
	}
	settings, err := sp.Chat.GetSettings(ctx, imported.ID)
	if err != nil || books[0].ID == book.ID || !chat.LorebookOff(settings.Values, books[0].ID) {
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
