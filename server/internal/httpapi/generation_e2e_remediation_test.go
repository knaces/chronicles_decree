package httpapi_test

import (
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/promptscope"
)

func e2ePostStages(t *testing.T, f *e2eFixture, chatID, stage, action string, index int) *apiResponse {
	t.Helper()
	return f.h.jsonReq(t, f.client, http.MethodPost,
		"/chats/"+chatID+"/stages/"+url.PathEscape(stage)+"/"+action,
		map[string]any{"index": index}, nil)
}

func e2eAllRows(t *testing.T, f *e2eFixture, chatID string) []chat.Row {
	t.Helper()
	rows, err := f.sp.Chat.AllRows(f.ctx, chatID)
	if err != nil {
		t.Fatalf("Chat.AllRows: %v", err)
	}
	return rows
}

func e2eWaitJobView(t *testing.T, f *e2eFixture, action httpapi.ActionResponse, timeout time.Duration) httpapi.JobResponse {
	t.Helper()
	var view httpapi.JobResponse
	e2eWaitFor(t, timeout, "job terminal view", func() bool {
		jr := f.h.jsonReq(t, f.client, http.MethodGet, "/jobs/"+action.JobID, nil)
		if jr.Status != http.StatusOK {
			return false
		}
		var got httpapi.JobResponse
		jr.decode(t, &got)
		view = got
		return got.State == "done" || got.State == "cancelled" || got.State == "error"
	})
	return view
}

