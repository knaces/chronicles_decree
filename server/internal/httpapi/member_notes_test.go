package httpapi_test

import (
	"encoding/json"
	"maps"
	"net/http"
	"slices"
	"strings"
	"testing"

	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/lore"
)

// memberNote adds a note about a character the way the interface does, and
// returns its entry.
func (w *walk) memberNote(characterID, text string, surfaces ...string) httpapi.ChatLorebookEntry {
	w.t.Helper()
	w.addNote(characterID, text)
	if len(surfaces) > 0 {
		w.changeNote(text, map[string]any{"surfaces": surfaces})
	}
	return w.entry(text)
}

func (w *walk) addNote(characterID, text string) {
	w.t.Helper()
	w.h.jsonReq(w.t, w.client, http.MethodPost, "/chats/"+w.chatID+"/starred", map[string]any{
		"title": text, "text": text, "book_scope": "chat", "character_id": characterID,
	}).expect(w.t, http.StatusOK)
}

// changeNote saves these settings over the ones a note has.
func (w *walk) changeNote(key string, change map[string]any) {
	w.t.Helper()
	entry := w.entry(key)
	var spec map[string]any
	if err := json.Unmarshal(entry.Spec, &spec); err != nil {
		w.t.Fatal(err)
	}
	maps.Copy(spec, change)
	w.h.jsonReq(w.t, w.client, http.MethodPut, "/chats/"+w.chatID+"/lorebook/entries/"+entry.ID, map[string]any{
		"expected_revision": entry.Revision, "key": entry.Key, "position": entry.Position, "spec": spec, "character_id": entry.CharacterID,
	}).expect(w.t, http.StatusOK)
}

func (w *walk) entry(key string) httpapi.ChatLorebookEntry {
	w.t.Helper()
	resp := w.h.jsonReq(w.t, w.client, http.MethodGet, "/chats/"+w.chatID+"/lorebook", nil)
	resp.expect(w.t, http.StatusOK)
	var book httpapi.ChatLorebookResponse
	resp.decode(w.t, &book)
	for _, e := range book.Entries {
		if e.Key == key {
			return e
		}
	}
	w.t.Fatalf("no entry %q in %+v", key, book.Entries)
	return httpapi.ChatLorebookEntry{}
}

// sheetIDs are the library ids of Mira and Tom.
func (w *walk) sheetIDs() (ids []string) {
	w.t.Helper()
	for _, m := range w.party().Members {
		ids = append(ids, m.CharacterID)
	}
	return ids
}

func (w *walk) party() httpapi.Party {
	w.t.Helper()
	resp := w.h.jsonReq(w.t, w.client, http.MethodGet, "/chats/"+w.chatID+"/party", nil)
	resp.expect(w.t, http.StatusOK)
	var p httpapi.PartyResponse
	resp.decode(w.t, &p)
	return p.Party
}

func (w *walk) secrets() {
	w.t.Helper()
	mira := w.sheetIDs()[0]
	sheet, err := w.sp.Characters.Get(w.ctx, mira)
	if err != nil {
		w.t.Fatal(err)
	}
	sheet.Data.Entries = []character.LoreEntry{
		{Key: "open", Spec: walkLore("OWN-OPEN", nil)},
		{Key: "secret", Position: 1, Spec: walkLore("OWN-SECRET", func(s *lore.Spec) { s.Surfaces = []string{lore.SurfaceSelf} })},
	}
	if _, err := w.sp.Characters.Update(w.ctx, sheet.ID, sheet.Revision, character.SheetInput{Name: sheet.Name, Data: sheet.Data}); err != nil {
		w.t.Fatal(err)
	}
	w.memberNote(mira, "NOTE-OPEN")
	w.memberNote(mira, "NOTE-SECRET", lore.SurfaceSelf)
}

// only checks that the open entries are in every request and the secret ones in
// the requests with these numbers alone.
func only(t *testing.T, what string, sent []string, knows ...int) {
	t.Helper()
	for i, prompt := range sent {
		for _, part := range []string{"OWN-SECRET", "NOTE-SECRET"} {
			if got, want := strings.Contains(prompt, part), slices.Contains(knows, i); got != want {
				t.Errorf("%s, request %d: %s = %v, want %v\n%s", what, i, part, got, want, prompt)
			}
		}
		for _, part := range []string{"DESC-Mira", "DESC-Tom", "OWN-OPEN", "NOTE-OPEN"} {
			if !strings.Contains(prompt, part) {
				t.Errorf("%s, request %d lacks %s", what, i, part)
			}
		}
	}
}

