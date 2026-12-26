package httpapi_test

import (
	"net/http"
	"reflect"
	"strings"
	"testing"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/promptscope"
	"chronicles-decree/server/internal/provider"
)

// allowConcurrentCalls raises every limit of the fixture connection to n.
func (f *e2eFixture) allowConcurrentCalls(t *testing.T, n int) {
	t.Helper()
	profile, err := f.sp.Profile.Get(f.ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	if _, err := f.sp.Profile.Patch(f.ctx, profile.Revision, map[string]any{
		"generation.api_slots":                n,
		"generation.connection_slots":         n,
		"generation.adaptive.min_concurrency": n,
	}, nil); err != nil {
		t.Fatalf("Profile.Patch slots: %v", err)
	}
	if _, err := f.sp.Providers.UpdateAPI(f.ctx, f.api.ID, f.api.Revision, provider.APIPatch{MaxConcurrency: &n}); err != nil {
		t.Fatalf("UpdateAPI: %v", err)
	}
	if _, err := f.sp.Providers.UpdateConnection(f.ctx, f.conn.ID, f.conn.Revision, provider.ConnectionPatch{MaxConcurrency: &n}); err != nil {
		t.Fatalf("UpdateConnection: %v", err)
	}
}

// newMarkedParty creates a chat with two replied turns and an individual party
// whose requests each carry MARK-<name>. It returns the members' stage names.
func (f *e2eFixture) newMarkedParty(t *testing.T, name, universeReaction string, names ...string) (chatID string, stages []string) {
	t.Helper()
	chatID = f.newChat(t, name)
	for _, user := range []string{"Opening", "Scene"} {
		f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: user})
		f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "Main reply", Meta: chat.RowMeta{Phase: "reply"}})
	}
	members := make([]map[string]any, 0, len(names))
	for _, n := range names {
		m := e2ePartyMember(n, "", true, []string{"always"})
		m["overrides"] = map[string]any{"instruction_append": "MARK-" + n}
		members = append(members, m)
	}
	for _, m := range f.putParty(t, chatID, "parallel", universeReaction, members).Members {
		stages = append(stages, promptscope.StageParty(m.ID))
	}
	return chatID, stages
}

func e2eTerminals(t *testing.T, frames []actionSSEFrame) map[string][]string {
	t.Helper()
	out := map[string][]string{}
	for _, sp := range e2eStagePayloads(t, frames) {
		if sp.State != "start" {
			out[sp.Stage] = append(out[sp.Stage], sp.State)
		}
	}
	return out
}