func TestGenerationE2EExplicitRegenerateStages(t *testing.T) {
	f := newE2EFixture(t)
	alice, err := f.sp.Characters.Create(f.ctx, character.SheetInput{Name: "Alice"})
	if err != nil {
		t.Fatalf("create Alice: %v", err)
	}

	t.Run("main-only excludes automatic party and universe calls", func(t *testing.T) {
		chatID := f.newChat(t, "Stages Main Only")
		user := f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "Scene"})
		f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "Old main", Meta: chat.RowMeta{Phase: "reply"}})
		f.putParty(t, chatID, "individual", "grouped",
			[]map[string]any{e2ePartyMember("Alice", alice.ID, true, []string{"always"})})
		gate := f.fake.NewGate()
		f.fake.Queue(e2eReply{
			ResponseID:  "resp-main-only",
			BeforeFirst: gate,
			Events:      []e2eEvent{{Kind: "text", Text: "New main only"}},
		})
		before := f.fake.RequestCount()
		resp, _ := f.openActionSSE(t, chatID, "regenerate", map[string]any{
			"keepThrough": user.ID,
			"stages":      []map[string]any{{"stage": "main"}},
		}, "stages-main-only")
		gate.Close()
		frames := readE2EFrames(t, resp, nil)
		if frames[len(frames)-1].Event != "job_done" {
			t.Fatalf("last frame = %s", frames[len(frames)-1].Event)
		}
		if got := f.fake.RequestCount() - before; got != 1 {
			t.Fatalf("upstream calls = %d, want 1 (main only)", got)
		}
		for _, sp := range e2eStagePayloads(t, frames) {
			if sp.Stage != "main" {
				t.Fatalf("main-only emitted non-main stage: %+v", sp)
			}
		}
		rows := e2eAllRows(t, f, chatID)
		if len(rows) != 2 || rows[0].ID != user.ID || rows[1].Text != "New main only" || rows[1].Origin != "" {
			t.Fatalf("rows after main-only = %+v", rows)
		}
	})

	t.Run("main plus party alias runs main party and universe in order", func(t *testing.T) {
		chatID := f.newChat(t, "Stages Main Party")
		user := f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "Scene"})
		f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "Old main", Meta: chat.RowMeta{Phase: "reply"}})
		party := f.putParty(t, chatID, "individual", "grouped",
			[]map[string]any{e2ePartyMember("Alice", alice.ID, true, []string{"always"})})
		aliceID := party.Members[0].ID
		mainGate := f.fake.NewGate()
		f.fake.Queue(
			e2eReply{
				ResponseID:  "resp-main-party-main",
				BeforeFirst: mainGate,
				Events:      []e2eEvent{{Kind: "text", Text: "Regenerated main"}},
			},
			e2eReply{
				ResponseID: "resp-main-party-party",
				Events:     []e2eEvent{{Kind: "text", Text: `<turn character="Alice">Party line</turn>`}},
			},
			e2eReply{
				ResponseID: "resp-main-party-universe",
				Events:     []e2eEvent{{Kind: "text", Text: "Universe line"}},
			},
		)
		before := f.fake.RequestCount()
		resp, _ := f.openActionSSE(t, chatID, "regenerate", map[string]any{
			"keepThrough": user.ID,
			"stages":      []map[string]any{{"stage": "main"}, {"stage": "party"}},
		}, "stages-main-party")
		mainGate.Close()
		frames := readE2EFrames(t, resp, nil)
		if frames[len(frames)-1].Event != "job_done" {
			t.Fatalf("last frame = %s", frames[len(frames)-1].Event)
		}
		if got := f.fake.RequestCount() - before; got != 3 {
			t.Fatalf("upstream calls = %d, want 3 (main+party+universe)", got)
		}
		partyStage := promptscope.StageParty(aliceID)
		if !e2eHasStageEvent(t, frames, "main", "done") ||
			!e2eHasStageEvent(t, frames, partyStage, "done") ||
			!e2eHasStageEvent(t, frames, promptscope.StageUniverse(1), "done") {
			t.Fatalf("stage events = %+v", e2eStagePayloads(t, frames))
		}
		rows := e2eAllRows(t, f, chatID)
		if len(rows) != 4 || rows[1].Text != "Regenerated main" || rows[2].Origin != "party" ||
			rows[3].Origin != "universe" {
			t.Fatalf("rows after main+party = %+v", rows)
		}
	})

	t.Run("party alias on R3 response target keeps primary and reports deferred notice", func(t *testing.T) {
		chatID := f.newChat(t, "Stages Party R3 Notice")
		f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "Scene"})
		main := f.appendRow(t, chatID, chat.RowInput{
			Role: "assistant", Text: "Kept main", Meta: chat.RowMeta{Phase: "reply"},
		})
		party := f.putParty(t, chatID, "individual", "user",
			[]map[string]any{e2ePartyMember("Alice", alice.ID, true, []string{"always"})})
		aliceID := party.Members[0].ID
		gate := f.fake.NewGate()
		f.fake.Queue(e2eReply{
			ResponseID:  "resp-party-alias-r3",
			BeforeFirst: gate,
			Events:      []e2eEvent{{Kind: "text", Text: `<turn character="Alice">R3 party</turn>`}},
		})
		before := f.fake.RequestCount()
		resp, _ := f.openActionSSE(t, chatID, "regenerate", map[string]any{
			"keepThrough": main.ID,
			"stages":      []map[string]any{{"stage": "party"}},
		}, "stages-party-r3")
		gate.Close()
		frames := readE2EFrames(t, resp, nil)
		if frames[len(frames)-1].Event != "job_done" {
			t.Fatalf("last frame = %s", frames[len(frames)-1].Event)
		}
		if got := f.fake.RequestCount() - before; got != 1 {
			t.Fatalf("upstream calls = %d, want 1 (party only; universe user mode no call)", got)
		}
		if !e2eHasStageEvent(t, frames, promptscope.StageParty(aliceID), "done") {
			t.Fatalf("stage events = %+v", e2eStagePayloads(t, frames))
		}
		done := e2eFrameData[generation.JobDonePayload](t, frames[e2eFindEvent(t, frames, "job_done")])
		if done.Outcome["deferred_notice"] != true {
			t.Fatalf("job_done outcome = %+v, want deferred_notice", done.Outcome)
		}
		rows := e2eAllRows(t, f, chatID)
		if len(rows) != 3 || rows[1].ID != main.ID || rows[1].Text != "Kept main" || rows[2].Origin != "party" {
			t.Fatalf("rows after R3 party alias = %+v", rows)
		}
	})

	t.Run("concrete party member stage excludes universe reaction", func(t *testing.T) {
		chatID := f.newChat(t, "Stages Concrete Party")
		f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "Scene"})
		main := f.appendRow(t, chatID, chat.RowInput{
			Role: "assistant", Text: "Kept main", Meta: chat.RowMeta{Phase: "reply"},
		})
		party := f.putParty(t, chatID, "individual", "grouped",
			[]map[string]any{e2ePartyMember("Alice", alice.ID, true, []string{"always"})})
		aliceID := party.Members[0].ID
		gate := f.fake.NewGate()
		f.fake.Queue(e2eReply{
			ResponseID:  "resp-concrete-party",
			BeforeFirst: gate,
			Events:      []e2eEvent{{Kind: "text", Text: `<turn character="Alice">Concrete party</turn>`}},
		})
		before := f.fake.RequestCount()
		resp, _ := f.openActionSSE(t, chatID, "regenerate", map[string]any{
			"keepThrough": main.ID,
			"stages":      []map[string]any{{"stage": promptscope.StageParty(aliceID)}},
		}, "stages-concrete-party")
		gate.Close()
		frames := readE2EFrames(t, resp, nil)
		if frames[len(frames)-1].Event != "job_done" {
			t.Fatalf("last frame = %s", frames[len(frames)-1].Event)
		}
		if got := f.fake.RequestCount() - before; got != 1 {
			t.Fatalf("upstream calls = %d, want 1 (concrete member only)", got)
		}
		if !e2eHasStageEvent(t, frames, promptscope.StageParty(aliceID), "done") {
			t.Fatalf("stage events = %+v", e2eStagePayloads(t, frames))
		}
		for _, sp := range e2eStagePayloads(t, frames) {
			if strings.HasPrefix(sp.Stage, "universe:") {
				t.Fatalf("concrete party stage ran universe reaction: %+v", sp)
			}
		}
		rows := e2eAllRows(t, f, chatID)
		if len(rows) != 3 || rows[1].ID != main.ID || rows[2].Origin != "party" {
			t.Fatalf("rows after concrete party = %+v", rows)
		}
	})

	t.Run("unmatched concrete stage records attempt error without calls", func(t *testing.T) {
		chatID := f.newChat(t, "Stages Unmatched")
		f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "Scene"})
		main := f.appendRow(t, chatID, chat.RowInput{
			Role: "assistant", Text: "Kept main", Meta: chat.RowMeta{Phase: "reply"},
		})
		f.putParty(t, chatID, "individual", "off",
			[]map[string]any{e2ePartyMember("Alice", alice.ID, true, []string{"always"})})
		before := f.fake.RequestCount()
		resp := f.submitAction(t, chatID, "regenerate", map[string]any{
			"keepThrough": main.ID,
			"stages":      []map[string]any{{"stage": "party:missing-member"}},
		}, "stages-unmatched")
		resp.expect(t, http.StatusAccepted)
		var act httpapi.ActionResponse
		resp.decode(t, &act)
		view := e2eWaitJobView(t, f, act, 5*time.Second)
		if view.State != "done" {
			t.Fatalf("job state = %q, want done with attempt error", view.State)
		}
		found := false
		for _, ae := range view.AttemptErrors {
			if ae.Stage == "party:missing-member" && ae.Code == "validation" {
				found = true
			}
		}
		if !found {
			t.Fatalf("attempt errors = %+v, want unmatched party:missing-member", view.AttemptErrors)
		}
		if got := f.fake.RequestCount() - before; got != 0 {
			t.Fatalf("unmatched stage made %d upstream calls, want 0", got)
		}
		if rows := e2eAllRows(t, f, chatID); len(rows) != 2 || rows[1].ID != main.ID {
			t.Fatalf("rows after unmatched stage = %+v", rows)
		}
	})
}