// What only one member may know is in the request that writes this member's
// reply and in no other, also when the prompts grow from turn to turn.
func TestSecretOfAMemberStaysInItsOwnRequest(t *testing.T) {
	for _, tc := range []struct {
		mode, reaction string
		replies        []string
		knows          []int
	}{
		{"parallel", "grouped", []string{"Main.", "Mira.", "Tom.", "World."}, []int{1}},
		{"sequential", "individual", []string{"Main.", "Mira.", "Tom.", "World to Mira.", "World to Tom."}, []int{1}},
		{"grouped", "user", []string{"Main.", `<turn character="Mira">Mira.</turn><turn character="Tom">Tom.</turn>`}, nil},
	} {
		t.Run(tc.mode+" "+tc.reaction, func(t *testing.T) {
			w := newWalk(t, tc.mode, tc.reaction)
			w.secrets()
			for _, text := range []string{"Hello.", "On.", "Further."} {
				only(t, text, w.act("send", map[string]any{"text": text}, tc.replies...), tc.knows...)
			}
			only(t, "regenerate", w.regenerate(tc.replies...), tc.knows...)
			only(t, "continue", w.act("continue", map[string]any{}, tc.replies...), tc.knows...)
			only(t, "draft", w.act("draft", map[string]any{"text": "I look at Mira"}, "I look."))
			only(t, "Mira asked", w.act("party", map[string]any{"member_ids": []string{w.members[0]}}, "Mira again."), 0)
			only(t, "Tom asked", w.act("party", map[string]any{"member_ids": []string{w.members[1]}}, "Tom again."))
		})
	}
}

// A description that names who gets it is in those requests alone.
func TestDescriptionKeepsTheSurfacesItNames(t *testing.T) {
	for _, tc := range []struct {
		surface, mode string
		replies       []string
		knows         []int
	}{
		{"user", "parallel", []string{"Main.", "Mira.", "Tom.", "World."}, []int{0}},
		{"party", "parallel", []string{"Main.", "Mira.", "Tom.", "World."}, []int{1, 2}},
		{"universe", "parallel", []string{"Main.", "Mira.", "Tom.", "World."}, []int{3}},
		{lore.SurfaceSelf, "parallel", []string{"Main.", "Mira.", "Tom.", "World."}, []int{2}},
		{lore.SurfaceSelf, "grouped", []string{"Main.", `<turn character="Mira">Mira.</turn><turn character="Tom">Tom.</turn>`, "World."}, nil},
	} {
		t.Run(tc.surface+" "+tc.mode, func(t *testing.T) {
			w := newWalk(t, tc.mode, "grouped")
			sheet, err := w.sp.Characters.Get(w.ctx, w.sheetIDs()[1])
			if err != nil {
				t.Fatal(err)
			}
			sheet.Data.Description.Surfaces = []string{tc.surface}
			if _, err := w.sp.Characters.Update(w.ctx, sheet.ID, sheet.Revision, character.SheetInput{Name: sheet.Name, Data: sheet.Data}); err != nil {
				t.Fatal(err)
			}
			for _, text := range []string{"Hello.", "On.", "Further."} {
				for i, prompt := range w.act("send", map[string]any{"text": text}, tc.replies...) {
					if !strings.Contains(prompt, "DESC-Mira") {
						t.Errorf("%s, request %d lacks the description of Mira", text, i)
					}
					if got, want := strings.Contains(prompt, "DESC-Tom"), slices.Contains(tc.knows, i); got != want {
						t.Errorf("%s, request %d: description of Tom = %v, want %v\n%s", text, i, got, want, prompt)
					}
				}
			}
		})
	}
}

// The model that rewords a reply and the one that writes the prompt of a
// picture get no secret either.
func TestSecretOfAMemberIsNotRewordedOrDrawn(t *testing.T) {
	f := newPictureFixture(t, map[string]any{})
	f.useRewording(t, false)
	w := newWalkOn(t, f, "parallel", "user")
	w.secrets()
	w.act("send", map[string]any{"text": "Hello."}, "Main.", "Mira.", "Tom.")
	from := f.fake.RequestCount()
	f.queueTexts("Other.", "A harbor.")
	f.command(t, w.chatID, "/reword").expect(t, http.StatusOK)
	f.waitReply(t, w.chatID, func(r chat.Row) bool { return len(r.Variants) == 2 })
	f.command(t, w.chatID, "/image scene").expect(t, http.StatusOK)
	f.readyImages(t, w.chatID, 1)
	if n := f.fake.RequestCount() - from; n != 2 {
		t.Fatalf("requests = %d, want one to reword and one for the picture", n)
	}
	for i := from; i < f.fake.RequestCount(); i++ {
		if text := requestText(f.fake.RequestAt(i)); strings.Contains(text, "SECRET") {
			t.Errorf("request %d has a secret:\n%s", i-from, text)
		}
	}
}

