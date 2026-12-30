package httpapi_test

import (
	"context"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/promptscope"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/space"
	"chronicles-decree/server/internal/usage"
)

func TestGenerationE2ESendFlow(t *testing.T) {
	f := newE2EFixture(t)
	gate := f.fake.NewGate()
	f.fake.Queue(e2eReply{
		ResponseID: "resp-send-1",
		Events:     []e2eEvent{{Kind: "text", Text: "Hello "}, {Kind: "text", Text: "world"}, {Kind: "usage"}},
		AfterEvent: 1,
		AfterGate:  gate,
	})
	chatID := f.newChat(t, "Send Flow")
	resp, _ := f.openActionSSE(t, chatID, "send", map[string]any{"text": "Hi"}, "send-flow-1")
	assertE2ESSEHeaders(t, resp)

	boundaryReqCount := -1
	frames := readE2EFrames(t, resp, func(fr actionSSEFrame) {
		if fr.Event == "commit" {
			p := e2eFrameData[generation.CommitPayload](t, fr)
			for _, row := range p.Rows {
				if row.Role == "user" && row.Text == "Hi" && boundaryReqCount < 0 {
					boundaryReqCount = f.fake.RequestCount()
				}
			}
		}
		if fr.Event == "delta" {
			gate.Close()
		}
	})
	gate.Close()

	if f.fake.RequestCount() != 1 {
		t.Fatalf("upstream requests = %d, want 1", f.fake.RequestCount())
	}
	if boundaryReqCount != 1 {
		t.Fatalf("upstream requests observed at boundary commit = %d, want 1", boundaryReqCount)
	}
	e2eAssertMonotonicIDs(t, frames)

	startIdx := e2eFindEvent(t, frames, "start")
	firstDelta := -1
	for i, fr := range frames {
		if fr.Event == "delta" {
			firstDelta = i
			break
		}
	}
	if firstDelta < 0 {
		t.Fatalf("missing delta frame: %v", e2eEventNames(frames))
	}
	if startIdx >= firstDelta {
		t.Fatalf("start frame index %d not before first delta %d", startIdx, firstDelta)
	}
	boundaryIdx := e2eFirstCommitIndex(t, frames, func(p generation.CommitPayload) bool {
		return len(p.Rows) == 1 && p.Rows[0].Role == "user" && p.Rows[0].Text == "Hi"
	})
	if boundaryIdx >= firstDelta {
		t.Fatalf("boundary commit index %d not before first delta %d", boundaryIdx, firstDelta)
	}
	assistantCommitIdx := e2eFirstCommitIndex(t, frames, func(p generation.CommitPayload) bool {
		for _, row := range p.Rows {
			if row.Role == "assistant" && row.Text == "Hello world" {
				return true
			}
		}
		return false
	})
	if assistantCommitIdx <= firstDelta {
		t.Fatalf("assistant commit index %d not after first delta %d", assistantCommitIdx, firstDelta)
	}
	assistantCommit := e2eFrameData[generation.CommitPayload](t, frames[assistantCommitIdx])
	var assistantRow generation.EventRow
	for _, row := range assistantCommit.Rows {
		if row.Role == "assistant" && row.Text == "Hello world" {
			assistantRow = row
		}
	}
	if assistantRow.Origin != "" || assistantRow.Meta.Phase != "reply" || assistantRow.Meta.JobID == "" {
		t.Fatalf("assistant commit row = %+v", assistantRow)
	}
	if !e2eHasStageEvent(t, frames, "main", "start") || !e2eHasStageEvent(t, frames, "main", "done") {
		t.Fatalf("stage events = %+v", e2eStagePayloads(t, frames))
	}
	if frames[len(frames)-1].Event != "job_done" {
		t.Fatalf("last frame = %s, want job_done; frames=%v", frames[len(frames)-1].Event, e2eEventNames(frames))
	}
	done := e2eFrameData[generation.JobDonePayload](t, frames[len(frames)-1])
	if done.JobID == "" {
		t.Fatalf("job_done payload = %+v", done)
	}
	provisional, deltas, _ := e2eProvisional(t, frames, "main")
	if provisional != "Hello world" || len(deltas) == 0 {
		t.Fatalf("provisional = %q deltas=%v, want Hello world", provisional, deltas)
	}

	req := f.fake.RequestAt(0)
	if !strings.Contains(req.AllMessageText(), "Hi") {
		t.Fatalf("upstream request missing user text Hi: %s", string(req.RawBody))
	}

	state := f.httpState(t, chatID)
	if len(state.Rows) != 2 {
		t.Fatalf("state rows = %d, want 2: %+v", len(state.Rows), state.Rows)
	}
	userRow, assistantRowHTTP := state.Rows[0], state.Rows[1]
	if userRow.Role != "user" || userRow.Text != "Hi" || userRow.Position != 0 ||
		userRow.Parent != "" || userRow.TurnOrdinal != 0 || userRow.Origin != "" {
		t.Fatalf("state user row = %+v", userRow)
	}
	if assistantRowHTTP.Role != "assistant" || assistantRowHTTP.Text != "Hello world" ||
		assistantRowHTTP.Position != 1000 || assistantRowHTTP.Parent != userRow.ID ||
		assistantRowHTTP.TurnOrdinal != 0 || assistantRowHTTP.Origin != "" ||
		assistantRowHTTP.Meta.Phase != "reply" || assistantRowHTTP.Meta.JobID == "" {
		t.Fatalf("state assistant row = %+v", assistantRowHTTP)
	}
	e2eAssertUsage(t, f, chatID, assistantRowHTTP.Meta.JobID)
}

func TestGenerationE2EReasoningStream(t *testing.T) {
	f := newE2EFixture(t)

	t.Run("reasoning streams before deltas and never commits", func(t *testing.T) {
		chatID := f.newChat(t, "Reasoning Stream")
		gate := f.fake.NewGate()
		f.fake.Queue(e2eReply{
			ResponseID: "resp-reasoning-1",
			Events: []e2eEvent{
				{Kind: "reasoning", Text: "plan "},
				{Kind: "reasoning", Text: "B"},
				{Kind: "text", Text: "Hello"},
				{Kind: "text", Text: " world"},
			},
			AfterEvent: 2,
			AfterGate:  gate,
		})
		resp, _ := f.openActionSSE(t, chatID, "send", map[string]any{"text": "Think"}, "reasoning-send-1")
		assertE2ESSEHeaders(t, resp)

		sawReasoning := false
		frames := readE2EFrames(t, resp, func(fr actionSSEFrame) {
			if fr.Event == "reasoning" && !sawReasoning {
				sawReasoning = true
				gate.Close()
			}
		})
		gate.Close()
		if !sawReasoning {
			t.Fatalf("no reasoning frame: %v", e2eEventNames(frames))
		}
		e2eAssertMonotonicIDs(t, frames)

		reasonText := map[string]string{}
		reasonSeq := map[string][]int64{}
		startIdx := e2eFindEvent(t, frames, "start")
		firstReasoning, lastReasoning, firstDelta := -1, -1, -1
		for i, fr := range frames {
			switch fr.Event {
			case "reasoning":
				if firstReasoning < 0 {
					firstReasoning = i
				}
				lastReasoning = i
				p := e2eFrameData[generation.ReasoningPayload](t, fr)
				if p.Stage != "main" || p.Text == "" {
					t.Fatalf("reasoning payload = %+v", p)
				}
				reasonText[p.Stage] += p.Text
				reasonSeq[p.Stage] = append(reasonSeq[p.Stage], p.Sequence)
			case "delta":
				if firstDelta < 0 {
					firstDelta = i
				}
			}
		}
		if firstReasoning < 0 || firstDelta < 0 {
			t.Fatalf("missing reasoning/delta frames: %v", e2eEventNames(frames))
		}
		if startIdx >= firstReasoning {
			t.Fatalf("start index %d not before first reasoning %d", startIdx, firstReasoning)
		}
		if lastReasoning >= firstDelta {
			t.Fatalf("last reasoning index %d not before first delta %d", lastReasoning, firstDelta)
		}
		if reasonText["main"] != "plan B" {
			t.Fatalf("reasoning text = %q, want plan B", reasonText["main"])
		}
		for i, seq := range reasonSeq["main"] {
			if seq != int64(i+1) {
				t.Fatalf("reasoning sequences = %v, want 1..n", reasonSeq["main"])
			}
		}
		provisional, deltas, _ := e2eProvisional(t, frames, "main")
		if provisional != "Hello world" || len(deltas) == 0 {
			t.Fatalf("provisional = %q deltas=%v, want Hello world", provisional, deltas)
		}
		if !e2eHasStageEvent(t, frames, "main", "done") {
			t.Fatalf("stage events = %+v", e2eStagePayloads(t, frames))
		}
		if frames[len(frames)-1].Event != "job_done" {
			t.Fatalf("last frame = %s, want job_done; frames=%v", frames[len(frames)-1].Event, e2eEventNames(frames))
		}

		for _, row := range e2eCommitRows(t, frames) {
			if row.Text != "Think" && row.Text != "Hello world" {
				t.Fatalf("commit row carries non-visible text: %+v", row)
			}
		}
		rows := f.dbRows(t, chatID)
		if len(rows) != 2 || rows[0].Text != "Think" || rows[1].Text != "Hello world" {
			t.Fatalf("rows = %+v", rows)
		}
		if state := f.httpState(t, chatID); len(state.Rows) != 2 || state.Rows[1].Text != "Hello world" {
			t.Fatalf("state rows = %+v", state.Rows)
		}

		var jobID string
		for _, fr := range frames {
			if fr.Event == "start" {
				jobID = e2eFrameData[generation.StartPayload](t, fr).JobID
				break
			}
		}
		if jobID == "" {
			t.Fatal("missing start job id")
		}
		snap := e2eTerminalSnapshot(t, f, jobID)
		if snap.State != "done" || len(snap.Reasoning) != 0 {
			t.Fatalf("terminal snapshot = state %s reasoning %+v", snap.State, snap.Reasoning)
		}
	})

	t.Run("cancel clears reasoning without committing it", func(t *testing.T) {
		chatID := f.newChat(t, "Reasoning Cancel")
		gate := f.fake.NewGate()
		f.fake.Queue(e2eReply{
			ResponseID: "resp-reasoning-cancel",
			Events: []e2eEvent{
				{Kind: "reasoning", Text: "deep thought"},
				{Kind: "text", Text: "never visible"},
			},
			AfterEvent: 1,
			AfterGate:  gate,
		})
		resp, _ := f.openActionSSE(t, chatID, "send", map[string]any{"text": "Cancel thinking"}, "reasoning-cancel-1")

		var cancelAct httpapi.ActionResponse
		sawReasoning := false
		frames := readE2EFrames(t, resp, func(fr actionSSEFrame) {
			if fr.Event != "reasoning" || sawReasoning {
				return
			}
			sawReasoning = true
			cr := f.submitAction(t, chatID, "cancel", map[string]any{}, "reasoning-cancel-cancel")
			cr.expect(t, http.StatusAccepted)
			cr.decode(t, &cancelAct)
		})
		gate.Close()
		if !sawReasoning {
			t.Fatalf("no reasoning frame before cancel: %v", e2eEventNames(frames))
		}
		if cancelAct.Outcome["cancel_requested"] != true {
			t.Fatalf("cancel action = %+v", cancelAct)
		}
		if last := frames[len(frames)-1].Event; last != "cancelled" {
			t.Fatalf("last frame = %s, want cancelled; frames=%v", last, e2eEventNames(frames))
		}
		if !e2eHasStageEvent(t, frames, "main", "remove") {
			t.Fatalf("missing main remove after reasoning cancel: %+v", e2eStagePayloads(t, frames))
		}
		reasonIdx := e2eFindEvent(t, frames, "reasoning")
		stageIdx := -1
		for i, fr := range frames {
			if fr.Event != "stage" {
				continue
			}
			p := e2eFrameData[generation.StagePayload](t, fr)
			if p.Stage == "main" && (p.State == "remove" || p.State == "done" || p.State == "error") {
				stageIdx = i
				break
			}
		}
		if stageIdx < 0 || reasonIdx >= stageIdx {
			t.Fatalf("reasoning index %d not before main stage terminal %d: %v", reasonIdx, stageIdx, e2eEventNames(frames))
		}
		for _, row := range e2eCommitRows(t, frames) {
			if strings.Contains(row.Text, "deep thought") || strings.Contains(row.Text, "never visible") {
				t.Fatalf("reasoning/visible text leaked into commit row: %+v", row)
			}
		}
		rows := f.dbRows(t, chatID)
		if len(rows) != 1 || rows[0].Role != "user" || rows[0].Text != "Cancel thinking" {
			t.Fatalf("rows after reasoning cancel = %+v", rows)
		}
		var jobID string
		for _, fr := range frames {
			if fr.Event == "start" {
				jobID = e2eFrameData[generation.StartPayload](t, fr).JobID
				break
			}
		}
		if jobID == "" {
			t.Fatal("missing start job id")
		}
		snap := e2eTerminalSnapshot(t, f, jobID)
		if snap.State != "cancelled" || len(snap.Reasoning) != 0 {
			t.Fatalf("terminal snapshot = state %s reasoning %+v", snap.State, snap.Reasoning)
		}
	})
}

