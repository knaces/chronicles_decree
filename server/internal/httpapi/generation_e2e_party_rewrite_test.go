package httpapi_test

import (
	"net/http"
	"reflect"
	"strings"
	"testing"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/httpapi"
)

func rowTexts(rows []chat.Row) []string {
	out := make([]string, len(rows))
	for i, row := range rows {
		out[i] = row.Text
	}
	return out
}

func (f *e2eFixture) queueTexts(texts ...string) {
	for _, text := range texts {
		f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: text}}})
	}
}

// partyTurn is a turn of a main reply, Alice, Bob, and the universe, in a party
// where only the names in on answer by themselves.
func (f *e2eFixture) partyTurn(t *testing.T, name string, on ...string) (chatID string, ids []string, rows []chat.Row) {
	t.Helper()
	chatID = f.newChat(t, name)
	members := make([]map[string]any, 0, 2)
	for _, n := range []string{"Alice", "Bob"} {
		m := e2ePartyMember(n, "", false, []string{"probability:1"})
		m["enabled"] = strings.Contains(strings.Join(on, ","), n)
		members = append(members, m)
	}
	for _, m := range f.putParty(t, chatID, "parallel", "user", members).Members {
		ids = append(ids, m.ID)
	}
	f.appendRow(t, chatID, chatRow("user", "Scene"))
	f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "Main one", Meta: chat.RowMeta{Phase: "reply"}})
	for i, text := range []string{"Alice one", "Bob one"} {
		f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Author: strings.Fields(text)[0], Text: text, Origin: "party",
			MemberID: ids[i], Meta: chat.RowMeta{Phase: "party"}})
	}
	f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "World one", Origin: "universe", Meta: chat.RowMeta{Phase: "universe"}})
	return chatID, ids, f.dbRows(t, chatID)
}