func TestGenerationE2ECandidatesSelectRemoveAndFlush(t *testing.T) {
	f := newE2EFixture(t)
	chatID := f.newChat(t, "Candidates")
	gate1 := f.fake.NewGate()
	f.fake.Queue(e2eReply{
		ResponseID:  "resp-cand-1",
		BeforeFirst: gate1,
		Events:      []e2eEvent{{Kind: "text", Text: "Reply one"}},
	})
	resp, _ := f.openActionSSE(t, chatID, "send", map[string]any{"text": "Hi"}, "cand-send-1")
	gate1.Close()
	frames := readE2EFrames(t, resp, nil)
	if frames[len(frames)-1].Event != "job_done" {
		t.Fatalf("send last frame = %s", frames[len(frames)-1].Event)
	}
	rows := e2eAllRows(t, f, chatID)
	if len(rows) != 2 || rows[0].Role != "user" || rows[1].Text != "Reply one" {
		t.Fatalf("rows after first send = %+v", rows)
	}
	userID := rows[0].ID

	// R2 regenerate seeds the prior main text as a candidate and commits the
	// new text as the selected candidate.
	gate2 := f.fake.NewGate()
	f.fake.Queue(e2eReply{
		ResponseID:  "resp-cand-2",
		BeforeFirst: gate2,
		Events:      []e2eEvent{{Kind: "text", Text: "Reply two"}},
	})
	resp, _ = f.openActionSSE(t, chatID, "regenerate", map[string]any{
		"keepThrough": userID,
		"stages":      []map[string]any{{"stage": "main"}},
	}, "cand-r2")
	gate2.Close()
	frames = readE2EFrames(t, resp, nil)
	if frames[len(frames)-1].Event != "job_done" {
		t.Fatalf("regenerate last frame = %s", frames[len(frames)-1].Event)
	}
	state := f.httpState(t, chatID)
	if len(state.Rows) != 2 || state.Rows[1].Text != "Reply two" {
		t.Fatalf("rows after regenerate = %+v", state.Rows)
	}
	replyRow := state.Rows[1]
	var mainStage *httpapi.ChatStage
	for i := range state.Stages {
		if state.Stages[i].Stage == "main" {
			st := state.Stages[i]
			mainStage = &st
		}
	}
	if mainStage == nil {
		t.Fatalf("state stages missing main: %+v", state.Stages)
	}
	if mainStage.RowID != replyRow.ID || len(mainStage.Candidates) != 2 ||
		mainStage.Candidates[0] != "Reply one" || mainStage.Candidates[1] != "Reply two" ||
		mainStage.Selected != 1 {
		t.Fatalf("main stage after regenerate = %+v", mainStage)
	}

	// R1 select is non-destructive: selecting index 0 flushes the bound row in
	// place and returns the updated stage + canonical row; no rows are
	// created/deleted.
	selResp := e2ePostStages(t, f, chatID, "main", "select", 0)
	selResp.expect(t, http.StatusOK)
	var selected httpapi.ChatStageResponse
	selResp.decode(t, &selected)
	if selected.Stage.Selected != 0 || selected.Stage.Dirty || len(selected.Stage.Candidates) != 2 {
		t.Fatalf("select response = %+v", selected.Stage)
	}
	if selected.Row == nil || selected.Row.ID != replyRow.ID || selected.Row.Text != "Reply one" ||
		selected.Row.Revision != replyRow.Revision+1 {
		t.Fatalf("select response row = %+v, want Reply one rev %d", selected.Row, replyRow.Revision+1)
	}
	flushResp := f.h.jsonReq(t, f.client, http.MethodPost, "/chats/"+chatID+"/stages/flush", map[string]any{}, nil)
	flushResp.expect(t, http.StatusOK)
	var flushed httpapi.ChatStagesResponse
	flushResp.decode(t, &flushed)
	if len(flushed.Stages) != 1 || flushed.Stages[0].Dirty || flushed.Stages[0].Selected != 0 {
		t.Fatalf("flush response = %+v", flushed.Stages)
	}
	rows = e2eAllRows(t, f, chatID)
	if len(rows) != 2 || rows[1].ID != replyRow.ID || rows[1].Text != "Reply one" || rows[1].Revision != replyRow.Revision+1 {
		t.Fatalf("rows after select+flush = %+v", rows)
	}

	// R6 remove candidate: removing the selected candidate selects the
	// neighbor and persists the row; still non-cascading (same row count).
	remResp := e2ePostStages(t, f, chatID, "main", "remove", 0)
	remResp.expect(t, http.StatusOK)
	var removed httpapi.ChatStageResponse
	remResp.decode(t, &removed)
	if len(removed.Stage.Candidates) != 1 || removed.Stage.Candidates[0] != "Reply two" ||
		removed.Stage.Selected != 0 || removed.Stage.Dirty {
		t.Fatalf("remove response = %+v", removed.Stage)
	}
	if removed.Row == nil || removed.Row.Text != "Reply two" || removed.Row.Revision != replyRow.Revision+2 {
		t.Fatalf("remove response row = %+v", removed.Row)
	}
	rows = e2eAllRows(t, f, chatID)
	if len(rows) != 2 || rows[1].Text != "Reply two" || rows[1].Revision != replyRow.Revision+2 {
		t.Fatalf("rows after remove+flush = %+v", rows)
	}

	// Earlier turns are never cascaded by select/remove.
	chat2 := f.newChat(t, "Candidates NonCascade")
	u1 := f.appendRow(t, chat2, chat.RowInput{Role: "user", Text: "u1"})
	f.appendRow(t, chat2, chat.RowInput{Role: "assistant", Text: "a1", Meta: chat.RowMeta{Phase: "reply"}})
	u2 := f.appendRow(t, chat2, chat.RowInput{Role: "user", Text: "u2"})
	gateOld := f.fake.NewGate()
	f.fake.Queue(e2eReply{
		ResponseID:  "resp-cand-nc-old",
		BeforeFirst: gateOld,
		Events:      []e2eEvent{{Kind: "text", Text: "a2-old"}},
	})
	resp, _ = f.openActionSSE(t, chat2, "regenerate", map[string]any{
		"keepThrough": u2.ID,
		"stages":      []map[string]any{{"stage": "main"}},
	}, "cand-nc-r2-old")
	gateOld.Close()
	frames = readE2EFrames(t, resp, nil)
	if frames[len(frames)-1].Event != "job_done" {
		t.Fatalf("old non-cascade regenerate last frame = %s", frames[len(frames)-1].Event)
	}
	gate3 := f.fake.NewGate()
	f.fake.Queue(e2eReply{
		ResponseID:  "resp-cand-nc",
		BeforeFirst: gate3,
		Events:      []e2eEvent{{Kind: "text", Text: "a2-new"}},
	})
	resp, _ = f.openActionSSE(t, chat2, "regenerate", map[string]any{
		"keepThrough": u2.ID,
		"stages":      []map[string]any{{"stage": "main"}},
	}, "cand-nc-r2")
	gate3.Close()
	frames = readE2EFrames(t, resp, nil)
	if frames[len(frames)-1].Event != "job_done" {
		t.Fatalf("non-cascade regenerate last frame = %s", frames[len(frames)-1].Event)
	}
	_ = u1
	e2ePostStages(t, f, chat2, "main", "select", 0).expect(t, http.StatusOK)
	f.h.jsonReq(t, f.client, http.MethodPost, "/chats/"+chat2+"/stages/flush", map[string]any{}, nil).expect(t, http.StatusOK)
	rows2 := e2eAllRows(t, f, chat2)
	if len(rows2) != 4 || rows2[1].Text != "a1" || rows2[3].Text != "a2-old" {
		t.Fatalf("select cascaded rows: %+v", rows2)
	}
}