func TestGenerationE2EPreDeltaFailureBoundary(t *testing.T) {
	f := newE2EFixture(t)

	t.Run("non-retryable status error has no boundary", func(t *testing.T) {
		f.fake.Queue(e2eReply{Status: http.StatusUnauthorized})
		chatID := f.newChat(t, "Fail 401")
		resp, _ := f.openActionSSE(t, chatID, "send", map[string]any{"text": "Hi"}, "fail-401")
		frames := readE2EFrames(t, resp, nil)
		for _, fr := range frames {
			switch fr.Event {
			case "start", "commit", "delta":
				t.Fatalf("failed pre-delta send emitted %s: %v", fr.Event, e2eEventNames(frames))
			}
		}
		if len(frames) == 0 || frames[len(frames)-1].Event != "error" {
			t.Fatalf("frames = %v, want terminal error", e2eEventNames(frames))
		}
		errPayload := e2eFrameData[generation.ErrorPayload](t, frames[len(frames)-1])
		if errPayload.Code != "upstream" || errPayload.Error == "" {
			t.Fatalf("error payload = %+v", errPayload)
		}
		if snap := e2eTerminalSnapshot(t, f, errPayload.JobID); snap.MessageID != "" {
			t.Fatalf("replay names message %q of a refused send", snap.MessageID)
		}
		if rows := f.dbRows(t, chatID); len(rows) != 0 {
			t.Fatalf("rows after pre-delta failure = %+v, want none", rows)
		}
		if state := f.httpState(t, chatID); len(state.Rows) != 0 {
			t.Fatalf("state rows after pre-delta failure = %+v, want none", state.Rows)
		}
	})

	t.Run("400 non-SSE maps to GET job terminal error", func(t *testing.T) {
		f.fake.Queue(e2eReply{Status: http.StatusBadRequest})
		chatID := f.newChat(t, "Fail 400")
		resp := f.submitAction(t, chatID, "send", map[string]any{"text": "Hi"}, "fail-400")
		resp.expect(t, http.StatusAccepted)
		var act httpapi.ActionResponse
		resp.decode(t, &act)
		if act.ID == "" || act.JobID == "" {
			t.Fatalf("400 send action = %+v", act)
		}
		var view httpapi.JobResponse
		e2eWaitFor(t, 5*time.Second, "job error", func() bool {
			jr := f.h.jsonReq(t, f.client, http.MethodGet, "/jobs/"+act.JobID, nil)
			if jr.Status != http.StatusOK {
				return false
			}
			var got httpapi.JobResponse
			jr.decode(t, &got)
			view = got
			return got.State == "error"
		})
		if view.Code != "upstream" || view.Error == "" {
			t.Fatalf("job view = %+v", view)
		}
		if rows := f.dbRows(t, chatID); len(rows) != 0 {
			t.Fatalf("rows after 400 failure = %+v, want none", rows)
		}
	})

	t.Run("retryable 429 emits throttled before start and succeeds once", func(t *testing.T) {
		openGate := f.fake.NewGate()
		f.fake.Queue(
			e2eReply{Status: http.StatusTooManyRequests, RetryAfter: "0"},
			e2eReply{
				ResponseID:  "resp-retry-1",
				BeforeFirst: openGate,
				Events:      []e2eEvent{{Kind: "text", Text: "After retry"}},
			},
		)
		chatID := f.newChat(t, "Retry 429")
		before := f.fake.RequestCount()
		resp, _ := f.openActionSSE(t, chatID, "send", map[string]any{"text": "Retry me"}, "retry-1")
		openGate.Close()
		frames := readE2EFrames(t, resp, nil)
		if got := f.fake.RequestCount() - before; got != 2 {
			t.Fatalf("upstream calls = %d, want 2", got)
		}
		throttledIdx := e2eFindEvent(t, frames, "throttled")
		startIdx := e2eFindEvent(t, frames, "start")
		if throttledIdx >= startIdx {
			t.Fatalf("throttled index %d not before start %d", throttledIdx, startIdx)
		}
		throttled := e2eFrameData[generation.ThrottledPayload](t, frames[throttledIdx])
		if throttled.Attempt != 1 || throttled.Network || throttled.RetryAfter != 0 {
			t.Fatalf("throttled payload = %+v", throttled)
		}
		commits := e2eCommitPayloads(t, frames)
		userCommits, assistantCommits := 0, 0
		for _, p := range commits {
			for _, row := range p.Rows {
				if row.Role == "user" && row.Text == "Retry me" {
					userCommits++
				}
				if row.Role == "assistant" && row.Text == "After retry" {
					assistantCommits++
				}
			}
		}
		if userCommits != 1 || assistantCommits != 1 {
			t.Fatalf("boundary/reply commits = %d/%d, want 1/1", userCommits, assistantCommits)
		}
		if frames[len(frames)-1].Event != "job_done" {
			t.Fatalf("last frame = %s, want job_done", frames[len(frames)-1].Event)
		}
		rows := f.dbRows(t, chatID)
		if len(rows) != 2 || rows[0].Role != "user" || rows[1].Role != "assistant" || rows[1].Text != "After retry" {
			t.Fatalf("rows after retry = %+v", rows)
		}
	})

	t.Run("post-delta error commits partial without retry", func(t *testing.T) {
		openGate := f.fake.NewGate()
		f.fake.Queue(e2eReply{
			ResponseID:  "resp-post-delta-1",
			BeforeFirst: openGate,
			Events: []e2eEvent{
				{Kind: "text", Text: "Partial"},
				{Kind: "error", Text: "upstream exploded"},
			},
		})
		chatID := f.newChat(t, "Post Delta Error")
		before := f.fake.RequestCount()
		resp, _ := f.openActionSSE(t, chatID, "send", map[string]any{"text": "Post delta"}, "post-delta-1")
		openGate.Close()
		frames := readE2EFrames(t, resp, nil)
		if got := f.fake.RequestCount() - before; got != 1 {
			t.Fatalf("upstream calls after delta = %d, want 1", got)
		}
		if frames[len(frames)-1].Event != "job_done" {
			t.Fatalf("last frame = %s, want job_done", frames[len(frames)-1].Event)
		}
		startIdx := e2eFindEvent(t, frames, "start")
		startPayload := e2eFrameData[generation.StartPayload](t, frames[startIdx])
		jr := f.h.jsonReq(t, f.client, http.MethodGet, "/jobs/"+startPayload.JobID, nil)
		jr.expect(t, http.StatusOK)
		var job httpapi.JobResponse
		jr.decode(t, &job)
		if job.State != "done" || len(job.AttemptErrors) == 0 || job.AttemptErrors[0].Stage != "main" {
			t.Fatalf("job view = %+v", job)
		}
		rows := f.dbRows(t, chatID)
		if len(rows) != 2 {
			t.Fatalf("rows = %d, want 2: %+v", len(rows), rows)
		}
		if rows[0].Role != "user" || rows[0].Text != "Post delta" {
			t.Fatalf("boundary row = %+v", rows[0])
		}
		if rows[1].Role != "assistant" || rows[1].Text != "Partial" ||
			rows[1].Meta.Phase != "reply" || rows[1].Origin != "" {
			t.Fatalf("partial assistant row = %+v", rows[1])
		}
	})
}