// Notes about a member rest while it is away and count again once it is back.
func TestNotesOfAMemberRestWhileItIsAway(t *testing.T) {
	w := newWalk(t, "parallel", "user")
	w.secrets()
	party := w.party()
	// A note that stays in the sent text once it came up, and one switched off.
	w.memberNote(party.Members[0].CharacterID, "NOTE-PLAIN")
	w.changeNote("NOTE-PLAIN", map[string]any{
		"transient": false, "on_turn_count": 0, "match": map[string]any{"match_turns": 1, "keyword": map[string]any{"list": []string{"Hello"}}},
	})
	w.memberNote(party.Members[0].CharacterID, "NOTE-OFF")
	w.changeNote("NOTE-OFF", map[string]any{"enabled": false})
	has := func(prompt string) bool {
		return strings.Contains(prompt, "NOTE-OPEN") && strings.Contains(prompt, "NOTE-PLAIN")
	}
	if sent := w.act("send", map[string]any{"text": "Hello."}, "Main.", "Mira.", "Tom."); !has(sent[0]) {
		t.Fatal("the note is missing while Mira is here")
	}
	if sent := w.act("send", map[string]any{"text": "Still here."}, "Main.", "Mira.", "Tom."); !has(sent[0]) {
		t.Fatalf("the sent text did not keep the note:\n%s", sent[0])
	}
	member := func(name, id string) map[string]any { return e2ePartyMember(name, id, true, []string{"probability:1"}) }
	mira, tom := party.Members[0].CharacterID, party.Members[1].CharacterID
	w.putParty(t, w.chatID, "parallel", "user", []map[string]any{member("Tom", tom)})
	for i, prompt := range w.act("send", map[string]any{"text": "On."}, "Main.", "Tom.") {
		if strings.Contains(prompt, "NOTE-") || strings.Contains(prompt, "OWN-") {
			t.Errorf("request %d has a note about a member that left:\n%s", i, prompt)
		}
	}
	if e := w.entry("NOTE-OPEN"); e.CharacterID != mira {
		t.Errorf("entry = %+v, want it kept for Mira", e)
	}
	w.putParty(t, w.chatID, "parallel", "user", []map[string]any{member("Tom", tom), member("Mira", mira)})
	back := w.act("send", map[string]any{"text": "Further."}, "Main.", "Tom.", "Mira.")
	only(t, "back", back, 2)
	if strings.Contains(back[0], "NOTE-OFF") {
		t.Errorf("a note that was off came back on:\n%s", back[0])
	}
}

// A note about a member belongs to the chat: the character in the library stays
// as it is, another chat with it has no such note, and a copy or a branch of the
// chat takes the note along.
func TestNotesOfAMemberBelongToTheChat(t *testing.T) {
	w := newWalk(t, "parallel", "user")
	mira := w.sheetIDs()[0]
	read := func(path string) string {
		resp := w.h.jsonReq(t, w.client, http.MethodGet, path, nil)
		resp.expect(t, http.StatusOK)
		return string(resp.Body)
	}
	sheet, export := "/characters/"+mira, "/bundles/export/character/"+mira
	before, exported := read(sheet), read(export)
	w.memberNote(mira, "NOTE-OPEN")
	w.changeNote("NOTE-OPEN", map[string]any{"description": "NOTE-EDITED"})
	if after := read(sheet); after != before {
		t.Errorf("the character changed:\n%s\n%s", before, after)
	}
	if strings.Contains(read(export), "NOTE-") || !strings.Contains(exported, "DESC-Mira") {
		t.Error("the file of the character has the note")
	}
	w.act("send", map[string]any{"text": "Hello."}, "Main.", "Mira.", "Tom.")
	rows := w.dbRows(t, w.chatID)
	branch, err := w.sp.Chat.Branch(w.ctx, w.chatID, rows[len(rows)-1].ID, "copy")
	if err != nil {
		t.Fatal(err)
	}
	original := w.chatID
	w.chatID = branch.ID
	if e := w.entry("NOTE-OPEN"); e.CharacterID != mira || !strings.Contains(string(e.Spec), "NOTE-EDITED") {
		t.Errorf("the branch has %+v", e)
	}
	w.changeNote("NOTE-OPEN", map[string]any{"description": "NOTE-BRANCH"})
	w.chatID = original
	if e := w.entry("NOTE-OPEN"); !strings.Contains(string(e.Spec), "NOTE-EDITED") {
		t.Errorf("a change in the branch reached the chat: %+v", e)
	}
	resp := w.h.jsonReq(t, w.client, http.MethodPost, "/chats", map[string]any{
		"name": "other", "universe_id": w.card.ID, "scenario": "start", "connection_id": w.conn.ID, "promptbook_refs": []string{},
	})
	resp.expect(t, http.StatusOK)
	var created httpapi.ChatResponse
	resp.decode(t, &created)
	other := created.Chat.ID
	w.putParty(t, other, "parallel", "user", []map[string]any{e2ePartyMember("Mira", mira, true, []string{"probability:1"})})
	if book := read("/chats/"+other+"/lorebook") + read("/chats/"+other+"/starred"); strings.Contains(book, "NOTE-") {
		t.Errorf("another chat has the note:\n%s", book)
	}
}

