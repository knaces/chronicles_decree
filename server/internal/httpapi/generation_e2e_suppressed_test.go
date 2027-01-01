package httpapi_test

import (
	"encoding/json"
	"net/http"
	"reflect"
	"testing"

	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/universe"
)

// A reply whose output is fully suppressed commits no row, so its self-directed
// commands must never land on an earlier reply.
func TestGenerationE2ESuppressedReplyKeepsPreviousSummary(t *testing.T) {
	f := newE2EFixture(t)
	chatID := f.newChat(t, "Suppressed Preplan")
	f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "u"})
	prev := f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "a", Meta: chat.RowMeta{Phase: "reply"}})
	f.fake.Queue(e2eReply{Events: []e2eEvent{{
		Kind: "text",
		Text: "<preplan>new plan</preplan><db>/db chat turn lastreply=true,owner=universe summary via db</db>",
	}}})
	resp, _ := f.openActionSSE(t, chatID, "send", map[string]any{"text": "next"}, "suppressed-preplan")
	frames := readE2EFrames(t, resp, nil)
	if last := frames[len(frames)-1].Event; last != "job_done" {
		t.Fatalf("last frame = %s, want job_done", last)
	}
	if rows := f.dbRows(t, chatID); len(rows) != 3 {
		t.Fatalf("rows = %+v, want no assistant row for suppressed reply", rows)
	}
	if got := chatRowByID(t, f.sp, chatID, prev.ID); got.Summary != "" || got.Revision != prev.Revision {
		t.Fatalf("previous reply summary/revision = %q/%d, want untouched", got.Summary, got.Revision)
	}
}

func TestGenerationE2ESuppressedPhaseOutputRunsCommands(t *testing.T) {
	f := newE2EFixture(t)
	alice, err := f.sp.Characters.Create(f.ctx, character.SheetInput{Name: "Alice"})
	if err != nil {
		t.Fatalf("create Alice: %v", err)
	}
	bob, err := f.sp.Characters.Create(f.ctx, character.SheetInput{Name: "Bob"})
	if err != nil {
		t.Fatalf("create Bob: %v", err)
	}
	profile, err := f.sp.Profile.Get(f.ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	if _, err := f.sp.Profile.Patch(f.ctx, profile.Revision, map[string]any{
		"prompting.regex.response": []any{map[string]any{
			"id": "tag", "name": "tag", "find": "<tag>(.*?)</tag>", "replace": "",
			"command": "/summary $1", "enabled": true,
			"targets": []any{"to_party_response", "to_party_generation"},
		}},
	}, nil); err != nil {
		t.Fatalf("Profile.Patch regex: %v", err)
	}
	turn := func(name, body string) string { return `<turn character="` + name + `">` + body + `</turn>` }

	for _, tc := range []struct {
		name, mode, universe string
		members              int
		replies              func(command string) []string
		wantRows             int
		wantRun              bool
	}{
		{"individual", "parallel", "off", 1, func(c string) []string { return []string{turn("Alice", c)} }, 2, true},
		{"grouped", "grouped", "off", 2, func(c string) []string { return []string{turn("Alice", c) + turn("Bob", "hi")} }, 3, true},
		{"grouped untagged", "grouped", "off", 2, func(c string) []string { return []string{c} }, 2, true},
		{"universe", "parallel", "grouped", 1, func(c string) []string { return []string{turn("Alice", "hi"), c} }, 3, true},
		{"offstage", "parallel", "off", 1, func(string) []string { return []string{turn("Alice", "OFFSTAGE")} }, 2, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			chatID := f.newChat(t, "Suppressed "+tc.name)
			f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "u"})
			main := f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "m", Meta: chat.RowMeta{Phase: "reply"}})
			members := []map[string]any{
				e2ePartyMember("Alice", alice.ID, false, []string{"probability:1"}),
				e2ePartyMember("Bob", bob.ID, false, []string{"probability:1"}),
			}[:tc.members]
			f.putParty(t, chatID, tc.mode, tc.universe, members)
			for _, text := range tc.replies("<tag>" + main.ID + " noted</tag>") {
				f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: text}}})
			}
			resp, _ := f.openActionSSE(t, chatID, "party", map[string]any{}, "suppressed-"+tc.mode+tc.name)
			frames := readE2EFrames(t, resp, nil)
			if last := frames[len(frames)-1].Event; last != "job_done" {
				t.Fatalf("last frame = %s, want job_done", last)
			}
			if rows := f.dbRows(t, chatID); len(rows) != tc.wantRows {
				t.Fatalf("rows = %+v, want %d", rows, tc.wantRows)
			}
			want := ""
			if tc.wantRun {
				want = "noted"
			}
			if got := chatRowByID(t, f.sp, chatID, main.ID).Summary; got != want {
				t.Fatalf("command summary = %q, want %q", got, want)
			}
			if tc.name == "individual" {
				p, err := f.sp.Party.Get(f.ctx, chatID)
				if err != nil {
					t.Fatalf("Party.Get: %v", err)
				}
				if m := p.Members[0]; m.Present {
					t.Fatalf("suppressed member gained presence: %+v", m)
				}
			}
		})
	}
}