type e2eImageCall struct {
	actionType string
	prompt     string
	mode       string
	jobID      string
}

type e2eRecordingImageExecutor struct {
	mu    sync.Mutex
	calls []e2eImageCall
	done  chan struct{}
}

func newE2ERecordingImageExecutor() *e2eRecordingImageExecutor {
	return &e2eRecordingImageExecutor{done: make(chan struct{}, 8)}
}

func (e *e2eRecordingImageExecutor) Run(_ context.Context, job *generation.JobHandle) (map[string]any, error) {
	payload := job.Payload()
	call := e2eImageCall{
		actionType: job.ActionType(),
		jobID:      job.ID(),
		prompt:     stringField(payload, "prompt"),
		mode:       stringField(payload, "mode"),
	}
	e.mu.Lock()
	e.calls = append(e.calls, call)
	e.mu.Unlock()
	select {
	case e.done <- struct{}{}:
	default:
	}
	job.EmitArtifact("image", map[string]any{"image_id": "img_e2e"})
	return map[string]any{"image_id": "img_e2e"}, nil
}

func stringField(m map[string]any, key string) string {
	v, _ := m[key].(string)
	return v
}

func (e *e2eRecordingImageExecutor) snapshot() []e2eImageCall {
	e.mu.Lock()
	defer e.mu.Unlock()
	return append([]e2eImageCall(nil), e.calls...)
}

func TestGenerationE2ETransformsAndCommands(t *testing.T) {
	f := newE2EFixture(t)
	imgExec := newE2ERecordingImageExecutor()
	if err := f.sp.Generation.ReplaceExecutor(generation.KindImage, imgExec); err != nil {
		t.Fatalf("ReplaceExecutor image: %v", err)
	}

	// Image tag split across deltas stays hidden while streaming and executes
	// /image once after commit.
	imgChat := f.newChat(t, "Image Tag Chat")
	openGate := f.fake.NewGate()
	f.fake.Queue(e2eReply{
		ResponseID:  "resp-image-tag",
		BeforeFirst: openGate,
		Events: []e2eEvent{
			{Kind: "text", Text: `Hello <image alt="x">a `},
			{Kind: "text", Text: `cat</image> done`},
		},
	})
	resp, _ := f.openActionSSE(t, imgChat, "send", map[string]any{"text": "Generate image"}, "image-tag-send")
	openGate.Close()
	frames := readE2EFrames(t, resp, nil)
	if frames[len(frames)-1].Event != "job_done" {
		t.Fatalf("last frame = %s, want job_done", frames[len(frames)-1].Event)
	}
	provisional, deltas, _ := e2eProvisional(t, frames, "main")
	for _, d := range deltas {
		if strings.Contains(d, "<image") || strings.Contains(d, "a cat") || strings.Contains(d, "</image>") {
			t.Fatalf("delta leaked hidden image markup: %q (all=%v)", d, deltas)
		}
	}
	if provisional != "Hello  done" {
		t.Fatalf("provisional = %q, want %q", provisional, "Hello  done")
	}
	rows := f.dbRows(t, imgChat)
	if len(rows) != 2 || rows[1].Role != "assistant" {
		t.Fatalf("rows after image tag = %+v", rows)
	}
	if rows[1].Text != "Hello  done" {
		t.Fatalf("committed visible text = %q, want %q", rows[1].Text, "Hello  done")
	}
	if strings.Contains(rows[1].Text, "<image") || strings.Contains(rows[1].Text, "a cat") {
		t.Fatalf("committed row leaked image markup: %q", rows[1].Text)
	}
	select {
	case <-imgExec.done:
	case <-time.After(5 * time.Second):
		t.Fatal("fake image executor was not called")
	}
	owner := generation.Owner{Kind: generation.OwnerChat, ID: imgChat}
	e2eWaitFor(t, 5*time.Second, "image action settled", func() bool {
		active, err := f.sp.Generation.ListActiveActions(f.ctx, owner)
		if err != nil {
			t.Fatalf("ListActiveActions: %v", err)
		}
		return len(active) == 0 && len(f.sp.Generation.ActiveJobsForOwner(owner)) == 0
	})
	calls := imgExec.snapshot()
	if len(calls) != 1 {
		t.Fatalf("image executor calls = %d, want 1: %+v", len(calls), calls)
	}
	if calls[0].actionType != "image" || calls[0].prompt != "a cat" || calls[0].mode != "scene" {
		t.Fatalf("image executor call = %+v", calls[0])
	}

	// Preplan response extracts /lastreply self onto the committed main row once.
	planChat := f.newChat(t, "Preplan Chat")
	openGate = f.fake.NewGate()
	f.fake.Queue(e2eReply{
		ResponseID:  "resp-preplan",
		BeforeFirst: openGate,
		Events:      []e2eEvent{{Kind: "text", Text: `<preplan>go</preplan>Visible reply`}},
	})
	resp, _ = f.openActionSSE(t, planChat, "send", map[string]any{"text": "Plan please"}, "preplan-send")
	openGate.Close()
	planFrames := readE2EFrames(t, resp, nil)
	if planFrames[len(planFrames)-1].Event != "job_done" {
		t.Fatalf("last frame = %s, want job_done", planFrames[len(planFrames)-1].Event)
	}
	planProvisional, planDeltas, _ := e2eProvisional(t, planFrames, "main")
	if planProvisional != "Visible reply" {
		t.Fatalf("preplan provisional = %q, want Visible reply; deltas=%v", planProvisional, planDeltas)
	}
	for _, d := range planDeltas {
		if strings.Contains(d, "<preplan>") {
			t.Fatalf("delta leaked preplan markup: %v", planDeltas)
		}
	}
	planRows := f.dbRows(t, planChat)
	if len(planRows) != 2 || planRows[1].Text != "Visible reply" || planRows[1].Meta.Phase != "reply" {
		t.Fatalf("preplan rows = %+v", planRows)
	}
	mainRow := chatRowByID(t, f.sp, planChat, planRows[1].ID)
	if mainRow.Summary != "go" || mainRow.Revision != 2 {
		t.Fatalf("main row summary/revision = %q/%d, want go/2", mainRow.Summary, mainRow.Revision)
	}

	// <db> tag body executes once after commit when the toggle is enabled.
	dbChat := f.newChat(t, "DB Tag Chat")
	if _, err := f.sp.Chat.AppendRow(f.ctx, dbChat, chat.RowInput{Role: "user", Text: "Seed question"}); err != nil {
		t.Fatalf("seed user: %v", err)
	}
	seedAssistant := f.appendRow(t, dbChat, chat.RowInput{
		Role: "assistant", Text: "Seed reply", Meta: chat.RowMeta{Phase: "reply"},
	})
	openGate = f.fake.NewGate()
	f.fake.Queue(e2eReply{
		ResponseID:  "resp-db-on",
		BeforeFirst: openGate,
		Events: []e2eEvent{{
			Kind: "text",
			Text: `Hello <db>/summary ` + seedAssistant.ID + ` tagged summary</db> world`,
		}},
	})
	resp, _ = f.openActionSSE(t, dbChat, "send", map[string]any{"text": "DB on"}, "db-on-send")
	openGate.Close()
	dbFrames := readE2EFrames(t, resp, nil)
	if dbFrames[len(dbFrames)-1].Event != "job_done" {
		t.Fatalf("last frame = %s, want job_done", dbFrames[len(dbFrames)-1].Event)
	}
	dbProvisional, dbDeltas, _ := e2eProvisional(t, dbFrames, "main")
	for _, d := range dbDeltas {
		if strings.Contains(d, "<db>") || strings.Contains(d, "</db>") {
			t.Fatalf("delta leaked db markup: %v", dbDeltas)
		}
	}
	if dbProvisional != "Hello  world" {
		t.Fatalf("db provisional = %q, want %q", dbProvisional, "Hello  world")
	}
	dbRows := f.dbRows(t, dbChat)
	if len(dbRows) != 4 {
		t.Fatalf("db chat rows = %d, want 4", len(dbRows))
	}
	if dbRows[3].Role != "assistant" || dbRows[3].Text != "Hello  world" || dbRows[3].Summary != "" {
		t.Fatalf("db main row = %+v", dbRows[3])
	}
	updatedSeed := chatRowByID(t, f.sp, dbChat, seedAssistant.ID)
	if updatedSeed.Summary != "tagged summary" || updatedSeed.Revision != 2 {
		t.Fatalf("seeded row summary/revision = %q/%d, want tagged summary/2",
			updatedSeed.Summary, updatedSeed.Revision)
	}

	// With actions.toggles.db=false the body is stripped but never executed.
	patched := f.patchSettings(t, dbChat, map[string]any{"actions.toggles.db": false})
	if v, ok := patched.Settings.Values["actions.toggles.db"].(bool); !ok || v {
		t.Fatalf("actions.toggles.db = %#v, want false", patched.Settings.Values["actions.toggles.db"])
	}
	openGate = f.fake.NewGate()
	f.fake.Queue(e2eReply{
		ResponseID:  "resp-db-off",
		BeforeFirst: openGate,
		Events: []e2eEvent{{
			Kind: "text",
			Text: `Hi <db>/lastreply self db summary</db> there`,
		}},
	})
	resp, _ = f.openActionSSE(t, dbChat, "send", map[string]any{"text": "DB off"}, "db-off-send")
	openGate.Close()
	offFrames := readE2EFrames(t, resp, nil)
	if offFrames[len(offFrames)-1].Event != "job_done" {
		t.Fatalf("last frame = %s, want job_done", offFrames[len(offFrames)-1].Event)
	}
	offRows := f.dbRows(t, dbChat)
	if len(offRows) != 6 {
		t.Fatalf("db chat rows after off send = %d, want 6", len(offRows))
	}
	offMain := offRows[5]
	if offMain.Role != "assistant" || offMain.Text != "Hi  there" {
		t.Fatalf("db-off main row = %+v", offMain)
	}
	if offMain.Summary != "" || offMain.Revision != 1 {
		t.Fatalf("db-off main row summary/revision = %q/%d, want empty/1", offMain.Summary, offMain.Revision)
	}
	if stillSeed := chatRowByID(t, f.sp, dbChat, seedAssistant.ID); stillSeed.Summary != "tagged summary" {
		t.Fatalf("seed summary changed on disabled db: %q", stillSeed.Summary)
	}
}