// A chat changes, switches off, stars and removes an entry of a character's
// lorebook like one of its universe, and the character stays as it is.
func TestCharacterLoreIsChangeableForOneChat(t *testing.T) {
	w := newWalk(t, "parallel", "user")
	w.secrets()
	mira := w.sheetIDs()[0]
	before, err := w.sp.Characters.Get(w.ctx, mira)
	if err != nil {
		t.Fatal(err)
	}
	ref := "character:" + mira + ":" + before.Data.Entries[0].Ident()
	n := 0
	sent := func() string {
		n++
		return w.act("send", map[string]any{"text": strings.Repeat("Again. ", n)}, "Main.", "Mira.", "Tom.")[0]
	}
	change := func(more map[string]any) map[string]any {
		c := map[string]any{"name": "open", "book": mira, "base": map[string]any{"description": "OWN-OPEN"}}
		for k, v := range more {
			c[k] = v
		}
		return map[string]any{chat.SettingLoreChanges: map[string]any{ref: c}}
	}
	if !strings.Contains(sent(), "OWN-OPEN") {
		t.Fatal("the entry is missing")
	}
	w.patchSettings(t, w.chatID, change(map[string]any{"spec": map[string]any{"description": "MY-OPEN"}}))
	if p := sent(); !strings.Contains(p, "MY-OPEN") {
		t.Errorf("the change is missing:\n%s", p)
	}
	w.h.jsonReq(t, w.client, http.MethodPost, "/chats/"+w.chatID+"/starred", map[string]any{
		"entry_id": before.Data.Entries[0].Ident(), "lorebook_id": mira, "book_scope": "character",
	}).expect(t, http.StatusOK)
	resp := w.h.jsonReq(t, w.client, http.MethodGet, "/chats/"+w.chatID+"/starred", nil)
	var stars httpapi.StarredListResponse
	resp.decode(t, &stars)
	if len(stars.Notes) != 3 || stars.Notes[2].Missing {
		t.Errorf("stars = %+v", stars.Notes)
	}
	w.patchSettings(t, w.chatID, map[string]any{"toggles.lore_entries": map[string]any{ref: false}})
	if p := sent(); strings.Contains(p, "-OPEN\n") && strings.Contains(p, "MY-OPEN") {
		t.Errorf("switched off, but there:\n%s", p)
	}
	w.patchSettings(t, w.chatID, map[string]any{"toggles.lore_entries": map[string]any{}})
	w.patchSettings(t, w.chatID, change(map[string]any{"removed": true}))
	if p := sent(); strings.Contains(p, "OWN-OPEN") || strings.Contains(p, "MY-OPEN") {
		t.Errorf("removed, but there:\n%s", p)
	}
	after, err := w.sp.Characters.Get(w.ctx, mira)
	if err != nil || after.Revision != before.Revision {
		t.Errorf("the character changed: %+v, %v", after, err)
	}
}

// New notes stand in the order they were made, after other lore, join every
// turn, and keep the spaces and blank lines of a table.
func TestNewNotesKeepTheirOrderAndSpaces(t *testing.T) {
	w := newWalk(t, "parallel", "user")
	table := "Day  | Who   | Where\n-----|-------|------\n  1  | Mira  | harbor\n\n  2  | Tom   | inn"
	first, second := w.memberNote("", "NOTE-FIRST"), w.memberNote("", table)
	for i, e := range []httpapi.ChatLorebookEntry{first, second} {
		var spec lore.Spec
		if err := json.Unmarshal(e.Spec, &spec); err != nil {
			t.Fatal(err)
		}
		if *spec.Priority != 2000+100*i || *spec.OnTurnCount != 1 || !*spec.IgnoreBudget || !*spec.Transient {
			t.Errorf("note %d = %s", i, e.Spec)
		}
	}
	p := w.act("send", map[string]any{"text": "Under the moon."}, "Main.", "Mira.", "Tom.")[0]
	last := -1
	for _, part := range []string{"LORE-MOON", "NOTE-FIRST", table} {
		at := strings.Index(p, part)
		if at <= last {
			t.Fatalf("%q is missing or out of order:\n%s", part, p)
		}
		last = at
	}
}