func TestGenerationE2ELongChatRegenerateAndPartyCounts(t *testing.T) {
	f := newE2EFixture(t)
	alice, err := f.sp.Characters.Create(f.ctx, character.SheetInput{Name: "Alice"})
	if err != nil {
		t.Fatalf("create Alice: %v", err)
	}

	t.Run("regenerate keepThrough older than 200 rows", func(t *testing.T) {
		chatID := f.newChat(t, "Long Regenerate")
		oldBoundary := f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "turn 0"})
		f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "reply 0", Meta: chat.RowMeta{Phase: "reply"}})
		for i := 1; i < 120; i++ {
			f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "user"})
			f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "reply", Meta: chat.RowMeta{Phase: "reply"}})
		}
		if got := len(e2eAllRows(t, f, chatID)); got < 220 {
			t.Fatalf("seeded rows = %d, want >200", got)
		}
		gate := f.fake.NewGate()
		f.fake.Queue(e2eReply{
			ResponseID:  "resp-long-regen",
			BeforeFirst: gate,
			Events:      []e2eEvent{{Kind: "text", Text: "Long regenerate"}},
		})
		resp, _ := f.openActionSSE(t, chatID, "regenerate", map[string]any{
			"keepThrough": oldBoundary.ID,
			"stages":      []map[string]any{{"stage": "main"}},
		}, "long-regen")
		gate.Close()
		frames := readE2EFrames(t, resp, nil)
		if frames[len(frames)-1].Event != "job_done" {
			t.Fatalf("last frame = %s", frames[len(frames)-1].Event)
		}
		rows := e2eAllRows(t, f, chatID)
		if len(rows) != 2 || rows[0].ID != oldBoundary.ID || rows[1].Text != "Long regenerate" {
			t.Fatalf("rows after long regenerate = %d: %+v", len(rows), rows)
		}
	})

	t.Run("party trigger counts and target resolution read the full chat", func(t *testing.T) {
		chatID := f.newChat(t, "Long Party")
		for i := 0; i < 111; i++ {
			f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "u"})
			text := "r"
			if i == 110 {
				text = "latest primary"
			}
			f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: text, Meta: chat.RowMeta{Phase: "reply"}})
		}
		party := f.putParty(t, chatID, "individual", "off",
			[]map[string]any{e2ePartyMember("Alice", alice.ID, true, []string{"turn:any:111"})})
		aliceID := party.Members[0].ID
		gate := f.fake.NewGate()
		f.fake.Queue(e2eReply{
			ResponseID:  "resp-long-party",
			BeforeFirst: gate,
			Events:      []e2eEvent{{Kind: "text", Text: `<turn character="Alice">Fired on turn 111</turn>`}},
		})
		resp, _ := f.openActionSSE(t, chatID, "party", map[string]any{}, "long-party-111")
		gate.Close()
		frames := readE2EFrames(t, resp, nil)
		if frames[len(frames)-1].Event != "job_done" {
			t.Fatalf("last frame = %s", frames[len(frames)-1].Event)
		}
		if !e2eHasStageEvent(t, frames, promptscope.StageParty(aliceID), "done") {
			t.Fatalf("long-chat trigger did not fire: %+v", e2eStagePayloads(t, frames))
		}
		rows := e2eAllRows(t, f, chatID)
		if len(rows) != 223 || rows[len(rows)-1].Text != "Fired on turn 111" {
			t.Fatalf("rows after long party = %d last=%+v", len(rows), rows[len(rows)-1])
		}
	})

	t.Run("party target primary older than newest 200 rows", func(t *testing.T) {
		chatID := f.newChat(t, "Long Party Target")
		user := f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "u"})
		main := f.appendRow(t, chatID, chat.RowInput{
			Role: "assistant", Text: "old primary", Meta: chat.RowMeta{Phase: "reply"},
		})
		for i := 0; i < 205; i++ {
			f.appendRow(t, chatID, chat.RowInput{
				Role: "assistant", MemberID: "old", Author: "Old", Text: "old party",
				Origin: "party", Meta: chat.RowMeta{Phase: "party"},
			})
		}
		party := f.putParty(t, chatID, "individual", "off",
			[]map[string]any{e2ePartyMember("Alice", alice.ID, true, []string{"always"})})
		aliceID := party.Members[0].ID
		gate := f.fake.NewGate()
		f.fake.Queue(e2eReply{
			ResponseID:  "resp-long-party-target",
			BeforeFirst: gate,
			Events:      []e2eEvent{{Kind: "text", Text: `<turn character="Alice">Replaced party</turn>`}},
		})
		resp, _ := f.openActionSSE(t, chatID, "party", map[string]any{}, "long-party-target")
		gate.Close()
		frames := readE2EFrames(t, resp, nil)
		if frames[len(frames)-1].Event != "job_done" {
			t.Fatalf("last frame = %s", frames[len(frames)-1].Event)
		}
		if !e2eHasStageEvent(t, frames, promptscope.StageParty(aliceID), "done") {
			t.Fatalf("long target party stage missing: %+v", e2eStagePayloads(t, frames))
		}
		rows := e2eAllRows(t, f, chatID)
		if len(rows) != 3 || rows[0].ID != user.ID || rows[1].ID != main.ID || rows[2].Text != "Replaced party" {
			t.Fatalf("rows after long target party = %d: %+v", len(rows), rows)
		}
	})
}