func TestGenerationE2EContinueAndRegenerate(t *testing.T) {
	f := newE2EFixture(t)

	t.Run("continue extends the reply as a new variant", func(t *testing.T) {
		chatID := f.newChat(t, "Continue Chat")
		user := f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "First message"})
		// Command markup already in the reply must not run again.
		original := "First reply <db>/summary " + user.ID + " stale</db> goes"
		first := f.appendRow(t, chatID, chat.RowInput{
			Role: "assistant", Text: original, Meta: chat.RowMeta{Phase: "reply"},
		})
		f.fake.Queue(e2eReply{
			ResponseID: "resp-continue",
			Events:     []e2eEvent{{Kind: "text", Text: "on <db>/lastreply self fresh</db>and on."}},
		})
		before := f.fake.RequestCount()
		resp, _ := f.openActionSSE(t, chatID, "continue", map[string]any{}, "continue-1")
		frames := readE2EFrames(t, resp, nil)
		if frames[len(frames)-1].Event != "job_done" {
			t.Fatalf("last frame = %s, want job_done", frames[len(frames)-1].Event)
		}
		start := e2eFrameData[generation.StartPayload](t, frames[e2eFindEvent(t, frames, "start")])
		if start.ExtendRowID != first.ID || start.PrimaryPosition != first.Position {
			t.Fatalf("start = %+v", start)
		}
		if snap := e2eTerminalSnapshot(t, f, start.JobID); snap.ExtendRowID != first.ID {
			t.Fatalf("snapshot extend_row_id = %q, want %q", snap.ExtendRowID, first.ID)
		}
		want := original + " on and on."
		commits := e2eCommitRows(t, frames)
		if len(commits) != 1 || commits[0].ID != first.ID || commits[0].Text != want {
			t.Fatalf("commits = %+v", commits)
		}
		rows := f.dbRows(t, chatID)
		if len(rows) != 2 || rows[0].Summary != "" {
			t.Fatalf("rows after continue = %+v", rows)
		}
		got := rows[1]
		if got.ID != first.ID || got.Text != want || got.Meta.Phase != "reply" || got.Meta.JobID == "" ||
			got.Summary != "fresh" || got.VariantIndex != 1 || len(got.Variants) != 2 || got.Variants[0] != original {
			t.Fatalf("extended row = %+v", got)
		}
		if req := f.fake.RequestAt(before); !strings.Contains(req.AllMessageText(), "First reply") {
			t.Fatalf("continue prompt missing prior assistant text: %s", req.AllMessageText())
		}
	})

	t.Run("failed continue leaves the reply unchanged", func(t *testing.T) {
		chatID := f.newChat(t, "Continue Fail")
		f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "Hi"})
		first := f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "Original", Meta: chat.RowMeta{Phase: "reply"}})
		f.fake.Queue(e2eReply{Status: http.StatusBadRequest})
		resp, _ := f.openActionSSE(t, chatID, "continue", map[string]any{}, "continue-fail")
		frames := readE2EFrames(t, resp, nil)
		if frames[len(frames)-1].Event != "error" {
			t.Fatalf("last frame = %s, want error", frames[len(frames)-1].Event)
		}
		rows := f.dbRows(t, chatID)
		if len(rows) != 2 || rows[1].Text != "Original" || rows[1].Revision != first.Revision || len(rows[1].Variants) != 0 {
			t.Fatalf("rows after failed continue = %+v", rows)
		}
		if len(f.sp.Chat.Stages(chatID)) != 0 {
			t.Fatal("failed continue left a reservation")
		}
	})

	t.Run("stopped continue keeps the written text", func(t *testing.T) {
		chatID := f.newChat(t, "Continue Stop")
		f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "Hi"})
		f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "Original", Meta: chat.RowMeta{Phase: "reply"}})
		hold := f.fake.NewGate()
		f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: " plus part"}, {Kind: "text", Text: " never"}}, AfterEvent: 1, AfterGate: hold})
		resp, _ := f.openActionSSE(t, chatID, "continue", map[string]any{}, "continue-stop")
		canceled := false
		frames := readE2EFrames(t, resp, func(fr actionSSEFrame) {
			if fr.Event == "delta" && !canceled {
				canceled = true
				f.submitAction(t, chatID, "cancel", map[string]any{}, "continue-stop-cancel").expect(t, http.StatusAccepted)
			}
		})
		hold.Close()
		if frames[len(frames)-1].Event != "cancelled" {
			t.Fatalf("last frame = %s, want cancelled", frames[len(frames)-1].Event)
		}
		rows := f.dbRows(t, chatID)
		if len(rows) != 2 || rows[1].Text != "Original plus part" || len(rows[1].Variants) != 2 || rows[1].Variants[0] != "Original" {
			t.Fatalf("rows after stopped continue = %+v", rows)
		}
	})

	t.Run("regenerate keepThrough boundary deletes tail and commits reply", func(t *testing.T) {
		chatID := f.newChat(t, "R2 Chat")
		boundary := f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "Turn one"})
		_ = f.appendRow(t, chatID, chat.RowInput{
			Role: "assistant", Text: "Old reply one", Meta: chat.RowMeta{Phase: "reply"},
		})
		_ = f.appendRow(t, chatID, chat.RowInput{
			Role: "assistant", Text: "Old reply two", Meta: chat.RowMeta{Phase: "reply"},
		})
		openGate := f.fake.NewGate()
		f.fake.Queue(e2eReply{
			ResponseID:  "resp-r2",
			BeforeFirst: openGate,
			Events:      []e2eEvent{{Kind: "text", Text: "Regenerated reply"}},
		})
		before := f.fake.RequestCount()
		resp, _ := f.openActionSSE(t, chatID, "regenerate", map[string]any{"keepThrough": boundary.ID, "direction": " Make it rain. "}, "r2-1")
		openGate.Close()
		frames := readE2EFrames(t, resp, nil)
		if frames[len(frames)-1].Event != "job_done" {
			t.Fatalf("last frame = %s, want job_done", frames[len(frames)-1].Event)
		}
		rows := f.dbRows(t, chatID)
		if len(rows) != 2 {
			t.Fatalf("rows after R2 = %d, want 2: %+v", len(rows), rows)
		}
		if rows[0].ID != boundary.ID || rows[0].Role != "user" || rows[0].Text != "Turn one" {
			t.Fatalf("boundary row after R2 = %+v", rows[0])
		}
		reply := rows[1]
		if reply.Role != "assistant" || reply.Text != "Regenerated reply" ||
			reply.Meta.Phase != "reply" || reply.Origin != "" ||
			reply.Parent != boundary.ID || reply.Position != 1000 || reply.TurnOrdinal != 0 {
			t.Fatalf("R2 reply row = %+v", reply)
		}
		req := f.fake.RequestAt(before)
		msgs := req.AllMessageText()
		if !strings.Contains(msgs, "Turn one") || strings.Contains(msgs, "Old reply") {
			t.Fatalf("R2 prompt messages = %q", msgs)
		}
		if !strings.Contains(msgs, "Make it rain.\nTurn one") {
			t.Fatalf("R2 direction does not close the instructions: %q", msgs)
		}
	})

	t.Run("empty-tail regenerate commits reply without new user row", func(t *testing.T) {
		chatID := f.newChat(t, "R5 Chat")
		boundary := f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "Boundary only"})
		openGate := f.fake.NewGate()
		f.fake.Queue(e2eReply{
			ResponseID:  "resp-r5",
			BeforeFirst: openGate,
			Events:      []e2eEvent{{Kind: "text", Text: "Tail reply"}},
		})
		before := f.fake.RequestCount()
		resp, _ := f.openActionSSE(t, chatID, "regenerate", map[string]any{}, "r5-1")
		openGate.Close()
		frames := readE2EFrames(t, resp, nil)
		if frames[len(frames)-1].Event != "job_done" {
			t.Fatalf("last frame = %s, want job_done", frames[len(frames)-1].Event)
		}
		rows := f.dbRows(t, chatID)
		if len(rows) != 2 {
			t.Fatalf("rows after R5 = %d, want 2: %+v", len(rows), rows)
		}
		userCount := 0
		for _, row := range rows {
			if row.Role == "user" {
				userCount++
			}
		}
		if userCount != 1 || rows[0].ID != boundary.ID {
			t.Fatalf("R5 changed boundaries: %+v", rows)
		}
		reply := rows[1]
		if reply.Role != "assistant" || reply.Text != "Tail reply" || reply.Meta.Phase != "reply" ||
			reply.Parent != boundary.ID || reply.Position != 1000 || reply.TurnOrdinal != 0 {
			t.Fatalf("R5 reply row = %+v", reply)
		}
		req := f.fake.RequestAt(before)
		if !strings.Contains(req.AllMessageText(), "Boundary only") {
			t.Fatalf("R5 prompt missing boundary: %s", req.AllMessageText())
		}
	})
}