// A regenerate that commits nothing leaves the chat exactly as it was,
// including the reply variants, and re-announces the rows to the stream.
func TestGenerationE2ERegenerateWithoutCommitRestoresReply(t *testing.T) {
	f := newE2EFixture(t)
	chatID := f.newChat(t, "Regenerate Restore")
	send := func(typ string, payload map[string]any, key string) []actionSSEFrame {
		resp, _ := f.openActionSSE(t, chatID, typ, payload, key)
		return readE2EFrames(t, resp, nil)
	}
	f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: "Reply one"}}})
	send("send", map[string]any{"text": "Hi"}, "restore-send")
	regen := map[string]any{"keepThrough": f.dbRows(t, chatID)[0].ID, "stages": []map[string]any{{"stage": "main"}}}
	f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: "Reply two"}}})
	send("regenerate", regen, "restore-regen-ok")
	before := f.dbRows(t, chatID)

	check := func(t *testing.T, frames []actionSSEFrame, terminal string) {
		t.Helper()
		if last := frames[len(frames)-1].Event; last != terminal {
			t.Fatalf("last frame = %s, want %s", last, terminal)
		}
		after := f.dbRows(t, chatID)
		if len(after) != 2 || !reflect.DeepEqual(after[1], before[1]) {
			t.Fatalf("rows = %+v, want restored %+v", after, before)
		}
		commits := e2eCommitRows(t, frames)
		if len(commits) != 1 || commits[0].ID != before[1].ID {
			t.Fatalf("commits = %+v, want restored reply re-announced", commits)
		}
		if row := f.httpState(t, chatID).Rows[1]; len(row.Variants) != 2 || row.VariantIndex != 1 {
			t.Fatalf("restored row = %+v, want both variants", row)
		}
	}

	t.Run("provider error", func(t *testing.T) {
		f.fake.Queue(e2eReply{Status: http.StatusBadRequest})
		check(t, send("regenerate", regen, "restore-fail"), "error")
	})
	t.Run("suppressed output", func(t *testing.T) {
		f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: "<preplan>x</preplan>"}}})
		check(t, send("regenerate", regen, "restore-suppressed"), "job_done")
	})
	t.Run("cancel before first token", func(t *testing.T) {
		gate := f.fake.NewGate()
		t.Cleanup(gate.Close)
		n := f.fake.RequestCount()
		f.fake.Queue(e2eReply{BeforeFirst: gate, Events: []e2eEvent{{Kind: "text", Text: "late"}}})
		resp, _ := f.openActionSSE(t, chatID, "regenerate", regen, "restore-cancel")
		f.fake.WaitRequests(t, n+1)
		f.submitAction(t, chatID, "cancel", map[string]any{}, "restore-cancel-cancel").expect(t, http.StatusAccepted)
		check(t, readE2EFrames(t, resp, nil), "cancelled")
	})
}

// A reaction that only changes a value counts also after a party reply that
// changed one.
func TestReactionWithoutTextKeepsItsValueE2E(t *testing.T) {
	f := newE2EFixture(t)
	card, err := f.sp.Universes.Create(f.ctx, universe.CardInput{Name: "Tracked", Data: universe.CardData{
		Regex: json.RawMessage(`{"response":[{"name":"stat","targets":["to_user_response","to_party_response","to_party_generation"],"find":"\\[(\\w+) (\\d+)\\]","replace":"","command":"/store demo.stats stats $1 set $2"}]}`),
		Extensions: []universe.ExtensionDefinition{{
			UID: "demo.stats", Raw: json.RawMessage(`{"ext_uid":"demo.stats","name":"Demo","namespaces":[{"name":"stats"}],"init":{"stats":{"hp":100,"gold":1}}}`)}}}})
	if err != nil {
		t.Fatal(err)
	}
	f.card = card
	chatID := f.newChat(t, "silent reaction")
	f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "Hi"})
	f.putParty(t, chatID, "parallel", "grouped", []map[string]any{e2ePartyMember("Alice", "", true, []string{"probability:1"})})
	f.queueTexts("Main.", "Ouch. [gold 7]", "[hp 50]")
	if job := f.partyFlowJob(t, chatID, "send", map[string]any{"text": "Scene"}, "k1"); job.State != "done" {
		t.Fatalf("job = %+v", job)
	}
	values, err := f.sp.Extensions.StoreValues(f.ctx, chatID, "")
	if err != nil {
		t.Fatal(err)
	}
	if raw, _ := json.Marshal(values["stats"]); string(raw) != `{"gold":7,"hp":50}` {
		t.Errorf("values = %s", raw)
	}
}
