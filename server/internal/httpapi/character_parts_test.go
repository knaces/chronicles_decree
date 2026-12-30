package httpapi_test

import (
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/catalog"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/party"
)

// conditionPair imports the example with two characters of the same storage.
func (f *e2eFixture) conditionPair(t *testing.T) []map[string]any {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "defaults", "character-condition.jsonc"))
	if err != nil {
		t.Fatal(err)
	}
	b, err := bundle.DecodeFile(raw)
	if err != nil {
		t.Fatal(err)
	}
	res, err := f.sp.Catalog.ImportBundle(f.ctx, b, library.ModeSkip, catalog.Source{})
	if err != nil || res.Tally.Added != 2 {
		t.Fatalf("import = %+v, %v", res, err)
	}
	return []map[string]any{
		e2ePartyMember("Mira Vale", res.Results[0].ID, true, []string{"probability:1"}),
		e2ePartyMember("Tomas Reed", res.Results[1].ID, true, []string{"probability:1"}),
	}
}

// conditions are the stored values of the pair, by owner.
func (f *e2eFixture) conditions(t *testing.T, chatID string) string {
	t.Helper()
	resp := f.h.jsonReq(t, f.client, http.MethodGet, "/chats/"+chatID+"/extensions", nil)
	resp.expect(t, http.StatusOK)
	var out httpapi.ChatExtensionsResponse
	resp.decode(t, &out)
	var lines []string
	for _, owner := range out.Owners {
		for _, rec := range out.Records {
			if rec.ExtUID == owner.ExtUID {
				lines = append(lines, owner.Name+" "+string(rec.Value))
			}
		}
	}
	return strings.Join(lines, "; ")
}

// Two characters with the same instructions, rules and storage stay apart, with
// a call for each and with one call for both.
func TestCharactersKeepTheirOwnValues(t *testing.T) {
	const start = `Mira Vale {"mood":"calm","stamina":10}; Tomas Reed {"mood":"calm","stamina":10}`
	const played = `Mira Vale {"mood":"angry","stamina":6}; Tomas Reed {"mood":"proud","stamina":9}`
	for _, mode := range []string{"parallel", "grouped"} {
		t.Run(mode, func(t *testing.T) {
			f := newE2EFixture(t)
			chatID := f.newChat(t, mode)
			members := f.conditionPair(t)
			f.putParty(t, chatID, mode, "grouped", members)
			if got := f.conditions(t, chatID); got != start {
				t.Fatalf("start = %s", got)
			}
			before := f.fake.RequestCount()
			// Tomas's mood tag in the story and in Mira's words is not his own.
			f.queueTexts("They climb.\n[Mira Vale: stamina -3]\n[Tomas Reed: mood lost]")
			if mode == "parallel" {
				f.queueTexts("Enough.\n[Mira Vale: mood angry]\n[Tomas Reed: mood lost]", "Ha!\n[Tomas Reed: mood proud]")
			} else {
				f.queueTexts("<turn character=\"Mira Vale\">Enough.\n[Mira Vale: mood angry]\n[Tomas Reed: mood lost]</turn>\n<turn character=\"Tomas Reed\">Ha!\n[Tomas Reed: mood proud]</turn>")
			}
			f.queueTexts("Stones fall.\n[Tomas Reed: stamina -1]\n[Mira Vale: stamina -1]")
			f.partyFlowJob(t, chatID, "send", map[string]any{"text": "Go"}, "send")
			if got := f.conditions(t, chatID); got != played {
				t.Errorf("played = %s\nrows %q", got, rowTexts(f.dbRows(t, chatID)))
			}
			want := []string{"Go", "They climb.\n\n[Tomas Reed: mood lost]", "Enough.\n\n[Tomas Reed: mood lost]", "Ha!", "Stones fall."}
			if got := rowTexts(f.dbRows(t, chatID)); strings.Join(got, "|") != strings.Join(want, "|") {
				t.Errorf("rows = %q", got)
			}
			for i := before; i < f.fake.RequestCount(); i++ {
				text := f.messages(i)
				mira, tomas := strings.Contains(text, "Mira Vale feels"), strings.Contains(text, "Tomas Reed feels")
				wantBoth := mode == "grouped" || i == before || i == f.fake.RequestCount()-1
				if wantBoth && (!mira || !tomas) || !wantBoth && mira == tomas {
					t.Errorf("request %d: Mira %v, Tomas %v", i-before, mira, tomas)
				}
			}
			if text := f.messages(before + 1); !strings.Contains(text, "Mira Vale feels calm and has 7 of 10") {
				t.Errorf("Mira's own values are not in the prompt:\n%s", text)
			}

			f.putParty(t, chatID, mode, "grouped", members[1:])
			if got := f.conditions(t, chatID); got != strings.Split(played, "; ")[1] {
				t.Errorf("without Mira = %s", got)
			}
			f.putParty(t, chatID, mode, "grouped", members)
			if got := f.conditions(t, chatID); got != played {
				t.Errorf("Mira is back = %s", got)
			}

			command := func(text string, status int) {
				t.Helper()
				f.h.jsonReq(t, f.client, http.MethodPost, "/chats/"+chatID+"/commands", map[string]any{"text": text}).expect(t, status)
			}
			// A value the story removed stays away when the party only changes.
			command(`/store "example.condition@Tomas Reed" condition now delete`, http.StatusOK)
			muted := maps.Clone(members[0])
			muted["enabled"] = false
			f.putParty(t, chatID, mode, "grouped", []map[string]any{muted, members[1]})
			if got := f.conditions(t, chatID); got != strings.Split(played, "; ")[0] {
				t.Errorf("after muting Mira = %s", got)
			}
			f.putParty(t, chatID, mode, "grouped", members)
			command(`/store "example.condition@Tomas Reed" condition now set {"mood":"proud","stamina":9}`, http.StatusOK)
			command(`/condition now add {"stamina": -1}`, http.StatusBadRequest)
			command(`/store "example.condition@Tomas Reed" condition now add {"stamina": -4}`, http.StatusOK)
			if got := f.conditions(t, chatID); !strings.Contains(got, `"proud","stamina":5`) || !strings.Contains(got, `"angry","stamina":6`) {
				t.Errorf("by name = %s", got)
			}
		})
	}
}