func TestGenerationE2EPartyAndUniverse(t *testing.T) {
	f := newE2EFixture(t)
	alice, err := f.sp.Characters.Create(f.ctx, character.SheetInput{Name: "Alice"})
	if err != nil {
		t.Fatalf("create Alice: %v", err)
	}
	bob, err := f.sp.Characters.Create(f.ctx, character.SheetInput{Name: "Bob"})
	if err != nil {
		t.Fatalf("create Bob: %v", err)
	}

	t.Run("individual party plus universe grouped keeps primary", func(t *testing.T) {
		chatID := f.newChat(t, "Party Individual")
		user := f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "Scene start"})
		main := f.appendRow(t, chatID, chat.RowInput{
			Role: "assistant", Text: "Main reply", Author: "E2E World",
			Meta: chat.RowMeta{Phase: "reply"},
		})
		party := f.putParty(t, chatID, "parallel", "grouped",
			[]map[string]any{e2ePartyMember("Alice", alice.ID, true, []string{"probability:1"})})
		aliceID := party.Members[0].ID
		openGate := f.fake.NewGate()
		f.fake.Queue(
			e2eReply{
				ResponseID:  "resp-party-1",
				BeforeFirst: openGate,
				Events:      []e2eEvent{{Kind: "text", Text: `<turn character="Alice">Hello there</turn>`}},
			},
			e2eReply{
				ResponseID: "resp-universe-1",
				Events:     []e2eEvent{{Kind: "text", Text: "The world stirs."}},
			},
		)
		resp, _ := f.openActionSSE(t, chatID, "party", map[string]any{}, "party-ind-1")
		openGate.Close()
		frames := readE2EFrames(t, resp, nil)
		if frames[len(frames)-1].Event != "job_done" {
			t.Fatalf("last frame = %s, want job_done", frames[len(frames)-1].Event)
		}
		partyStage := promptscope.StageParty(aliceID)
		universeStage := promptscope.StageUniverse(1)
		if !e2eHasStageEvent(t, frames, partyStage, "done") {
			t.Fatalf("party stage events missing done for %s: %+v", partyStage, e2eStagePayloads(t, frames))
		}
		if !e2eHasStageEvent(t, frames, universeStage, "done") {
			t.Fatalf("universe stage events missing done for %s: %+v", universeStage, e2eStagePayloads(t, frames))
		}
		if got := f.fake.LastRequest().AllMessageText(); !strings.Contains(got, "Hello there") {
			t.Fatalf("universe request missing the party reply: %q", got)
		}
		commits := e2eCommitRows(t, frames)
		var partyRow, universeRow *generation.EventRow
		for i := range commits {
			row := commits[i]
			if row.Role == "user" {
				t.Fatalf("party action committed a user row: %+v", row)
			}
			if row.Origin == "party" {
				cp := row
				partyRow = &cp
			}
			if row.Origin == "universe" {
				cp := row
				universeRow = &cp
			}
		}
		if partyRow == nil || partyRow.MemberID != aliceID || partyRow.Author != "Alice" ||
			partyRow.Text != "Hello there" || partyRow.Meta.Phase != "party" || partyRow.Meta.JobID == "" {
			t.Fatalf("party commit row = %+v", partyRow)
		}
		if universeRow == nil || universeRow.MemberID != "" || universeRow.Author != "E2E World" ||
			universeRow.Text != "The world stirs." || universeRow.Meta.Phase != "universe" ||
			universeRow.Meta.JobID == "" {
			t.Fatalf("universe commit row = %+v", universeRow)
		}
		rows := f.dbRows(t, chatID)
		if len(rows) != 4 {
			t.Fatalf("rows after party = %d, want 4: %+v", len(rows), rows)
		}
		if rows[0].ID != user.ID || rows[1].ID != main.ID || rows[1].Text != "Main reply" ||
			rows[1].Origin != "" || rows[1].Meta.Phase != "reply" || rows[1].Revision != main.Revision {
			t.Fatalf("primary row mutated: %+v", rows[:2])
		}
		if rows[2].Origin != "party" || rows[2].MemberID != aliceID ||
			rows[2].Position <= rows[1].Position || rows[2].Parent != user.ID || rows[2].TurnOrdinal != 0 {
			t.Fatalf("party row = %+v", rows[2])
		}
		if rows[3].Origin != "universe" || rows[3].Position <= rows[2].Position ||
			rows[3].Parent != user.ID || rows[3].TurnOrdinal != 0 {
			t.Fatalf("universe row = %+v", rows[3])
		}
	})

	t.Run("OFFSTAGE drops party row and clears presence", func(t *testing.T) {
		chatID := f.newChat(t, "Party Offstage")
		user := f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "Offstage scene"})
		main := f.appendRow(t, chatID, chat.RowInput{
			Role: "assistant", Text: "Main stays", Meta: chat.RowMeta{Phase: "reply"},
		})
		party := f.putParty(t, chatID, "parallel", "off",
			[]map[string]any{e2ePartyMember("Alice", alice.ID, true, []string{"probability:1"})})
		aliceID := party.Members[0].ID
		openGate := f.fake.NewGate()
		f.fake.Queue(e2eReply{
			ResponseID:  "resp-offstage",
			BeforeFirst: openGate,
			Events:      []e2eEvent{{Kind: "text", Text: `<turn character="Alice">OFFSTAGE</turn>`}},
		})
		resp, _ := f.openActionSSE(t, chatID, "party", map[string]any{}, "party-off-1")
		openGate.Close()
		frames := readE2EFrames(t, resp, nil)
		if frames[len(frames)-1].Event != "job_done" {
			t.Fatalf("last frame = %s, want job_done", frames[len(frames)-1].Event)
		}
		if !e2eHasStageEvent(t, frames, promptscope.StageParty(aliceID), "remove") {
			t.Fatalf("OFFSTAGE stage events = %+v", e2eStagePayloads(t, frames))
		}
		for _, row := range e2eCommitRows(t, frames) {
			if row.Origin == "party" {
				t.Fatalf("OFFSTAGE committed a party row: %+v", row)
			}
		}
		rows := f.dbRows(t, chatID)
		if len(rows) != 2 || rows[0].ID != user.ID || rows[1].ID != main.ID || rows[1].Text != "Main stays" {
			t.Fatalf("rows after OFFSTAGE = %+v", rows)
		}
		gotParty, err := f.sp.Party.Get(f.ctx, chatID)
		if err != nil {
			t.Fatalf("Party.Get: %v", err)
		}
		if len(gotParty.Members) != 1 || gotParty.Members[0].ID != aliceID || gotParty.Members[0].Present {
			t.Fatalf("party presence after OFFSTAGE = %+v", gotParty.Members)
		}
	})

	t.Run("grouped output commits one row per member in order", func(t *testing.T) {
		chatID := f.newChat(t, "Party Grouped")
		_ = f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "Grouped scene"})
		main := f.appendRow(t, chatID, chat.RowInput{
			Role: "assistant", Text: "Main grouped", Meta: chat.RowMeta{Phase: "reply"},
		})
		party := f.putParty(t, chatID, "grouped", "off", []map[string]any{
			e2ePartyMember("Alice", alice.ID, true, []string{"probability:1"}),
			e2ePartyMember("Bob", bob.ID, true, []string{"probability:1"}),
		})
		aliceID, bobID := party.Members[0].ID, party.Members[1].ID
		openGate := f.fake.NewGate()
		f.fake.Queue(e2eReply{
			ResponseID:  "resp-grouped",
			BeforeFirst: openGate,
			Events: []e2eEvent{{
				Kind: "text",
				Text: `<turn character="Alice">one</turn><turn character="Bob">two</turn>`,
			}},
		})
		resp, _ := f.openActionSSE(t, chatID, "party", map[string]any{}, "party-group-1")
		openGate.Close()
		frames := readE2EFrames(t, resp, nil)
		if frames[len(frames)-1].Event != "job_done" {
			t.Fatalf("last frame = %s, want job_done", frames[len(frames)-1].Event)
		}
		commits := e2eCommitRows(t, frames)
		if len(commits) != 2 {
			t.Fatalf("grouped commits = %+v, want 2", commits)
		}
		first, second := commits[0], commits[1]
		if first.Origin != "party" || first.MemberID != aliceID || first.Author != "Alice" ||
			first.Text != "one" || first.Meta.Phase != "party" || first.Position != 2000 {
			t.Fatalf("grouped first row = %+v", first)
		}
		if second.Origin != "party" || second.MemberID != bobID || second.Author != "Bob" ||
			second.Text != "two" || second.Meta.Phase != "party" || second.Position != 2001 {
			t.Fatalf("grouped second row = %+v", second)
		}
		rows := f.dbRows(t, chatID)
		if len(rows) != 4 || rows[1].ID != main.ID ||
			rows[2].MemberID != aliceID || rows[3].MemberID != bobID ||
			rows[2].Position != 2000 || rows[3].Position != 2001 {
			t.Fatalf("rows after grouped = %+v", rows)
		}
	})

	t.Run("later individual member sees earlier party reply", func(t *testing.T) {
		chatID := f.newChat(t, "Party Sequential")
		_ = f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "Sequential scene"})
		_ = f.appendRow(t, chatID, chat.RowInput{
			Role: "assistant", Text: "Main sequential", Meta: chat.RowMeta{Phase: "reply"},
		})
		f.putParty(t, chatID, "parallel", "off", []map[string]any{
			e2ePartyMember("Alice", alice.ID, true, []string{"probability:1"}),
			e2ePartyMember("Bob", bob.ID, true, []string{"probability:1"}),
		})
		openGate := f.fake.NewGate()
		f.fake.Queue(
			e2eReply{
				ResponseID:  "resp-seq-1",
				BeforeFirst: openGate,
				Events:      []e2eEvent{{Kind: "text", Text: `<turn character="Alice">Alice speaks first</turn>`}},
			},
			e2eReply{
				ResponseID: "resp-seq-2",
				Events:     []e2eEvent{{Kind: "text", Text: `<turn character="Bob">Bob answers</turn>`}},
			},
		)
		resp, _ := f.openActionSSE(t, chatID, "party", map[string]any{}, "party-seq-1")
		openGate.Close()
		frames := readE2EFrames(t, resp, nil)
		if frames[len(frames)-1].Event != "job_done" {
			t.Fatalf("last frame = %s, want job_done", frames[len(frames)-1].Event)
		}
		if got := f.fake.LastRequest().AllMessageText(); !strings.Contains(got, "Alice speaks first") {
			t.Fatalf("second member request missing the first reply: %q", got)
		}
	})

	t.Run("universe failure keeps committed main and party rows with job_done", func(t *testing.T) {
		chatID := f.newChat(t, "Party Universe Failure")
		_ = f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "Failure scene"})
		main := f.appendRow(t, chatID, chat.RowInput{
			Role: "assistant", Text: "Main kept on failure", Meta: chat.RowMeta{Phase: "reply"},
		})
		party := f.putParty(t, chatID, "parallel", "grouped",
			[]map[string]any{e2ePartyMember("Alice", alice.ID, true, []string{"probability:1"})})
		aliceID := party.Members[0].ID
		openGate := f.fake.NewGate()
		steps := []e2eReply{{
			ResponseID:  "resp-univ-fail-party",
			BeforeFirst: openGate,
			Events:      []e2eEvent{{Kind: "text", Text: `<turn character="Alice">Party line</turn>`}},
		}}
		for i := 0; i < 5; i++ {
			steps = append(steps, e2eReply{Status: http.StatusInternalServerError})
		}
		f.fake.Queue(steps...)
		before := f.fake.RequestCount()
		resp, _ := f.openActionSSE(t, chatID, "party", map[string]any{}, "party-univ-fail-1")
		openGate.Close()
		frames := readE2EFrames(t, resp, nil)
		if frames[len(frames)-1].Event != "job_done" {
			t.Fatalf("last frame = %s, want job_done; frames=%v", frames[len(frames)-1].Event, e2eEventNames(frames))
		}
		universeStage := promptscope.StageUniverse(1)
		if !e2eHasStageEvent(t, frames, universeStage, "error") {
			t.Fatalf("missing universe stage error: %+v", e2eStagePayloads(t, frames))
		}
		commits := e2eCommitRows(t, frames)
		if len(commits) != 1 || commits[0].Origin != "party" || commits[0].MemberID != aliceID {
			t.Fatalf("commits on universe failure = %+v", commits)
		}
		startPayload := e2eFrameData[generation.StartPayload](t, frames[e2eFindEvent(t, frames, "start")])
		jr := f.h.jsonReq(t, f.client, http.MethodGet, "/jobs/"+startPayload.JobID, nil)
		jr.expect(t, http.StatusOK)
		var job httpapi.JobResponse
		jr.decode(t, &job)
		if job.State != "done" {
			t.Fatalf("job state = %q, want done", job.State)
		}
		foundAttempt := false
		for _, ae := range job.AttemptErrors {
			if ae.Stage == universeStage && ae.Code == "upstream" && ae.Message != "" {
				foundAttempt = true
			}
		}
		if !foundAttempt {
			t.Fatalf("job attempt errors = %+v, want universe stage upstream", job.AttemptErrors)
		}
		rows := f.dbRows(t, chatID)
		if len(rows) != 3 || rows[1].ID != main.ID || rows[1].Text != "Main kept on failure" ||
			rows[2].Origin != "party" || rows[2].MemberID != aliceID {
			t.Fatalf("rows after universe failure = %+v", rows)
		}
		if got := f.fake.RequestCount() - before; got != 6 {
			t.Fatalf("upstream calls = %d, want 6 (1 party + 5 universe attempts)", got)
		}
	})

	t.Run("party failure keeps main and finishes job_done with attempt error", func(t *testing.T) {
		chatID := f.newChat(t, "Party Failure")
		_ = f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "Party fail scene"})
		main := f.appendRow(t, chatID, chat.RowInput{
			Role: "assistant", Text: "Main survives", Meta: chat.RowMeta{Phase: "reply"},
		})
		party := f.putParty(t, chatID, "parallel", "off",
			[]map[string]any{e2ePartyMember("Alice", alice.ID, true, []string{"probability:1"})})
		aliceID := party.Members[0].ID
		openGate := f.fake.NewGate()
		steps := make([]e2eReply, 0, 5)
		steps = append(steps, e2eReply{Status: http.StatusInternalServerError, BeforeFirst: openGate})
		for i := 1; i < 5; i++ {
			steps = append(steps, e2eReply{Status: http.StatusInternalServerError})
		}
		f.fake.Queue(steps...)
		before := f.fake.RequestCount()
		resp, _ := f.openActionSSE(t, chatID, "party", map[string]any{}, "party-fail-1")
		openGate.Close()
		frames := readE2EFrames(t, resp, nil)
		if frames[len(frames)-1].Event != "job_done" {
			t.Fatalf("last frame = %s, want job_done; frames=%v", frames[len(frames)-1].Event, e2eEventNames(frames))
		}
		partyStage := promptscope.StageParty(aliceID)
		if !e2eHasStageEvent(t, frames, partyStage, "error") {
			t.Fatalf("missing party stage error: %+v", e2eStagePayloads(t, frames))
		}
		if commits := e2eCommitRows(t, frames); len(commits) != 0 {
			t.Fatalf("failed party committed rows: %+v", commits)
		}
		rows := f.dbRows(t, chatID)
		if len(rows) != 2 || rows[1].ID != main.ID || rows[1].Text != "Main survives" {
			t.Fatalf("rows after party failure = %+v", rows)
		}
		startPayload := e2eFrameData[generation.StartPayload](t, frames[e2eFindEvent(t, frames, "start")])
		jr := f.h.jsonReq(t, f.client, http.MethodGet, "/jobs/"+startPayload.JobID, nil)
		jr.expect(t, http.StatusOK)
		var job httpapi.JobResponse
		jr.decode(t, &job)
		if job.State != "done" || len(job.AttemptErrors) == 0 || job.AttemptErrors[0].Stage != partyStage {
			t.Fatalf("job view = %+v", job)
		}
		if got := f.fake.RequestCount() - before; got != 5 {
			t.Fatalf("upstream calls = %d, want 5 attempts", got)
		}
	})
}

