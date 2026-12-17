package httpapi_test

import (
	"bytes"
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/httpapi"
)

func TestGenerationE2EJobsResumeStateSnapshotAndIdempotency(t *testing.T) {
	f := newE2EFixture(t)
	entered := e2eRegisterBlockingImageExecutor(t, f.sp)

	// --- Blocking image job: state snapshot, mid-job resume, terminal replay ---
	imgChat := f.newChat(t, "Image Jobs")
	imgResp := f.submitAction(t, imgChat, "image", map[string]any{"mode": "raw", "prompt": "cat"}, "img-job-1")
	imgResp.expect(t, http.StatusAccepted)
	var submitted httpapi.ActionResponse
	imgResp.decode(t, &submitted)
	if submitted.ID == "" || submitted.JobID == "" || submitted.Type != "image" {
		t.Fatalf("submitted image action = %+v", submitted)
	}
	call1 := e2eWaitBlockedCall(t, entered)
	if call1.jobID != submitted.JobID {
		t.Fatalf("executor job id = %q, want %q", call1.jobID, submitted.JobID)
	}

	// State snapshot while the blocking fake image job runs.
	stateResp := f.h.jsonReq(t, f.client, http.MethodGet, "/chats/"+imgChat+"/state", nil)
	stateResp.expect(t, http.StatusOK)
	if !strings.Contains(string(stateResp.Body), `"images":[]`) {
		t.Fatalf("state body missing empty images array: %s", string(stateResp.Body))
	}
	var runningState httpapi.ChatStateResponse
	stateResp.decode(t, &runningState)
	if runningState.Images == nil || len(runningState.Images) != 0 {
		t.Fatalf("state images = %#v, want empty non-nil", runningState.Images)
	}
	foundAction := false
	for _, act := range runningState.Actions {
		if act.ID == submitted.ID {
			foundAction = act.State == "running" && act.JobID == submitted.JobID && act.Type == "image"
		}
	}
	if !foundAction {
		t.Fatalf("state actions missing running image action %s: %+v", submitted.ID, runningState.Actions)
	}
	foundJob := false
	for _, job := range runningState.Jobs {
		if job.ID == submitted.JobID {
			foundJob = job.State == "running" && job.ActionID == submitted.ID &&
				job.Kind == "image" && job.ChatID == imgChat
		}
	}
	if !foundJob {
		t.Fatalf("state jobs missing running image job %s: %+v", submitted.JobID, runningState.Jobs)
	}

	// Mid-job GET /jobs/{id}/events with Last-Event-ID replays after cursor and
	// then delivers the live terminal event.
	resumeCtx, resumeCancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer resumeCancel()
	resumeReq, err := http.NewRequestWithContext(resumeCtx, http.MethodGet,
		f.h.ts.URL+"/jobs/"+submitted.JobID+"/events", nil)
	if err != nil {
		t.Fatalf("new resume request: %v", err)
	}
	resumeReq.Header.Set("Last-Event-ID", "1")
	resumeResp, err := f.client.Do(resumeReq)
	if err != nil {
		t.Fatalf("resume GET: %v", err)
	}
	if resumeResp.StatusCode != http.StatusOK {
		t.Fatalf("resume status = %d, want 200", resumeResp.StatusCode)
	}
	if ct := resumeResp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "text/event-stream") {
		t.Fatalf("resume Content-Type = %q", ct)
	}
	resumeFrames := readE2EFrames(t, resumeResp, func(fr actionSSEFrame) {
		if fr.Event == "artifact" {
			e2eBlockedImageUnblock(t, call1)
		}
	})
	if len(resumeFrames) != 2 ||
		resumeFrames[0].Event != "artifact" || resumeFrames[1].Event != "job_done" {
		t.Fatalf("resume frames = %v, want artifact then job_done", e2eEventNames(resumeFrames))
	}
	if resumeFrames[0].ID != 2 || resumeFrames[1].ID != 3 {
		t.Fatalf("resume frame ids = %d,%d, want 2,3", resumeFrames[0].ID, resumeFrames[1].ID)
	}

	// Terminal job attach/resume returns snapshot then terminal.
	termResp := f.h.request(t, f.client, http.MethodGet, "/jobs/"+submitted.JobID+"/events", nil, "", nil)
	termResp.expect(t, http.StatusOK)
	if ct := termResp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "text/event-stream") {
		t.Fatalf("terminal events Content-Type = %q", ct)
	}
	termFrames, err := scanActionSSEFrames(bytes.NewReader(termResp.Body), nil)
	if err != nil {
		t.Fatalf("scan terminal frames: %v", err)
	}
	if len(termFrames) != 2 || termFrames[0].Event != "snapshot" || termFrames[1].Event != "job_done" {
		t.Fatalf("terminal frames = %v, want snapshot + job_done", e2eEventNames(termFrames))
	}
	snap := e2eFrameData[generation.SnapshotPayload](t, termFrames[0])
	if snap.State != "done" || snap.JobID != submitted.JobID || len(snap.CommittedRows) != 0 || len(snap.Artifacts) == 0 {
		t.Fatalf("terminal snapshot = %+v", snap)
	}
	jobResp := f.h.jsonReq(t, f.client, http.MethodGet, "/jobs/"+submitted.JobID, nil)
	jobResp.expect(t, http.StatusOK)
	var jobView httpapi.JobResponse
	jobResp.decode(t, &jobView)
	if jobView.State != "done" || jobView.Kind != "image" || jobView.ActionID != submitted.ID {
		t.Fatalf("job view = %+v", jobView)
	}

	// --- Cancel a second blocking image job and clean up live state ---
	imgResp2 := f.submitAction(t, imgChat, "image", map[string]any{"mode": "raw", "prompt": "dog"}, "img-job-2")
	imgResp2.expect(t, http.StatusAccepted)
	var second httpapi.ActionResponse
	imgResp2.decode(t, &second)
	if second.ID == "" || second.JobID == "" {
		t.Fatalf("second image action = %+v", second)
	}
	call2 := e2eWaitBlockedCall(t, entered)
	if call2.jobID != second.JobID {
		t.Fatalf("second executor job id = %q, want %q", call2.jobID, second.JobID)
	}
	cancelResp := f.submitAction(t, imgChat, "cancel", map[string]any{}, "img-cancel-2")
	cancelResp.expect(t, http.StatusAccepted)
	var cancelAct httpapi.ActionResponse
	cancelResp.decode(t, &cancelAct)
	if cancelAct.Outcome["cancel_requested"] != true || cancelAct.Outcome["job_id"] != second.JobID {
		t.Fatalf("cancel outcome = %+v, want cancel_requested job %s", cancelAct.Outcome, second.JobID)
	}
	var cancelled httpapi.JobResponse
	e2eWaitFor(t, 5*time.Second, "image job cancelled", func() bool {
		jr := f.h.jsonReq(t, f.client, http.MethodGet, "/jobs/"+second.JobID, nil)
		if jr.Status != http.StatusOK {
			return false
		}
		var v httpapi.JobResponse
		jr.decode(t, &v)
		cancelled = v
		return v.State == "cancelled"
	})
	if cancelled.ID != second.JobID {
		t.Fatalf("cancelled view = %+v", cancelled)
	}
	e2eBlockedImageUnblock(t, call2)
	owner := generation.Owner{Kind: generation.OwnerChat, ID: imgChat}
	e2eWaitFor(t, 5*time.Second, "image live state cleanup", func() bool {
		active, err := f.sp.Generation.ListActiveActions(f.ctx, owner)
		if err != nil {
			t.Fatalf("ListActiveActions: %v", err)
		}
		return len(active) == 0 && len(f.sp.Generation.ActiveJobsForOwner(owner)) == 0
	})
	afterState := f.httpState(t, imgChat)
	if len(afterState.Actions) != 0 || len(afterState.Jobs) != 0 ||
		afterState.Images == nil || len(afterState.Images) != 0 {
		t.Fatalf("state after cleanup = actions %+v jobs %+v images %#v",
			afterState.Actions, afterState.Jobs, afterState.Images)
	}

	// --- Duplicate action submission SSE replay without new turn/row ---
	dupChat := f.newChat(t, "Duplicate Replay")
	openGate := f.fake.NewGate()
	f.fake.Queue(e2eReply{
		ResponseID:  "resp-dup",
		BeforeFirst: openGate,
		Events:      []e2eEvent{{Kind: "text", Text: "Once"}},
	})
	beforeDup := f.fake.RequestCount()
	first := f.submitAction(t, dupChat, "send", map[string]any{"text": "Once"}, "dup-send-1")
	first.expect(t, http.StatusAccepted)
	var firstAct httpapi.ActionResponse
	first.decode(t, &firstAct)
	if firstAct.ID == "" || firstAct.JobID == "" {
		t.Fatalf("first dup action = %+v", firstAct)
	}
	openGate.Close()
	e2eWaitFor(t, 5*time.Second, "duplicate source job done", func() bool {
		jr := f.h.jsonReq(t, f.client, http.MethodGet, "/jobs/"+firstAct.JobID, nil)
		if jr.Status != http.StatusOK {
			return false
		}
		var v httpapi.JobResponse
		jr.decode(t, &v)
		return v.State == "done"
	})
	if rows := f.dbRows(t, dupChat); len(rows) != 2 {
		t.Fatalf("rows after first send = %+v, want 2", rows)
	}
	if got := f.fake.RequestCount() - beforeDup; got != 1 {
		t.Fatalf("first send upstream calls = %d, want 1", got)
	}

	dupResp, _ := f.openActionSSE(t, dupChat, "send", map[string]any{"text": "Once"}, "dup-send-1")
	dupFrames := readE2EFrames(t, dupResp, nil)
	if len(dupFrames) != 2 || dupFrames[0].Event != "snapshot" || dupFrames[1].Event != "job_done" {
		t.Fatalf("duplicate SSE frames = %v, want snapshot + job_done", e2eEventNames(dupFrames))
	}
	dupSnap := e2eFrameData[generation.SnapshotPayload](t, dupFrames[0])
	if dupSnap.State != "done" || dupSnap.JobID != firstAct.JobID {
		t.Fatalf("duplicate snapshot = %+v", dupSnap)
	}
	if got := f.fake.RequestCount() - beforeDup; got != 1 {
		t.Fatalf("duplicate replay triggered upstream call: %d", got)
	}
	if rows := f.dbRows(t, dupChat); len(rows) != 2 {
		t.Fatalf("duplicate replay changed rows: %+v", rows)
	}

	// Same key with a different body conflicts.
	conflict := f.submitAction(t, dupChat, "send", map[string]any{"text": "Different"}, "dup-send-1")
	conflict.expect(t, http.StatusConflict)
	if e := conflict.errorBody(t); e.Code != "idempotency_conflict" {
		t.Fatalf("idempotency conflict code = %q", e.Code)
	}
	if rows := f.dbRows(t, dupChat); len(rows) != 2 {
		t.Fatalf("idempotency conflict changed rows: %+v", rows)
	}

	// --- Unknown job routes return 410 job_lost JSON before headers ---
	missingResp := f.h.jsonReq(t, f.client, http.MethodGet, "/jobs/nope", nil)
	missingResp.expect(t, http.StatusGone)
	if e := missingResp.errorBody(t); e.Code != "job_lost" {
		t.Fatalf("missing job code = %q", e.Code)
	}
	missingEvents := f.h.request(t, f.client, http.MethodGet, "/jobs/nope/events", nil, "", nil)
	missingEvents.expect(t, http.StatusGone)
	if ct := missingEvents.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("missing job events Content-Type = %q", ct)
	}
	if e := missingEvents.errorBody(t); e.Code != "job_lost" {
		t.Fatalf("missing job events code = %q", e.Code)
	}

	// --- Idempotency HTTP validation and 202 ActionResponse shape ---
	valChat := f.newChat(t, "Idempotency Validation")
	beforeVal := f.fake.RequestCount()
	reqCount := func() int { return f.fake.RequestCount() }
	for _, tc := range []struct {
		name   string
		key    string
		body   map[string]any
		header bool
	}{
		{"missing key", "", map[string]any{"type": "send", "payload": map[string]any{"text": "x"}}, false},
		{"whitespace key", "   ", map[string]any{"type": "send", "payload": map[string]any{"text": "x"}}, true},
		{"oversized key", strings.Repeat("k", 129), map[string]any{"type": "send", "payload": map[string]any{"text": "x"}}, true},
		{"unknown type", "val-unknown", map[string]any{"type": "bogus", "payload": map[string]any{}}, true},
		{"malformed payload", "val-payload", map[string]any{"type": "send", "payload": "not-an-object"}, true},
		{"missing payload", "val-no-payload", map[string]any{"type": "send"}, true},
	} {
		var resp *apiResponse
		if tc.header {
			resp = f.h.jsonReq(t, f.client, http.MethodPost, "/chats/"+valChat+"/actions", tc.body,
				map[string]string{"Idempotency-Key": tc.key})
		} else {
			resp = f.h.jsonReq(t, f.client, http.MethodPost, "/chats/"+valChat+"/actions", tc.body)
		}
		resp.expect(t, http.StatusBadRequest)
		if e := resp.errorBody(t); e.Code != "validation" {
			t.Fatalf("%s code = %q, want validation", tc.name, e.Code)
		}
	}
	if reqCount() != beforeVal {
		t.Fatalf("validation errors triggered upstream calls: %d -> %d", beforeVal, reqCount())
	}
	if rows := f.dbRows(t, valChat); len(rows) != 0 {
		t.Fatalf("validation errors wrote rows: %+v", rows)
	}

	shape := f.submitAction(t, valChat, "cancel", map[string]any{}, "val-202")
	shape.expect(t, http.StatusAccepted)
	if ct := shape.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("202 Content-Type = %q", ct)
	}
	if !strings.Contains(string(shape.Body), `"payload":{}`) {
		t.Fatalf("202 body missing payload {}: %s", string(shape.Body))
	}
	var act httpapi.ActionResponse
	shape.decode(t, &act)
	if act.ID == "" || act.Type != "cancel" || act.State != "done" ||
		act.Owner.Kind != "chat" || act.Owner.ID != valChat ||
		act.Seq < 1 || act.Revision < 1 ||
		act.CreatedAt <= 0 || act.UpdatedAt <= 0 || act.TerminalAt <= 0 {
		t.Fatalf("202 action shape = %+v", act)
	}
	if act.Outcome["noop"] != true {
		t.Fatalf("cancel noop outcome = %+v", act.Outcome)
	}
}