// A new version of one member's reply is written into its row; the rest of the
// turn stays, whatever the member's switches say.
func TestGenerationE2ERewritePartyReply(t *testing.T) {
	f := newE2EFixture(t)
	chatID, ids, before := f.partyTurn(t, "Rewrite")
	bob := before[3]
	payload := map[string]any{"row_id": bob.ID}

	run := func(t *testing.T, key string) []actionSSEFrame {
		t.Helper()
		resp, _ := f.openActionSSE(t, chatID, "regenerate", payload, key)
		return readE2EFrames(t, resp, nil)
	}
	unchanged := func(t *testing.T, want chat.Row) {
		t.Helper()
		rows := f.dbRows(t, chatID)
		if len(rows) != len(before) || !reflect.DeepEqual(rows[3], want) {
			t.Fatalf("rows = %+v, want the reply as it was", rows)
		}
		if len(f.sp.Chat.Stages(chatID)) != 0 {
			t.Fatal("a reservation is left")
		}
	}

	t.Run("adds a version in place", func(t *testing.T) {
		f.queueTexts("Bob two")
		frames := run(t, "rewrite-1")
		start := e2eFrameData[generation.StartPayload](t, frames[e2eFindEvent(t, frames, "start")])
		if start.RewriteRowID != bob.ID || len(start.Stages) != 1 || start.Stages[0].Position != bob.Position {
			t.Fatalf("start = %+v", start)
		}
		if snap := e2eTerminalSnapshot(t, f, start.JobID); snap.RewriteRowID != bob.ID {
			t.Fatalf("snapshot = %+v", snap)
		}
		commits := e2eCommitRows(t, frames)
		if len(commits) != 1 || commits[0].ID != bob.ID || commits[0].Text != "Bob two" {
			t.Fatalf("commits = %+v", commits)
		}
		rows := f.dbRows(t, chatID)
		got := rows[3]
		if want := []string{"Scene", "Main one", "Alice one", "Bob two", "World one"}; !reflect.DeepEqual(rowTexts(rows), want) {
			t.Fatalf("rows = %q, want %q", rowTexts(rows), want)
		}
		if got.ID != bob.ID || got.VariantIndex != 1 || !reflect.DeepEqual(got.Variants, []string{"Bob one", "Bob two"}) ||
			got.Meta.Asked || got.Meta.JobID != start.JobID {
			t.Fatalf("row = %+v", got)
		}
		text := f.fake.LastRequest().AllMessageText()
		for _, want := range []string{"Scene", "Main one", "Alice one"} {
			if strings.Count(text, want) != 1 {
				t.Fatalf("the prompt should hold %q once:\n%s", want, text)
			}
		}
		if strings.Contains(text, "Bob one") || strings.Contains(text, "World one") || strings.Contains(text, "OFFSTAGE") {
			t.Fatalf("the prompt shows the old version, a later reply, or a way out:\n%s", text)
		}
		party, err := f.sp.Party.Get(f.ctx, chatID)
		if err != nil {
			t.Fatal(err)
		}
		if party.Members[1].Enabled {
			t.Fatal("a new version changed a switch")
		}
	})

	t.Run("silence and failure leave the reply", func(t *testing.T) {
		want := f.dbRows(t, chatID)[3]
		f.queueTexts("OFFSTAGE")
		run(t, "rewrite-silent")
		var action httpapi.ActionResponse
		f.submitAction(t, chatID, "regenerate", payload, "rewrite-silent").decode(t, &action)
		if !reflect.DeepEqual(action.Outcome["silent"], []any{ids[1]}) || action.Outcome["row_id"] != bob.ID {
			t.Fatalf("outcome = %+v", action.Outcome)
		}
		unchanged(t, want)
		f.fake.Queue(e2eReply{Status: http.StatusBadRequest})
		run(t, "rewrite-fail")
		unchanged(t, want)
	})

	t.Run("stop keeps the written part", func(t *testing.T) {
		hold := f.fake.NewGate()
		f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: "Bob thr"}, {Kind: "text", Text: "ee"}}, AfterEvent: 1, AfterGate: hold})
		resp, _ := f.openActionSSE(t, chatID, "regenerate", payload, "rewrite-stop")
		stopped := false
		frames := readE2EFrames(t, resp, func(fr actionSSEFrame) {
			if fr.Event == "delta" && !stopped {
				stopped = true
				f.submitAction(t, chatID, "cancel", map[string]any{}, "rewrite-stop-cancel").expect(t, http.StatusAccepted)
			}
		})
		hold.Close()
		if frames[len(frames)-1].Event != "cancelled" {
			t.Fatalf("last frame = %+v", frames[len(frames)-1])
		}
		if got := f.dbRows(t, chatID)[3]; got.Text != "Bob thr" || len(got.Variants) != 3 {
			t.Fatalf("row = %+v", got)
		}
	})

	t.Run("refused targets", func(t *testing.T) {
		f.submitAction(t, chatID, "regenerate", map[string]any{"row_id": bob.ID, "keepThrough": before[0].ID}, "rewrite-both").
			expect(t, http.StatusBadRequest)
		refused := func(key, rowID string) {
			t.Helper()
			resp, _ := f.openActionSSE(t, chatID, "regenerate", map[string]any{"row_id": rowID}, key)
			if frames := readE2EFrames(t, resp, nil); frames[len(frames)-1].Event != "error" {
				t.Fatalf("%s: last frame = %+v", key, frames[len(frames)-1])
			}
		}
		calls := f.fake.RequestCount()
		refused("rewrite-main", before[1].ID)
		refused("rewrite-universe", before[4].ID)
		f.appendRow(t, chatID, chatRow("user", "Next"))
		refused("rewrite-older", bob.ID)
		if f.fake.RequestCount() != calls {
			t.Fatal("a refused target reached the provider")
		}
	})
}