func TestGenerationE2ECancelStopAndSend(t *testing.T) {
	f := newE2EFixture(t)

	t.Run("cancel commits partial prefix without marker", func(t *testing.T) {
		chatID := f.newChat(t, "Cancel Prefix")
		partialGate := f.fake.NewGate()
		f.fake.Queue(e2eReply{
			ResponseID: "resp-cancel-prefix",
			Events:     []e2eEvent{{Kind: "text", Text: "Partial"}},
			AfterEvent: 1,
			AfterGate:  partialGate,
		})
		resp, _ := f.openActionSSE(t, chatID, "send", map[string]any{"text": "Cancel me"}, "cancel-prefix-1")
		var cancelResp *apiResponse
		var cancelAct httpapi.ActionResponse
		sawDelta := false
		frames := readE2EFrames(t, resp, func(fr actionSSEFrame) {
			if fr.Event == "delta" && !sawDelta {
				sawDelta = true
				cancelResp = f.submitAction(t, chatID, "cancel", map[string]any{}, "cancel-prefix-cancel")
				cancelResp.expect(t, http.StatusAccepted)
				cancelResp.decode(t, &cancelAct)
			}
		})
		partialGate.Close()
		if !sawDelta {
			t.Fatalf("never saw partial delta: %v", e2eEventNames(frames))
		}
		if cancelAct.Outcome["cancel_requested"] != true || cancelAct.Outcome["job_id"] == "" {
			t.Fatalf("cancel action = %+v", cancelAct)
		}
		if frames[len(frames)-1].Event != "cancelled" {
			t.Fatalf("last frame = %s, want cancelled; frames=%v", frames[len(frames)-1].Event, e2eEventNames(frames))
		}
		cancelPayload := e2eFrameData[generation.CancelledPayload](t, frames[len(frames)-1])
		if cancelPayload.JobID == "" {
			t.Fatalf("cancelled payload = %+v", cancelPayload)
		}
		rows := f.dbRows(t, chatID)
		if len(rows) != 2 {
			t.Fatalf("rows after cancellable send = %d, want 2: %+v", len(rows), rows)
		}
		if rows[0].Role != "user" || rows[0].Text != "Cancel me" ||
			rows[1].Role != "assistant" || rows[1].Text != "Partial" ||
			rows[1].Origin != "" || rows[1].Meta.Phase != "reply" {
			t.Fatalf("rows after cancel = %+v", rows)
		}
	})

	t.Run("cancel before OpenChat success writes no boundary", func(t *testing.T) {
		chatID := f.newChat(t, "Cancel Before")
		gate := f.fake.NewGate()
		f.fake.Queue(e2eReply{
			BeforeFirst: gate,
			Events:      []e2eEvent{{Kind: "text", Text: "Never sent"}},
		})
		before := f.fake.RequestCount()
		resp, _ := f.openActionSSE(t, chatID, "send", map[string]any{"text": "Drop before"}, "cancel-before-1")
		f.fake.WaitRequests(t, before+1)
		cancelResp := f.submitAction(t, chatID, "cancel", map[string]any{}, "cancel-before-cancel")
		cancelResp.expect(t, http.StatusAccepted)
		var cancelAct httpapi.ActionResponse
		cancelResp.decode(t, &cancelAct)
		if cancelAct.Outcome["cancel_requested"] != true {
			t.Fatalf("cancel action = %+v", cancelAct)
		}
		frames := readE2EFrames(t, resp, nil)
		gate.Close()
		for _, fr := range frames {
			switch fr.Event {
			case "start", "commit", "delta":
				t.Fatalf("pre-dispatch cancel emitted %s: %v", fr.Event, e2eEventNames(frames))
			}
		}
		if frames[len(frames)-1].Event != "cancelled" {
			t.Fatalf("last frame = %s, want cancelled; frames=%v", frames[len(frames)-1].Event, e2eEventNames(frames))
		}
		if rows := f.dbRows(t, chatID); len(rows) != 0 {
			t.Fatalf("rows after pre-dispatch cancel = %+v, want none", rows)
		}
		if state := f.httpState(t, chatID); len(state.Rows) != 0 {
			t.Fatalf("state rows after pre-dispatch cancel = %+v, want none", state.Rows)
		}
	})

	t.Run("cancel after start with no text keeps boundary and drops placeholder", func(t *testing.T) {
		chatID := f.newChat(t, "Cancel After Start")
		gate := f.fake.NewGate()
		f.fake.Queue(e2eReply{
			ResponseID: "resp-cancel-usage",
			Events:     []e2eEvent{{Kind: "usage"}},
			AfterEvent: 1,
			AfterGate:  gate,
		})
		resp, _ := f.openActionSSE(t, chatID, "send", map[string]any{"text": "Drop after"}, "cancel-after-1")
		var cancelResp *apiResponse
		var cancelAct httpapi.ActionResponse
		sawStart := false
		frames := readE2EFrames(t, resp, func(fr actionSSEFrame) {
			if fr.Event != "stage" || sawStart {
				return
			}
			p := e2eFrameData[generation.StagePayload](t, fr)
			if p.Stage == "main" && p.State == "start" {
				sawStart = true
				cancelResp = f.submitAction(t, chatID, "cancel", map[string]any{}, "cancel-after-cancel")
				cancelResp.expect(t, http.StatusAccepted)
				cancelResp.decode(t, &cancelAct)
			}
		})
		gate.Close()
		if !sawStart {
			t.Fatalf("never saw main stage start: %v", e2eEventNames(frames))
		}
		if cancelAct.Outcome["cancel_requested"] != true {
			t.Fatalf("cancel action = %+v", cancelAct)
		}
		if frames[len(frames)-1].Event != "cancelled" {
			t.Fatalf("last frame = %s, want cancelled; frames=%v", frames[len(frames)-1].Event, e2eEventNames(frames))
		}
		if !e2eHasStageEvent(t, frames, "main", "remove") {
			t.Fatalf("missing main stage remove after empty cancel: %+v", e2eStagePayloads(t, frames))
		}
		commits := e2eCommitRows(t, frames)
		userCommits, assistantCommits := 0, 0
		for _, row := range commits {
			if row.Role == "user" {
				userCommits++
				if row.Text != "Drop after" {
					t.Fatalf("boundary row = %+v", row)
				}
			}
			if row.Role == "assistant" {
				assistantCommits++
			}
		}
		if userCommits != 1 || assistantCommits != 0 {
			t.Fatalf("commits after empty cancel = %d/%d, want 1/0", userCommits, assistantCommits)
		}
		rows := f.dbRows(t, chatID)
		if len(rows) != 1 || rows[0].Role != "user" || rows[0].Text != "Drop after" {
			t.Fatalf("rows after empty cancel = %+v", rows)
		}
	})

	t.Run("Stop and Send queues one successor and rejects a third text action", func(t *testing.T) {
		chatID := f.newChat(t, "Stop And Send")
		gateA := f.fake.NewGate()
		gateB := f.fake.NewGate()
		f.fake.Queue(
			e2eReply{
				ResponseID: "resp-stop-a",
				Events:     []e2eEvent{{Kind: "text", Text: "Partial"}},
				AfterEvent: 1,
				AfterGate:  gateA,
			},
			e2eReply{
				ResponseID:  "resp-stop-b",
				BeforeFirst: gateB,
				Events:      []e2eEvent{{Kind: "text", Text: "Second reply"}},
			},
		)
		before := f.fake.RequestCount()
		resp, _ := f.openActionSSE(t, chatID, "send", map[string]any{"text": "First message"}, "stop-send-a")
		var (
			cancelAct httpapi.ActionResponse
			bAction   httpapi.ActionResponse
			cBody     map[string]any
			cResp     *apiResponse
		)
		sawDelta := false
		frames := readE2EFrames(t, resp, func(fr actionSSEFrame) {
			if fr.Event != "delta" || sawDelta {
				return
			}
			sawDelta = true
			cr := f.submitAction(t, chatID, "cancel", map[string]any{}, "stop-cancel-1")
			cr.expect(t, http.StatusAccepted)
			cr.decode(t, &cancelAct)
			br := f.submitAction(t, chatID, "send", map[string]any{"text": "Second message"}, "stop-send-b")
			br.expect(t, http.StatusAccepted)
			br.decode(t, &bAction)
			cResp = f.submitAction(t, chatID, "send", map[string]any{"text": "Third message"}, "stop-send-c")
			cResp.expect(t, http.StatusConflict)
			cBody = cResp.mapBody(t)
		})
		if !sawDelta {
			t.Fatalf("never saw first partial delta: %v", e2eEventNames(frames))
		}
		if cancelAct.Outcome["cancel_requested"] != true {
			t.Fatalf("cancel outcome = %+v", cancelAct.Outcome)
		}
		if bAction.ID == "" || bAction.Type != "send" {
			t.Fatalf("successor action = %+v", bAction)
		}
		if cBody["code"] != "conflict" || cBody["action_id"] != bAction.ID || cBody["kind"] != "send" {
			t.Fatalf("third text conflict body = %+v, want action_id %s", cBody, bAction.ID)
		}
		if frames[len(frames)-1].Event != "cancelled" {
			t.Fatalf("first stream last frame = %s, want cancelled", frames[len(frames)-1].Event)
		}
		gateA.Close()
		gateB.Close()
		e2eWaitFor(t, 5*time.Second, "successor reply committed", func() bool {
			rows := f.dbRows(t, chatID)
			return len(rows) == 4 && rows[3].Text == "Second reply"
		})
		rows := f.dbRows(t, chatID)
		if len(rows) != 4 {
			t.Fatalf("rows after Stop and Send = %+v", rows)
		}
		if rows[0].Role != "user" || rows[0].Text != "First message" || rows[0].Position != 0 ||
			rows[0].Parent != "" || rows[0].TurnOrdinal != 0 {
			t.Fatalf("first successor row = %+v", rows[0])
		}
		if rows[1].Role != "assistant" || rows[1].Text != "Partial" || rows[1].Position != 1000 ||
			rows[1].Parent != rows[0].ID || rows[1].TurnOrdinal != 0 {
			t.Fatalf("first partial reply = %+v", rows[1])
		}
		if rows[2].Role != "user" || rows[2].Text != "Second message" || rows[2].Position != 2000 ||
			rows[2].Parent != "" || rows[2].TurnOrdinal != 1 {
			t.Fatalf("second boundary row = %+v", rows[2])
		}
		if rows[3].Role != "assistant" || rows[3].Text != "Second reply" || rows[3].Position != 3000 ||
			rows[3].Parent != rows[2].ID || rows[3].TurnOrdinal != 1 || rows[3].Meta.Phase != "reply" {
			t.Fatalf("second reply row = %+v", rows[3])
		}
		if got := f.fake.RequestCount() - before; got != 2 {
			t.Fatalf("upstream calls = %d, want 2 (first canceled + successor)", got)
		}
	})
}