func TestGenerationE2ECancelAndFailureInvariants(t *testing.T) {
	f := newE2EFixture(t)

	t.Run("canceled main commit failure emits one error terminal and attempt error", func(t *testing.T) {
		chatID := f.newChat(t, "Cancel Commit Fail")
		partialGate := f.fake.NewGate()
		f.fake.Queue(e2eReply{
			ResponseID: "resp-cancel-fail",
			Events:     []e2eEvent{{Kind: "text", Text: "Partial"}},
			AfterEvent: 1,
			AfterGate:  partialGate,
		})
		t.Cleanup(partialGate.Close)
		resp, _ := f.openActionSSE(t, chatID, "send", map[string]any{"text": "Cancel fail"}, "cancel-fail-1")
		var injected bool
		frames := readE2EFrames(t, resp, func(fr actionSSEFrame) {
			if fr.Event != "delta" || injected {
				return
			}
			injected = true
			// Occupy the reserved main position with a competing row so the
			// canceled commit fails with a position conflict.
			pos := int64(1000)
			if _, err := f.sp.Chat.AppendRow(f.ctx, chatID, chat.RowInput{
				Role: "system", Text: "competing row", Position: &pos,
			}); err != nil {
				t.Fatalf("inject competing row: %v", err)
			}
			cr := f.submitAction(t, chatID, "cancel", map[string]any{}, "cancel-fail-cancel")
			cr.expect(t, http.StatusAccepted)
		})
		if !injected {
			t.Fatalf("never saw delta: %v", e2eEventNames(frames))
		}
		if frames[len(frames)-1].Event != "cancelled" {
			t.Fatalf("last frame = %s, want cancelled; frames=%v", frames[len(frames)-1].Event, e2eEventNames(frames))
		}
		startPayload := e2eFrameData[generation.StartPayload](t, frames[e2eFindEvent(t, frames, "start")])
		var terminals []generation.StagePayload
		for _, sp := range e2eStagePayloads(t, frames) {
			if sp.Stage == "main" && sp.State != "start" {
				terminals = append(terminals, sp)
			}
		}
		if len(terminals) != 1 || terminals[0].State != "error" || terminals[0].Code == "" {
			t.Fatalf("main terminals = %+v, want exactly one error terminal", terminals)
		}
		jr := f.h.jsonReq(t, f.client, http.MethodGet, "/jobs/"+startPayload.JobID, nil)
		jr.expect(t, http.StatusOK)
		var job httpapi.JobResponse
		jr.decode(t, &job)
		if job.State != "cancelled" {
			t.Fatalf("job state = %q, want cancelled", job.State)
		}
		foundAttempt := false
		for _, ae := range job.AttemptErrors {
			if ae.Stage == "main" && ae.Code == "conflict" {
				foundAttempt = true
			}
		}
		if !foundAttempt {
			t.Fatalf("job attempt errors = %+v, want main conflict", job.AttemptErrors)
		}
		rows := e2eAllRows(t, f, chatID)
		if len(rows) != 2 || rows[0].Role != "user" || rows[1].Text != "competing row" {
			t.Fatalf("rows after canceled commit failure = %+v", rows)
		}
	})

	t.Run("failure with suppressed visible output still runs generated commands once", func(t *testing.T) {
		chatID := f.newChat(t, "Suppressed Failure Commands")
		f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "seed"})
		seed := f.appendRow(t, chatID, chat.RowInput{
			Role: "assistant", Text: "seed reply", Meta: chat.RowMeta{Phase: "reply"},
		})
		f.fake.Queue(e2eReply{
			ResponseID: "resp-suppressed-fail",
			Events: []e2eEvent{
				{Kind: "text", Text: `<db>/summary ` + seed.ID + ` tagged from suppressed failure</db>`},
				{Kind: "error", Text: "upstream exploded"},
			},
		})
		resp, _ := f.openActionSSE(t, chatID, "send", map[string]any{"text": "ask"}, "suppressed-fail-1")
		frames := readE2EFrames(t, resp, nil)
		if frames[len(frames)-1].Event != "error" {
			t.Fatalf("last frame = %s, want error; frames=%v", frames[len(frames)-1].Event, e2eEventNames(frames))
		}
		updated := chatRowByID(t, f.sp, chatID, seed.ID)
		if updated.Summary != "tagged from suppressed failure" || updated.Revision != seed.Revision+1 {
			t.Fatalf("seed row after suppressed-output commands = %q rev %d", updated.Summary, updated.Revision)
		}
		rows := e2eAllRows(t, f, chatID)
		if len(rows) != 3 || rows[2].Role != "user" || rows[2].Text != "ask" {
			t.Fatalf("rows after suppressed failure = %+v", rows)
		}
	})

	t.Run("canceled party phase commits partial along with side effects", func(t *testing.T) {
		alice, err := f.sp.Characters.Create(f.ctx, character.SheetInput{Name: "Alice"})
		if err != nil {
			t.Fatalf("create Alice: %v", err)
		}
		chatID := f.newChat(t, "Cancel Party Side Effects")
		f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "u1"})
		f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "a1", Meta: chat.RowMeta{Phase: "reply"}})
		f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "u2"})
		main := f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "a2", Meta: chat.RowMeta{Phase: "reply"}})
		party := f.putParty(t, chatID, "individual", "off",
			[]map[string]any{e2ePartyMember("Alice", alice.ID, true, []string{"always"})})
		aliceID := party.Members[0].ID
		gate := f.fake.NewGate()
		f.fake.Queue(e2eReply{
			ResponseID: "resp-cancel-party",
			Events:     []e2eEvent{{Kind: "text", Text: `<turn character="Alice">Partial party line</turn>`}},
			AfterEvent: 1,
			AfterGate:  gate,
		})
		t.Cleanup(gate.Close)
		resp, _ := f.openActionSSE(t, chatID, "regenerate", map[string]any{
			"keepThrough": main.ID,
			"stages":      []map[string]any{{"stage": "party"}},
		}, "cancel-party-1")
		var cancelled bool
		frames := readE2EFrames(t, resp, func(fr actionSSEFrame) {
			if fr.Event != "delta" || cancelled {
				return
			}
			cancelled = true
			cr := f.submitAction(t, chatID, "cancel", map[string]any{}, "cancel-party-cancel")
			cr.expect(t, http.StatusAccepted)
		})
		if !cancelled {
			t.Fatalf("never saw party delta: %v", e2eEventNames(frames))
		}
		if frames[len(frames)-1].Event != "cancelled" {
			t.Fatalf("last frame = %s, want cancelled; frames=%v", frames[len(frames)-1].Event, e2eEventNames(frames))
		}
		if !e2eHasStageEvent(t, frames, promptscope.StageParty(aliceID), "done") {
			t.Fatalf("stage events = %+v, want party done", e2eStagePayloads(t, frames))
		}
		rows := e2eAllRows(t, f, chatID)
		if len(rows) != 5 || rows[4].Origin != "party" || rows[4].MemberID != aliceID ||
			rows[4].Text != "Partial party line" || rows[4].TurnOrdinal != 1 {
			t.Fatalf("rows after canceled party = %+v", rows)
		}
		gotParty, err := f.sp.Party.Get(f.ctx, chatID)
		if err != nil {
			t.Fatalf("Party.Get: %v", err)
		}
		if len(gotParty.Members) != 1 || gotParty.Members[0].ID != aliceID || gotParty.Members[0].LastSpokeTurn != 1 {
			t.Fatalf("party after canceled phase = %+v, want last_spoke_turn 1", gotParty.Members)
		}
	})

	t.Run("explicit filtered stage does not persist sticky presence for excluded members", func(t *testing.T) {
		chAlice, err := f.sp.Characters.Create(f.ctx, character.SheetInput{Name: "Alice Filter"})
		if err != nil {
			t.Fatalf("create Alice: %v", err)
		}
		chBob, err := f.sp.Characters.Create(f.ctx, character.SheetInput{Name: "Bob Filter"})
		if err != nil {
			t.Fatalf("create Bob: %v", err)
		}
		chatID := f.newChat(t, "Filtered Presence")
		f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "u"})
		main := f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "m", Meta: chat.RowMeta{Phase: "reply"}})
		bob := map[string]any{
			"id": "", "name": "Bob", "character_id": chBob.ID, "enabled": true, "present": false,
			"trigger_mode": "sticky", "triggers": []string{"always"},
			"toggles": map[string]bool{}, "toggle_state": map[string]any{}, "overrides": map[string]any{},
		}
		party := f.putParty(t, chatID, "individual", "off", []map[string]any{
			e2ePartyMember("Alice", chAlice.ID, true, []string{"always"}),
			bob,
		})
		aliceID := party.Members[0].ID
		bobID := party.Members[1].ID
		gate := f.fake.NewGate()
		f.fake.Queue(e2eReply{
			ResponseID:  "resp-filtered-presence",
			BeforeFirst: gate,
			Events:      []e2eEvent{{Kind: "text", Text: `<turn character="Alice Filter">Only Alice</turn>`}},
		})
		resp, _ := f.openActionSSE(t, chatID, "regenerate", map[string]any{
			"keepThrough": main.ID,
			"stages":      []map[string]any{{"stage": promptscope.StageParty(aliceID)}},
		}, "filtered-presence-1")
		gate.Close()
		frames := readE2EFrames(t, resp, nil)
		if frames[len(frames)-1].Event != "job_done" {
			t.Fatalf("last frame = %s", frames[len(frames)-1].Event)
		}
		gotParty, err := f.sp.Party.Get(f.ctx, chatID)
		if err != nil {
			t.Fatalf("Party.Get: %v", err)
		}
		for _, mem := range gotParty.Members {
			if mem.ID == bobID && mem.Present {
				t.Fatalf("filtered-out sticky member presence persisted: %+v", mem)
			}
		}
	})

	t.Run("party action on empty tail rejects and R3 target non-primary rejects", func(t *testing.T) {
		chatID := f.newChat(t, "Party Empty Tail")
		f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "u"})
		emptyResp := f.submitAction(t, chatID, "party", map[string]any{}, "party-empty-tail")
		emptyResp.expect(t, http.StatusAccepted)
		var emptyAct httpapi.ActionResponse
		emptyResp.decode(t, &emptyAct)
		view := e2eWaitJobView(t, f, emptyAct, 5*time.Second)
		if view.State != "error" || view.Code != "generate_required" {
			t.Fatalf("party empty-tail job = %+v, want generate_required", view)
		}
		if rows := e2eAllRows(t, f, chatID); len(rows) != 1 {
			t.Fatalf("party empty-tail rows = %+v, want only user", rows)
		}

		chat2 := f.newChat(t, "Party NonPrimary Target")
		f.appendRow(t, chat2, chat.RowInput{Role: "user", Text: "u"})
		f.appendRow(t, chat2, chat.RowInput{Role: "assistant", Text: "main", Meta: chat.RowMeta{Phase: "reply"}})
		partyRow := f.appendRow(t, chat2, chat.RowInput{
			Role: "assistant", Text: "party", Origin: "party", MemberID: "m1", Meta: chat.RowMeta{Phase: "party"},
		})
		badResp := f.submitAction(t, chat2, "regenerate", map[string]any{
			"keepThrough": partyRow.ID,
			"stages":      []map[string]any{{"stage": "party"}},
		}, "party-non-primary-target")
		badResp.expect(t, http.StatusAccepted)
		var badAct httpapi.ActionResponse
		badResp.decode(t, &badAct)
		badView := e2eWaitJobView(t, f, badAct, 5*time.Second)
		if badView.State != "error" || badView.Code != "validation" {
			t.Fatalf("R3 non-primary target job = %+v, want validation error", badView)
		}
		if rows := e2eAllRows(t, f, chat2); len(rows) != 3 {
			t.Fatalf("R3 non-primary target rows = %+v", rows)
		}
	})
}
