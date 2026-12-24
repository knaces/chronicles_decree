package httpapi_test

import (
	"net/http"
	"testing"

	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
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
		{"individual", "individual", "off", 1, func(c string) []string { return []string{turn("Alice", c)} }, 2, true},
		{"grouped", "grouped", "off", 2, func(c string) []string { return []string{turn("Alice", c) + turn("Bob", "hi")} }, 3, true},
		{"grouped untagged", "grouped", "off", 2, func(c string) []string { return []string{c} }, 2, true},
		{"universe", "individual", "grouped", 1, func(c string) []string { return []string{turn("Alice", "hi"), c} }, 3, true},
		{"offstage", "individual", "off", 1, func(string) []string { return []string{turn("Alice", "OFFSTAGE")} }, 2, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			chatID := f.newChat(t, "Suppressed "+tc.name)
			f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "u"})
			main := f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "m", Meta: chat.RowMeta{Phase: "reply"}})
			members := []map[string]any{
				e2ePartyMember("Alice", alice.ID, false, []string{"always"}),
				e2ePartyMember("Bob", bob.ID, false, []string{"always"}),
			}[:tc.members]
			roster := f.putParty(t, chatID, tc.mode, tc.universe, members)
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
				if m := p.Members[0]; m.Present || m.LastSpokeTurn != roster.Members[0].LastSpokeTurn {
					t.Fatalf("suppressed member gained presence/last spoke: %+v", m)
				}
			}
		})
	}
}

// A regenerate that commits nothing leaves the chat exactly as it was,
// including the swipe candidates, and re-announces the rows to the stream.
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
		if len(after) != 2 || after[1] != before[1] {
			t.Fatalf("rows = %+v, want restored %+v", after, before)
		}
		commits := e2eCommitRows(t, frames)
		if len(commits) != 1 || commits[0].ID != before[1].ID {
			t.Fatalf("commits = %+v, want restored reply re-announced", commits)
		}
		stages := f.httpState(t, chatID).Stages
		if len(stages) != 1 || stages[0].RowID != before[1].ID || len(stages[0].Candidates) != 2 || stages[0].Selected != 1 {
			t.Fatalf("stages = %+v, want both candidates bound to the restored row", stages)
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