func TestGenerationE2EPartyParallel(t *testing.T) {
	f := newE2EFixture(t)
	f.allowConcurrentCalls(t, 2)
	names := []string{"Alice", "Bob", "Cara"}

	t.Run("members stream together within the cap and commit in slot order", func(t *testing.T) {
		chatID, stages := f.newMarkedParty(t, "Parallel", "grouped", names...)
		base := f.fake.RequestCount()
		gates := map[string]*e2eGate{}
		for _, n := range names {
			gates[n] = f.fake.NewGate()
			f.fake.Queue(e2eReply{
				Match:      "MARK-" + n,
				Events:     []e2eEvent{{Kind: "text", Text: n + " speaks"}, {Kind: "text", Text: " twice"}},
				AfterEvent: 1, AfterGate: gates[n],
			})
		}
		f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: "The world reacts."}}})

		resp, _ := f.openActionSSE(t, chatID, "party", map[string]any{}, "parallel-1")
		live := map[string]bool{}
		committed := false
		frames := readE2EFrames(t, resp, func(fr actionSSEFrame) {
			if fr.Event == "commit" {
				committed = true
			}
			if fr.Event != "delta" {
				return
			}
			stage := e2eFrameData[generation.DeltaPayload](t, fr).Stage
			if live[stage] {
				return
			}
			live[stage] = true
			switch {
			case stage == stages[2]:
				// Bob's finished call freed his slot while Alice still streams.
				if committed {
					t.Errorf("a reply committed before the first member finished")
				}
				gates["Alice"].Close()
				gates["Cara"].Close()
			case live[stages[0]] && live[stages[1]] && !live[stages[2]]:
				if n := f.fake.RequestCount() - base; n != 2 {
					t.Errorf("requests with both slots taken = %d, want 2", n)
				}
				gates["Bob"].Close()
			}
		})
		if last := frames[len(frames)-1].Event; last != "job_done" {
			t.Fatalf("last frame = %s; frames=%v", last, e2eEventNames(frames))
		}
		want := []string{"Alice speaks twice", "Bob speaks twice", "Cara speaks twice", "The world reacts."}
		var commits, rows []string
		for _, row := range e2eCommitRows(t, frames) {
			commits = append(commits, row.Text)
		}
		for _, row := range f.dbRows(t, chatID)[4:] {
			rows = append(rows, row.Text)
		}
		if !reflect.DeepEqual(commits, want) || !reflect.DeepEqual(rows, want) {
			t.Fatalf("commits = %q, rows = %q, want %q", commits, rows, want)
		}
		for _, stage := range append(stages, promptscope.StageUniverse(1)) {
			if got := e2eTerminals(t, frames)[stage]; !reflect.DeepEqual(got, []string{"done"}) {
				t.Fatalf("%s terminals = %v, want one done", stage, got)
			}
		}
		for i := range names {
			if text := f.fake.RequestAt(base + i).AllMessageText(); strings.Contains(text, " speaks") {
				t.Fatalf("member request %d sees a same-turn reply: %q", i, text)
			}
		}
		text := f.fake.LastRequest().AllMessageText()
		at := -1
		for _, reply := range want[:3] {
			next := strings.Index(text, reply)
			if next <= at {
				t.Fatalf("reaction request does not list the replies in order: %q", text)
			}
			at = next
		}
		party, err := f.sp.Party.Get(f.ctx, chatID)
		if err != nil {
			t.Fatalf("Party.Get: %v", err)
		}
		for _, m := range party.Members {
			if m.LastSpokeTurn == 0 {
				t.Fatalf("last_spoke_turn not recorded: %+v", m)
			}
		}
	})

	t.Run("stop keeps the text of every streaming member", func(t *testing.T) {
		chatID, stages := f.newMarkedParty(t, "Parallel Stop", "off", names...)
		base := f.fake.RequestCount()
		for _, n := range names[:2] {
			gate := f.fake.NewGate()
			t.Cleanup(gate.Close)
			f.fake.Queue(e2eReply{
				Match:      "MARK-" + n,
				Events:     []e2eEvent{{Kind: "text", Text: n + " partial"}},
				AfterEvent: 1, AfterGate: gate,
			})
		}
		resp, _ := f.openActionSSE(t, chatID, "party", map[string]any{}, "parallel-stop")
		live := map[string]bool{}
		stopped := false
		frames := readE2EFrames(t, resp, func(fr actionSSEFrame) {
			if fr.Event != "delta" {
				return
			}
			live[e2eFrameData[generation.DeltaPayload](t, fr).Stage] = true
			if len(live) == 2 && !stopped {
				stopped = true
				f.submitAction(t, chatID, "cancel", map[string]any{}, "parallel-stop-cancel").expect(t, http.StatusAccepted)
			}
		})
		if last := frames[len(frames)-1].Event; last != "cancelled" {
			t.Fatalf("last frame = %s; frames=%v", last, e2eEventNames(frames))
		}
		rows := f.dbRows(t, chatID)
		if len(rows) != 6 || rows[4].Text != "Alice partial" || rows[5].Text != "Bob partial" {
			t.Fatalf("rows after stop = %+v, want both partial replies", rows)
		}
		want := map[string][]string{stages[0]: {"done"}, stages[1]: {"done"}}
		if got := e2eTerminals(t, frames); !reflect.DeepEqual(got, want) {
			t.Fatalf("terminals = %v, want %v", got, want)
		}
		if n := f.fake.RequestCount() - base; n != 2 {
			t.Fatalf("requests = %d, want the waiting member never sent", n)
		}
		if left := f.sp.Chat.Stages(chatID); len(left) != 0 {
			t.Fatalf("reservations left after stop: %+v", left)
		}
	})

	t.Run("one failure keeps the others and total failure restores the old replies", func(t *testing.T) {
		chatID, stages := f.newMarkedParty(t, "Parallel Failure", "off", names[:2]...)
		run := func(key string, alice, bob e2eReply) []actionSSEFrame {
			alice.Match, bob.Match = "MARK-Alice", "MARK-Bob"
			f.fake.Queue(alice, bob)
			resp, _ := f.openActionSSE(t, chatID, "party", map[string]any{}, key)
			return readE2EFrames(t, resp, nil)
		}
		fail := e2eReply{Status: http.StatusBadRequest}
		frames := run("parallel-fail-one", fail, e2eReply{Events: []e2eEvent{{Kind: "text", Text: "Bob answers"}}})
		want := map[string][]string{stages[0]: {"error"}, stages[1]: {"done"}}
		if got := e2eTerminals(t, frames); !reflect.DeepEqual(got, want) {
			t.Fatalf("terminals = %v, want %v", got, want)
		}
		before := f.dbRows(t, chatID)
		if len(before) != 5 || before[4].Text != "Bob answers" {
			t.Fatalf("rows after one failure = %+v", before)
		}
		run("parallel-fail-all", fail, fail)
		if after := f.dbRows(t, chatID); !reflect.DeepEqual(after, before) {
			t.Fatalf("rows after total failure = %+v, want restored %+v", after, before)
		}
	})
}

// Sequential replies run in turn even where the limits allow all of them at
// once, also when the user asks for them.
func TestGenerationE2EPartySequential(t *testing.T) {
	f := newE2EFixture(t)
	names := []string{"Alice", "Bob", "Cara"}
	f.allowConcurrentCalls(t, len(names))
	chatID, _ := f.newMarkedParty(t, "Sequential", "off", names...)
	p, err := f.sp.Party.Get(f.ctx, chatID)
	if err != nil {
		t.Fatalf("Party.Get: %v", err)
	}
	members, ids := []map[string]any{}, []string{}
	for _, m := range p.Members {
		ids = append(ids, m.ID)
		members = append(members, map[string]any{"id": m.ID, "name": m.Name, "trigger_mode": m.TriggerMode})
	}
	f.putParty(t, chatID, "sequential", "off", members)
	for key, body := range map[string]map[string]any{"automatic": {}, "asked": {"member_ids": ids}} {
		base := f.fake.RequestCount()
		for _, n := range names {
			f.fake.Queue(e2eReply{Match: "MARK-" + n, Events: []e2eEvent{{Kind: "text", Text: key + " words of " + n}}})
		}
		resp, _ := f.openActionSSE(t, chatID, "party", body, "sequential-"+key)
		readE2EFrames(t, resp, nil)
		if n := f.fake.RequestCount() - base; n != len(names) {
			t.Fatalf("%s: requests = %d, want %d", key, n, len(names))
		}
		for i := range names {
			text := f.fake.RequestAt(base + i).AllMessageText()
			for j, other := range names {
				if sees := strings.Contains(text, key+" words of "+other); sees != (j < i) {
					t.Errorf("%s: %s sees %s = %v", key, names[i], other, sees)
				}
			}
		}
	}
}