// A reply the user asked for stays where it is when its turn is regenerated;
// everything else of the turn is written again.
func TestGenerationE2ERegenerateKeepsAskedReplies(t *testing.T) {
	f := newE2EFixture(t)
	// ask adds a reply of Bob, who is muted, to the turn of partyTurn.
	ask := func(t *testing.T, name string) (string, []chat.Row) {
		t.Helper()
		chatID, ids, _ := f.partyTurn(t, name, "Alice")
		f.queueTexts("Bob asked")
		f.partyFlowJob(t, chatID, "party", map[string]any{"member_ids": []string{ids[1]}}, name+" ask")
		rows := f.dbRows(t, chatID)
		if asked := rows[len(rows)-1]; asked.Text != "Bob asked" || !asked.Meta.Asked {
			t.Fatalf("asked row = %+v", asked)
		}
		return chatID, rows
	}
	party := []map[string]any{{"stage": "party"}}
	all := []map[string]any{{"stage": "main"}, {"stage": "party"}}
	for name, tc := range map[string]struct {
		keep    int
		stages  []map[string]any
		replies []string
		want    []string
	}{
		"turn":       {0, all, []string{"Main two", "Alice two"}, []string{"Scene", "Main two", "Alice two", "Bob asked"}},
		"main alone": {0, all[:1], []string{"Main two"}, []string{"Scene", "Main two", "Bob asked"}},
		"party":      {1, party, []string{"Alice two"}, []string{"Scene", "Main one", "Alice two", "Bob asked"}},
	} {
		t.Run(name, func(t *testing.T) {
			chatID, before := ask(t, name)
			asked := before[len(before)-1]
			f.queueTexts(tc.replies...)
			f.partyFlowJob(t, chatID, "regenerate", map[string]any{"keepThrough": before[tc.keep].ID, "stages": tc.stages}, name+" regen")
			rows := f.dbRows(t, chatID)
			if !reflect.DeepEqual(rowTexts(rows), tc.want) || rows[len(rows)-1].ID != asked.ID {
				t.Fatalf("rows = %q, want %q", rowTexts(rows), tc.want)
			}
			if strings.Contains(f.fake.LastRequest().AllMessageText(), "Bob asked") {
				t.Fatal("a reply that comes before the asked one was shown it")
			}
			f.queueTexts("Bob again")
			f.partyFlowJob(t, chatID, "regenerate", map[string]any{"row_id": asked.ID}, name+" rewrite")
			rows = f.dbRows(t, chatID)
			if got := rows[len(rows)-1]; got.ID != asked.ID || got.Text != "Bob again" || !got.Meta.Asked {
				t.Fatalf("row = %+v, want a new version that is still an asked reply", got)
			}
		})
	}

	t.Run("nothing written restores the rest around it", func(t *testing.T) {
		chatID, before := ask(t, "restore")
		f.fake.Queue(e2eReply{Status: http.StatusBadRequest})
		resp, _ := f.openActionSSE(t, chatID, "regenerate", map[string]any{"keepThrough": before[0].ID, "stages": all}, "restore regen")
		frames := readE2EFrames(t, resp, nil)
		if frames[len(frames)-1].Event != "error" {
			t.Fatalf("last frame = %+v", frames[len(frames)-1])
		}
		if rows := f.dbRows(t, chatID); !reflect.DeepEqual(rows, before) {
			t.Fatalf("rows = %+v, want %+v", rows, before)
		}
	})

	t.Run("later turns go with their asked replies", func(t *testing.T) {
		chatID, before := ask(t, "later")
		f.appendRow(t, chatID, chatRow("user", "Next"))
		f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "Later asked", Origin: "party", Meta: chat.RowMeta{Phase: "party", Asked: true}})
		f.queueTexts("Main two")
		f.partyFlowJob(t, chatID, "regenerate", map[string]any{"keepThrough": before[0].ID, "stages": all[:1]}, "later regen")
		if got, want := rowTexts(f.dbRows(t, chatID)), []string{"Scene", "Main two", "Bob asked"}; !reflect.DeepEqual(got, want) {
			t.Fatalf("rows = %q, want %q", got, want)
		}
	})
}