func TestGenerationE2EResponseIDCacheHints(t *testing.T) {
	f := newE2EFixture(t)
	// Response chaining is opt-in: auto never sends previous_response_id.
	profile, err := f.sp.Profile.Get(f.ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.sp.Profile.Patch(f.ctx, profile.Revision, map[string]any{
		"scroll.connection.cache.previous_response_id": "on",
	}, nil); err != nil {
		t.Fatal(err)
	}

	// Same scene: first send records the response id on the main entry; a
	// follow-up request carries a prompt cache key.
	sceneChat := f.newChat(t, "Hints Scene")
	gate1 := f.fake.NewGate()
	gate2 := f.fake.NewGate()
	f.fake.Queue(
		e2eReply{
			ResponseID:  "resp-scene-1",
			BeforeFirst: gate1,
			Events:      []e2eEvent{{Kind: "text", Text: "First scene"}},
		},
		e2eReply{
			ResponseID:  "resp-scene-2",
			BeforeFirst: gate2,
			Events:      []e2eEvent{{Kind: "text", Text: "Second scene"}},
		},
	)
	before := f.fake.RequestCount()
	resp, _ := f.openActionSSE(t, sceneChat, "send", map[string]any{"text": "First"}, "hint-scene-1")
	gate1.Close()
	frames := readE2EFrames(t, resp, nil)
	if frames[len(frames)-1].Event != "job_done" {
		t.Fatalf("first hint send last frame = %s", frames[len(frames)-1].Event)
	}
	req1 := f.fake.RequestAt(before)
	cacheKey1 := e2eContainsNonEmptyField(t, req1, "prompt_cache_key", "first scene send")
	if prev := e2ePreviousResponseID(req1); prev != "" {
		t.Fatalf("first send previous_response_id = %q, want empty", prev)
	}

	preview, err := f.sp.PayloadPreview(f.ctx, sceneChat, space.PromptPayloadPreviewOptions{
		Profile:      scroll.ProfileScene,
		Surface:      promptscope.User,
		ScopeID:      promptscope.ScopeMain,
		ConnectionID: f.conn.ID,
		Main:         &scroll.Main{Kind: scroll.MainText, Text: "First"},
	})
	if err != nil {
		t.Fatalf("PayloadPreview scene: %v", err)
	}
	if preview.PreviousResponseID != "resp-scene-1" {
		t.Fatalf("scene preview previous_response_id = %q, want resp-scene-1", preview.PreviousResponseID)
	}
	if preview.PromptCacheKey == "" {
		t.Fatal("scene preview missing prompt_cache_key")
	}

	resp, _ = f.openActionSSE(t, sceneChat, "send", map[string]any{"text": "Second"}, "hint-scene-2")
	gate2.Close()
	frames = readE2EFrames(t, resp, nil)
	if frames[len(frames)-1].Event != "job_done" {
		t.Fatalf("second hint send last frame = %s", frames[len(frames)-1].Event)
	}
	req2 := f.fake.RequestAt(before + 1)
	cacheKey2 := e2eContainsNonEmptyField(t, req2, "prompt_cache_key", "follow-up scene send")
	if cacheKey1 != cacheKey2 {
		t.Fatalf("same-prefix cache keys differ: %q vs %q", cacheKey1, cacheKey2)
	}

	// Party/universe calls in the same turn use their own scope response chains
	// and never reuse the scene response id.
	partyChat := f.newChat(t, "Hints Party")
	alice, err := f.sp.Characters.Create(f.ctx, character.SheetInput{Name: "Alice"})
	if err != nil {
		t.Fatalf("create Alice: %v", err)
	}
	party := f.putParty(t, partyChat, "parallel", "grouped",
		[]map[string]any{e2ePartyMember("Alice", alice.ID, true, []string{"probability:1"})})
	aliceID := party.Members[0].ID
	gate3 := f.fake.NewGate()
	partyBefore := f.fake.RequestCount()
	f.fake.Queue(
		e2eReply{
			ResponseID:  "resp-scope-scene",
			BeforeFirst: gate3,
			Events:      []e2eEvent{{Kind: "text", Text: "Scene reply"}},
		},
		e2eReply{
			ResponseID: "resp-scope-party",
			Events:     []e2eEvent{{Kind: "text", Text: `<turn character="Alice">Party reply</turn>`}},
		},
		e2eReply{
			ResponseID: "resp-scope-universe",
			Events:     []e2eEvent{{Kind: "text", Text: "Universe reply"}},
		},
	)
	resp, _ = f.openActionSSE(t, partyChat, "send", map[string]any{"text": "Party scene"}, "hint-party-send")
	gate3.Close()
	frames = readE2EFrames(t, resp, nil)
	if frames[len(frames)-1].Event != "job_done" {
		t.Fatalf("party hint send last frame = %s; frames=%v", frames[len(frames)-1].Event, e2eEventNames(frames))
	}
	if got := f.fake.RequestCount() - partyBefore; got != 3 {
		t.Fatalf("party turn upstream calls = %d, want 3", got)
	}
	reqScene := f.fake.RequestAt(partyBefore)
	reqParty := f.fake.RequestAt(partyBefore + 1)
	reqUniverse := f.fake.RequestAt(partyBefore + 2)
	if e2eContainsNonEmptyField(t, reqScene, "prompt_cache_key", "scene call") == "" {
		t.Fatal("scene call missing prompt_cache_key")
	}
	e2eContainsNonEmptyField(t, reqParty, "prompt_cache_key", "party call")
	e2eContainsNonEmptyField(t, reqUniverse, "prompt_cache_key", "universe call")
	if prev := e2ePreviousResponseID(reqScene); prev != "" {
		t.Fatalf("scene call previous_response_id = %q, want empty", prev)
	}
	if prev := e2ePreviousResponseID(reqParty); prev != "" {
		t.Fatalf("party call previous_response_id = %q, want empty (scene id must not leak)", prev)
	}
	if prev := e2ePreviousResponseID(reqUniverse); prev != "" {
		t.Fatalf("universe call previous_response_id = %q, want empty", prev)
	}
	// Distinct requests per scope (different message/instruction payloads).
	if rawScene, rawParty, rawUniverse := string(reqScene.RawBody), string(reqParty.RawBody), string(reqUniverse.RawBody); rawScene == rawParty || rawScene == rawUniverse || rawParty == rawUniverse {
		t.Fatalf("scope requests were not distinct: scene=%s party=%s universe=%s", rawScene, rawParty, rawUniverse)
	}

	// Response ids are recorded per scope entry without crossing scopes.
	rows := f.dbRows(t, partyChat)
	if len(rows) != 4 {
		t.Fatalf("party hint rows = %d, want 4", len(rows))
	}
	mainRowID := rows[1].ID
	scenePreview, err := f.sp.PayloadPreview(f.ctx, partyChat, space.PromptPayloadPreviewOptions{
		Profile:      scroll.ProfileScene,
		Surface:      promptscope.User,
		ScopeID:      promptscope.ScopeMain,
		ConnectionID: f.conn.ID,
		Main:         &scroll.Main{Kind: scroll.MainText, Text: "Party scene"},
	})
	if err != nil {
		t.Fatalf("PayloadPreview scene after party: %v", err)
	}
	if scenePreview.PreviousResponseID != "resp-scope-scene" {
		t.Fatalf("scene scope response id = %q, want resp-scope-scene", scenePreview.PreviousResponseID)
	}
	partyPreview, err := f.sp.PayloadPreview(f.ctx, partyChat, space.PromptPayloadPreviewOptions{
		Profile:      scroll.ProfilePartyPiggyback,
		Surface:      promptscope.Party,
		ScopeID:      promptscope.PartyScope(aliceID),
		ConnectionID: f.conn.ID,
		Main:         &scroll.Main{Kind: scroll.MainTurnRefs, TurnIDs: []string{mainRowID}},
	})
	if err != nil {
		t.Fatalf("PayloadPreview party: %v", err)
	}
	if partyPreview.PreviousResponseID != "resp-scope-party" {
		t.Fatalf("party scope response id = %q, want resp-scope-party", partyPreview.PreviousResponseID)
	}
	universePreview, err := f.sp.PayloadPreview(f.ctx, partyChat, space.PromptPayloadPreviewOptions{
		Profile:      scroll.ProfileUniverseParty,
		Surface:      promptscope.Universe,
		ScopeID:      promptscope.ScopeUniversePartyGroup,
		ConnectionID: f.conn.ID,
		Main:         &scroll.Main{Kind: scroll.MainTurnRefs, TurnIDs: []string{mainRowID, rows[2].ID}},
	})
	if err != nil {
		t.Fatalf("PayloadPreview universe: %v", err)
	}
	if universePreview.PreviousResponseID != "resp-scope-universe" {
		t.Fatalf("universe scope response id = %q, want resp-scope-universe", universePreview.PreviousResponseID)
	}
}

// e2eAssertUsage checks the ledger recorded the one reply call with the
// provider's counts, local estimates, and the body that was sent.
func e2eAssertUsage(t *testing.T, f *e2eFixture, chatID, jobID string) {
	t.Helper()
	var overview usage.UsageOverview
	overviewResp := f.h.jsonReq(t, f.client, http.MethodGet, "/chats/"+chatID+"/usage", nil)
	overviewResp.expect(t, http.StatusOK)
	overviewResp.decode(t, &overview)
	if len(overview.Calls) != 1 {
		t.Fatalf("usage overview = %+v", overview)
	}
	call := overview.Calls[0]
	if call.Purpose != "reply" || call.JobID != jobID || call.Status != "ok" || !call.Reported ||
		call.PromptTokens != 1 || call.CacheReported || call.EstPromptTokens <= 0 ||
		call.EstCompletionTokens <= 0 || call.ResponseID != "resp-send-1" {
		t.Fatalf("usage call = %+v", call)
	}
	if b := call.Build; b == nil || !b.Rebuilt || b.Reason != scroll.BuildNew || b.ContextSize <= 0 ||
		overview.Builds.Turns != 1 || overview.Builds.Rebuilds != 1 || overview.Builds.Hint != nil {
		t.Fatalf("prompt build = %+v, overview = %+v", b, overview.Builds)
	}
	var detail usage.UsageDetail
	detailResp := f.h.jsonReq(t, f.client, http.MethodGet, "/chats/"+chatID+"/usage/"+call.ID, nil)
	detailResp.expect(t, http.StatusOK)
	detailResp.decode(t, &detail)
	if !strings.Contains(string(detail.Request), `"messages"`) {
		t.Fatalf("usage detail = %+v", detail)
	}
	for _, body := range []map[string]any{{"chat_id": chatID, "call_id": call.ID}, {"chat_id": chatID, "job_id": jobID}} {
		var made httpapi.ProblemReportResponse
		resp := f.h.jsonReq(t, f.client, http.MethodPost, "/report", body)
		resp.expect(t, http.StatusOK)
		resp.decode(t, &made)
		if !strings.Contains(made.Text, `"role":"user"`) || !strings.Contains(made.Text, "characters]") || !strings.Contains(made.Text, "Protocol: openai") {
			t.Fatalf("report = %s", made.Text)
		}
	}
	var summary httpapi.UsageSummaryResponse
	summaryResp := f.h.jsonReq(t, f.client, http.MethodGet, "/usage", nil)
	summaryResp.expect(t, http.StatusOK)
	summaryResp.decode(t, &summary)
	if summary.Totals.Calls != 1 || len(summary.Chats) != 1 {
		t.Fatalf("usage summary = %+v", summary)
	}
}