// Rules of several characters on one message: whoever wrote it first, then the
// others in party order, or by their last turn where everyone takes turns.
func TestCharacterRuleOrder(t *testing.T) {
	f := newE2EFixture(t)
	mark := func(name string) string {
		t.Helper()
		sheet, err := f.sp.Characters.Create(f.ctx, character.SheetInput{Name: name, Data: character.SheetData{
			Regex: json.RawMessage(`{"response":[{"id":"mark","name":"mark","scope":"general","targets":["to_user_response","to_party_response"],"find":"$","replace":" {{self}}","capture_once":true}]}`),
		}})
		if err != nil {
			t.Fatal(err)
		}
		return sheet.ID
	}
	var members []map[string]any
	sheets := map[string]string{}
	for _, name := range []string{"Ann", "Ben", "Cid"} {
		sheets[name] = mark(name)
		members = append(members, e2ePartyMember(name, sheets[name], true, []string{"probability:0"}))
	}
	last := func(chatID string) string {
		rows := f.dbRows(t, chatID)
		return rows[len(rows)-1].Text
	}
	ids := map[string]string{}
	put := func(chatID string) {
		for _, m := range f.putParty(t, chatID, "parallel", "off", members).Members {
			ids[m.Name] = m.ID
		}
	}
	ask := func(chatID, name, want string) {
		t.Helper()
		f.queueTexts("x")
		f.partyFlowJob(t, chatID, "party", askPayload(ids[name]), fmt.Sprint(name, want, len(f.dbRows(t, chatID))))
		if got := last(chatID); got != want {
			t.Errorf("%s speaks: %q, want %q", name, got, want)
		}
	}
	story := f.newChat(t, "Story")
	put(story)
	f.queueTexts("x")
	f.partyFlowJob(t, story, "send", map[string]any{"text": "Go"}, "story")
	if got := last(story); got != "x Ann Ben Cid" {
		t.Errorf("story = %q", got)
	}
	ask(story, "Cid", "x Cid Ann Ben")
	ask(story, "Ben", "x Ben Ann Cid")

	turns, _ := f.newPartyChat(t, "Turns", "")
	put(turns)
	f.patchSettings(t, turns, map[string]any{party.SettingChatVariety: 0})
	f.partyFlowJob(t, turns, "send", map[string]any{"text": "Go"}, "turns")
	ask(turns, "Cid", "x Cid Ann Ben")
	ask(turns, "Ann", "x Ann Ben Cid")
	ask(turns, "Ben", "x Ben Cid Ann")

	// Ann waited less than Cid, but the user names her.
	f.partyFlowJob(t, turns, "send", map[string]any{"text": "Ann? Ann!"}, "named")
	ask(turns, "Ben", "x Ben Ann Cid")

	// With chance in it, the order is that of the next speaker, and a new version
	// of the reply has it again.
	f.patchSettings(t, turns, map[string]any{party.SettingChatVariety: 5, party.SettingChatMentions: 0})
	for i := range 6 {
		want := "x Ben"
		for _, one := range f.nextSpeaker(t, turns, nil).Line {
			for name, id := range ids {
				if id == one.MemberID && name != "Ben" {
					want += " " + name
				}
			}
		}
		ask(turns, "Ben", want)
		stored := f.dbRows(t, turns)
		f.queueTexts("y")
		f.partyFlowJob(t, turns, "regenerate", map[string]any{"row_id": stored[len(stored)-1].ID}, fmt.Sprintf("again-%d", i))
		if got := last(turns); got != "y"+want[1:] {
			t.Errorf("new version = %q, want the order of %q", got, want)
		}
	}
	f.patchSettings(t, turns, map[string]any{party.SettingChatVariety: 0})

	f.patchSettings(t, turns, map[string]any{chat.SettingRegexDisabled: []string{sheets["Cid"] + "/mark"}})
	ask(turns, "Ann", "x Ann Ben")
}
