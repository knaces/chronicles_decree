package httpapi_test

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/httpapi"
)

type actionSSEFrame struct {
	ID    int64
	Event string
	Data  string
}

func scanActionSSEFrames(r io.Reader, onFrame func(actionSSEFrame)) ([]actionSSEFrame, error) {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	var frames []actionSSEFrame
	var cur actionSSEFrame
	flush := func() {
		if cur.ID == 0 && cur.Event == "" && cur.Data == "" {
			return
		}
		frames = append(frames, cur)
		if onFrame != nil {
			onFrame(cur)
		}
		cur = actionSSEFrame{}
	}
	for scanner.Scan() {
		line := scanner.Text()
		if line == "" {
			flush()
			continue
		}
		if strings.HasPrefix(line, ":") {
			continue
		}
		switch {
		case strings.HasPrefix(line, "id: "):
			n, err := strconv.ParseInt(strings.TrimSpace(strings.TrimPrefix(line, "id: ")), 10, 64)
			if err != nil {
				return nil, err
			}
			cur.ID = n
		case strings.HasPrefix(line, "event: "):
			cur.Event = strings.TrimPrefix(line, "event: ")
		case strings.HasPrefix(line, "data: "):
			cur.Data = strings.TrimPrefix(line, "data: ")
		}
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}
	flush()
	return frames, nil
}

type testExecutor struct {
	run func(ctx context.Context, job *generation.JobHandle) (map[string]any, error)
}

func (e testExecutor) Run(ctx context.Context, job *generation.JobHandle) (map[string]any, error) {
	return e.run(ctx, job)
}

func TestActionRouteRegistrationMetadata(t *testing.T) {
	noReq := reflect.TypeOf(httpapi.NoRequest{})
	actionReq := reflect.TypeOf(httpapi.ActionRequest{})
	actionRes := reflect.TypeOf(httpapi.ActionResponse{})
	jobRes := reflect.TypeOf(httpapi.JobResponse{})
	jobEventRes := reflect.TypeOf(httpapi.JobEventResponse{})
	type want struct {
		method, path string
		req, res     reflect.Type
		stream       bool
	}
	wants := []want{
		{http.MethodPost, "/chats/{id}/actions", actionReq, actionRes, true},
		{http.MethodPost, "/characters/{id}/actions", actionReq, actionRes, true},
		{http.MethodPost, "/universes/{id}/actions", actionReq, actionRes, true},
		{http.MethodPost, "/guided/actions", actionReq, actionRes, true},
		{http.MethodGet, "/jobs/{jobID}", noReq, jobRes, false},
		{http.MethodGet, "/jobs/{jobID}/events", noReq, jobEventRes, true},
	}

	base := httpapi.NewRegistry()
	httpapi.RegisterRoutes(base, httpapi.Deps{Modules: []httpapi.RouteModule{}})
	before := len(base.Routes())
	httpapi.RegisterActionRoutes(base, httpapi.Deps{})
	added := base.Routes()[before:]
	if len(added) != len(wants) {
		t.Fatalf("action routes = %d, want %d", len(added), len(wants))
	}
	standalone := map[string]httpapi.Route{}
	for _, rt := range added {
		standalone[rt.Method+" "+rt.Path] = rt
	}
	for _, w := range wants {
		key := w.method + " " + w.path
		rt, ok := standalone[key]
		if !ok {
			t.Fatalf("standalone missing action route %s", key)
		}
		if rt.Access != httpapi.AccessSession || rt.Summary == "" {
			t.Fatalf("%s metadata = %+v", key, rt)
		}
		if rt.Request != w.req || rt.Response != w.res || rt.Stream != w.stream {
			t.Fatalf("%s types/stream = %v -> %v stream=%v, want %v -> %v stream=%v",
				key, rt.Request, rt.Response, rt.Stream, w.req, w.res, w.stream)
		}
	}

	full := httpapi.NewRegistry()
	httpapi.RegisterRoutes(full, httpapi.Deps{})
	seen := map[string]httpapi.Route{}
	for _, rt := range full.Routes() {
		key := rt.Method + " " + rt.Path
		if _, dup := seen[key]; dup {
			t.Fatalf("duplicate default route %s", key)
		}
		seen[key] = rt
	}
	for _, w := range wants {
		key := w.method + " " + w.path
		rt, ok := seen[key]
		if !ok {
			t.Fatalf("default route set missing %s", key)
		}
		if rt.Access != httpapi.AccessSession || rt.Request != w.req || rt.Response != w.res || rt.Stream != w.stream {
			t.Fatalf("default route %s metadata = %+v", key, rt)
		}
	}
}

func TestActionSubmissionRoutesAndIdempotency(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)
	created := createChatForTest(t, h, client, "Actions Chat")
	chatPath := "/chats/" + created.ID + "/actions"
	cancelBody := map[string]any{"type": "cancel", "payload": map[string]any{}}

	// Missing Idempotency-Key is validation.
	resp := h.jsonReq(t, client, http.MethodPost, chatPath, cancelBody)
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("missing idempotency code = %q", e.Code)
	}

	// Missing payload is validation.
	resp = h.jsonReq(t, client, http.MethodPost, chatPath, map[string]any{"type": "cancel"},
		map[string]string{"Idempotency-Key": "k-missing-payload"})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("missing payload code = %q", e.Code)
	}

	// Unknown action type is validation.
	resp = h.jsonReq(t, client, http.MethodPost, chatPath, map[string]any{"type": "bogus", "payload": map[string]any{}},
		map[string]string{"Idempotency-Key": "k-unknown-type"})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("unknown type code = %q", e.Code)
	}

	// Valid cancel noop returns 202 ActionResponse.
	resp = h.jsonReq(t, client, http.MethodPost, chatPath, cancelBody,
		map[string]string{"Idempotency-Key": "k-cancel-1"})
	resp.expect(t, http.StatusAccepted)
	if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("202 Content-Type = %q", ct)
	}
	if !strings.Contains(string(resp.Body), `"payload":{}`) {
		t.Fatalf("action payload body = %s", string(resp.Body))
	}
	var act httpapi.ActionResponse
	resp.decode(t, &act)
	if act.ID == "" || act.State != "done" || act.Type != "cancel" || act.JobID != "" {
		t.Fatalf("cancel action = %+v", act)
	}
	if act.Owner.Kind != "chat" || act.Owner.ID != created.ID {
		t.Fatalf("cancel owner = %+v", act.Owner)
	}
	if act.Outcome["noop"] != true {
		t.Fatalf("cancel outcome = %+v, want noop", act.Outcome)
	}
	if act.Seq < 1 || act.Revision < 1 || act.CreatedAt <= 0 || act.UpdatedAt <= 0 || act.TerminalAt <= 0 {
		t.Fatalf("cancel metadata = %+v", act)
	}

	// Duplicate same key/body replays the same action id.
	resp = h.jsonReq(t, client, http.MethodPost, chatPath, cancelBody,
		map[string]string{"Idempotency-Key": "k-cancel-1"})
	resp.expect(t, http.StatusAccepted)
	var replay httpapi.ActionResponse
	resp.decode(t, &replay)
	if replay.ID != act.ID || replay.State != "done" || replay.Outcome["noop"] != true {
		t.Fatalf("replayed action = %+v, want same id %s", replay, act.ID)
	}

	// Same key with a different body is idempotency_conflict.
	resp = h.jsonReq(t, client, http.MethodPost, chatPath, map[string]any{"type": "continue", "payload": map[string]any{}},
		map[string]string{"Idempotency-Key": "k-cancel-1"})
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); e.Code != "idempotency_conflict" {
		t.Fatalf("conflict code = %q", e.Code)
	}

	// Unknown chat owner is 404.
	resp = h.jsonReq(t, client, http.MethodPost, "/chats/missing/actions", cancelBody,
		map[string]string{"Idempotency-Key": "k-missing-chat"})
	resp.expect(t, http.StatusNotFound)
	if e := resp.errorBody(t); e.Code != "not_found" {
		t.Fatalf("missing chat code = %q", e.Code)
	}

	// Unknown character owner is 404.
	resp = h.jsonReq(t, client, http.MethodPost, "/characters/missing/actions", cancelBody,
		map[string]string{"Idempotency-Key": "k-missing-character"})
	resp.expect(t, http.StatusNotFound)
	if e := resp.errorBody(t); e.Code != "not_found" {
		t.Fatalf("missing character code = %q", e.Code)
	}

	// Guided owner has an empty id and cancel noop succeeds.
	resp = h.jsonReq(t, client, http.MethodPost, "/guided/actions", cancelBody,
		map[string]string{"Idempotency-Key": "k-guided-cancel"})
	resp.expect(t, http.StatusAccepted)
	var guided httpapi.ActionResponse
	resp.decode(t, &guided)
	if guided.Owner.Kind != "guided" || guided.Owner.ID != "" || guided.State != "done" ||
		guided.Outcome["noop"] != true {
		t.Fatalf("guided cancel action = %+v", guided)
	}
}

func TestActionPayloadStrictDecodeRoute(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)
	created := createChatForTest(t, h, client, "Strict Payload Chat")
	chatPath := "/chats/" + created.ID + "/actions"

	// Image payload with an unknown field rejects at admission.
	resp := h.jsonReq(t, client, http.MethodPost, chatPath, map[string]any{
		"type":    "image",
		"payload": map[string]any{"mode": "raw", "prompt": "cat", "bogus": 1},
	}, map[string]string{"Idempotency-Key": "strict-image-unknown"})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("unknown image field code = %q", e.Code)
	}

	// Non-object action payload is validation.
	resp = h.request(t, client, http.MethodPost, chatPath,
		[]byte(`{"type":"image","payload":[]}`), "application/json",
		map[string]string{"Idempotency-Key": "strict-image-array"})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("non-object payload code = %q", e.Code)
	}

	// Regenerate override validation runs at admission.
	resp = h.jsonReq(t, client, http.MethodPost, chatPath, map[string]any{
		"type":    "image.regenerate",
		"payload": map[string]any{"image_id": "img1", "overrides": map[string]any{"bogus": 1}},
	}, map[string]string{"Idempotency-Key": "strict-regen-override"})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("bad regenerate override code = %q", e.Code)
	}
}

func TestActionSSEStreamResumeAndJobRoutes(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	sess := h.setupAdmin(t, client)
	sp := chatTestSpace(t, h, sess.Account.ID)
	configureTestImageConnection(t, sp)
	created := createChatForTest(t, h, client, "SSE Chat")

	release := make(chan struct{})
	var releaseOnce sync.Once
	unblock := func() { releaseOnce.Do(func() { close(release) }) }
	t.Cleanup(unblock)
	exec := testExecutor{run: func(ctx context.Context, job *generation.JobHandle) (map[string]any, error) {
		job.EmitArtifact("image", map[string]any{"image_id": "img_1"})
		select {
		case <-release:
			return map[string]any{"image_id": "img_1"}, nil
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}}
	if err := sp.Generation.ReplaceExecutor(generation.KindImage, exec); err != nil {
		t.Fatalf("ReplaceExecutor: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	reqBody := []byte(`{"type":"image","payload":{"mode":"raw","prompt":"cat"}}`)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, h.ts.URL+"/chats/"+created.ID+"/actions", bytes.NewReader(reqBody))
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	req.Header.Set("Idempotency-Key", "sse-image-1")
	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("SSE action request: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		data, _ := io.ReadAll(resp.Body)
		t.Fatalf("SSE status = %d, want 200; body=%s", resp.StatusCode, string(data))
	}
	if got := resp.Header.Get("Content-Type"); !strings.HasPrefix(got, "text/event-stream") {
		t.Fatalf("SSE Content-Type = %q", got)
	}
	if got := resp.Header.Get("Cache-Control"); got != "no-cache" {
		t.Fatalf("SSE Cache-Control = %q", got)
	}
	if got := resp.Header.Get("X-Accel-Buffering"); got != "no" {
		t.Fatalf("SSE X-Accel-Buffering = %q", got)
	}
	frames, err := scanActionSSEFrames(resp.Body, func(frame actionSSEFrame) {
		if frame.Event == "artifact" {
			unblock()
		}
	})
	if err != nil {
		t.Fatalf("scan SSE frames: %v", err)
	}
	events := map[string]actionSSEFrame{}
	for _, frame := range frames {
		events[frame.Event] = frame
	}
	for _, want := range []string{"start", "artifact", "job_done"} {
		if _, ok := events[want]; !ok {
			t.Fatalf("SSE frames missing %q: %+v", want, frames)
		}
	}
	var startData struct {
		JobID    string `json:"job_id"`
		ActionID string `json:"action_id"`
	}
	if err := json.Unmarshal([]byte(events["start"].Data), &startData); err != nil {
		t.Fatalf("decode start frame: %v (%s)", err, events["start"].Data)
	}
	if startData.JobID == "" || startData.ActionID == "" {
		t.Fatalf("start frame = %+v", startData)
	}
	if !strings.Contains(events["artifact"].Data, `"image_id":"img_1"`) {
		t.Fatalf("artifact frame = %s", events["artifact"].Data)
	}
	if events["start"].ID >= events["artifact"].ID || events["artifact"].ID >= events["job_done"].ID {
		t.Fatalf("frame ids not increasing: start=%d artifact=%d done=%d",
			events["start"].ID, events["artifact"].ID, events["job_done"].ID)
	}

	// GET /jobs/{jobID} returns the finished job view.
	respJob := h.jsonReq(t, client, http.MethodGet, "/jobs/"+startData.JobID, nil)
	respJob.expect(t, http.StatusOK)
	var job httpapi.JobResponse
	respJob.decode(t, &job)
	if job.ID != startData.JobID || job.ActionID != startData.ActionID ||
		job.Kind != "image" || job.State != "done" || job.ChatID != created.ID {
		t.Fatalf("job response = %+v", job)
	}
	if job.TargetLock == nil || job.TargetLock.ChatID != created.ID ||
		job.TargetLock.Member != "" || job.TargetLock.Turn != "" || job.TargetLock.Type != "image" {
		t.Fatalf("job target lock = %+v, want canonical chat image lock", job.TargetLock)
	}
	if !strings.Contains(string(respJob.Body), `"target_lock":{`) {
		t.Fatalf("job response missing target_lock object: %s", string(respJob.Body))
	}

	// Terminal job event attach/resume returns snapshot plus terminal frame.
	respEvents := h.request(t, client, http.MethodGet, "/jobs/"+startData.JobID+"/events", nil, "",
		map[string]string{"Last-Event-ID": "1"})
	respEvents.expect(t, http.StatusOK)
	if got := respEvents.Header.Get("Content-Type"); !strings.HasPrefix(got, "text/event-stream") {
		t.Fatalf("job events Content-Type = %q", got)
	}
	resumeFrames, err := scanActionSSEFrames(bytes.NewReader(respEvents.Body), nil)
	if err != nil {
		t.Fatalf("scan resume frames: %v", err)
	}
	resumeEvents := map[string]bool{}
	for _, frame := range resumeFrames {
		resumeEvents[frame.Event] = true
	}
	if !resumeEvents["snapshot"] || !resumeEvents["job_done"] {
		t.Fatalf("resume frames = %+v, want snapshot + job_done", resumeFrames)
	}

	// Invalid Last-Event-ID is validation before headers.
	respBad := h.request(t, client, http.MethodGet, "/jobs/"+startData.JobID+"/events", nil, "",
		map[string]string{"Last-Event-ID": "nope"})
	respBad.expect(t, http.StatusBadRequest)
	if e := respBad.errorBody(t); e.Code != "validation" {
		t.Fatalf("invalid Last-Event-ID code = %q", e.Code)
	}
	if ct := respBad.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("invalid Last-Event-ID Content-Type = %q", ct)
	}

	// Unknown/lost jobs map to 410 job_lost.
	respMissing := h.jsonReq(t, client, http.MethodGet, "/jobs/nope", nil)
	respMissing.expect(t, http.StatusGone)
	if e := respMissing.errorBody(t); e.Code != "job_lost" {
		t.Fatalf("missing job code = %q", e.Code)
	}
	respMissingEvents := h.jsonReq(t, client, http.MethodGet, "/jobs/nope/events", nil)
	respMissingEvents.expect(t, http.StatusGone)
	if e := respMissingEvents.errorBody(t); e.Code != "job_lost" {
		t.Fatalf("missing job events code = %q", e.Code)
	}
	if ct := respMissingEvents.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("missing job events Content-Type = %q", ct)
	}
}

func TestChatStateImagesActionsJobsAndHistoryLimit(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	sess := h.setupAdmin(t, client)
	sp := chatTestSpace(t, h, sess.Account.ID)
	configureTestImageConnection(t, sp)
	created := createChatForTest(t, h, client, "State Chat")

	release := make(chan struct{})
	var releaseOnce sync.Once
	unblock := func() { releaseOnce.Do(func() { close(release) }) }
	t.Cleanup(unblock)
	entered := make(chan struct{}, 1)
	exec := testExecutor{run: func(ctx context.Context, job *generation.JobHandle) (map[string]any, error) {
		select {
		case entered <- struct{}{}:
		default:
		}
		select {
		case <-release:
			return map[string]any{"ok": true}, nil
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}}
	if err := sp.Generation.ReplaceExecutor(generation.KindImage, exec); err != nil {
		t.Fatalf("ReplaceExecutor: %v", err)
	}

	// Submit a blocking image job and wait until it is running.
	resp := h.jsonReq(t, client, http.MethodPost, "/chats/"+created.ID+"/actions",
		map[string]any{"type": "image", "payload": map[string]any{"mode": "raw", "prompt": "cat"}},
		map[string]string{"Idempotency-Key": "state-image-1"})
	resp.expect(t, http.StatusAccepted)
	var submitted httpapi.ActionResponse
	resp.decode(t, &submitted)
	if submitted.ID == "" || submitted.JobID == "" {
		t.Fatalf("submitted image action = %+v", submitted)
	}
	select {
	case <-entered:
	case <-time.After(5 * time.Second):
		t.Fatal("fake image executor did not start")
	}

	// State snapshot carries non-null images/actions/jobs arrays.
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+created.ID+"/state", nil)
	resp.expect(t, http.StatusOK)
	if !strings.Contains(string(resp.Body), `"images":[]`) {
		t.Fatalf("state body missing empty images array: %s", string(resp.Body))
	}
	var state httpapi.ChatStateResponse
	resp.decode(t, &state)
	if state.Images == nil || len(state.Images) != 0 {
		t.Fatalf("state images = %#v, want empty non-nil", state.Images)
	}
	foundAction := false
	for _, act := range state.Actions {
		if act.ID == submitted.ID {
			foundAction = act.State == "running" && act.JobID == submitted.JobID && act.Type == "image"
		}
	}
	if !foundAction {
		t.Fatalf("state actions missing running image action %s: %+v", submitted.ID, state.Actions)
	}
	foundJob := false
	for _, job := range state.Jobs {
		if job.ID == submitted.JobID {
			foundJob = job.State == "running" && job.ActionID == submitted.ID &&
				job.Kind == "image" && job.ChatID == created.ID
		}
	}
	if !foundJob {
		t.Fatalf("state jobs missing running image job %s: %+v", submitted.JobID, state.Jobs)
	}

	// Chat history.main_turns override drives the default state row limit.
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+created.ID+"/settings", nil)
	resp.expect(t, http.StatusOK)
	var settingsResp httpapi.ChatSettingsResponse
	resp.decode(t, &settingsResp)
	resp = h.jsonReq(t, client, http.MethodPatch, "/chats/"+created.ID+"/settings", map[string]any{
		"expected_revision": settingsResp.Settings.Revision,
		"patch":             map[string]any{"history.main_turns": 2},
	})
	resp.expect(t, http.StatusOK)
	for i := 0; i < 3; i++ {
		if _, err := sp.Chat.AppendRow(context.Background(), created.ID, chat.RowInput{Role: "user", Text: "row"}); err != nil {
			t.Fatalf("AppendRow %d: %v", i, err)
		}
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+created.ID+"/state", nil)
	resp.expect(t, http.StatusOK)
	var limited httpapi.ChatStateResponse
	resp.decode(t, &limited)
	if len(limited.Rows) != 2 || !limited.HasMoreRows {
		t.Fatalf("history-limited state rows = %d has_more=%v, want 2/true", len(limited.Rows), limited.HasMoreRows)
	}
	if limited.Images == nil || len(limited.Images) != 0 {
		t.Fatalf("limited state images = %#v, want empty non-nil", limited.Images)
	}

	// Cancel the active image action; the job settles cancelled.
	resp = h.jsonReq(t, client, http.MethodPost, "/chats/"+created.ID+"/actions",
		map[string]any{"type": "cancel", "payload": map[string]any{}},
		map[string]string{"Idempotency-Key": "state-cancel-1"})
	resp.expect(t, http.StatusAccepted)
	var cancelAct httpapi.ActionResponse
	resp.decode(t, &cancelAct)
	if cancelAct.Outcome["cancel_requested"] != true || cancelAct.Outcome["job_id"] != submitted.JobID {
		t.Fatalf("cancel outcome = %+v, want cancel_requested job %s", cancelAct.Outcome, submitted.JobID)
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		respJob := h.jsonReq(t, client, http.MethodGet, "/jobs/"+submitted.JobID, nil)
		if respJob.Status == http.StatusOK {
			var view httpapi.JobResponse
			respJob.decode(t, &view)
			if view.State == "cancelled" {
				break
			}
		}
		if time.Now().After(deadline) {
			t.Fatalf("job %s did not settle cancelled", submitted.JobID)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestUniverseActionRouteSubmission(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	sess := h.setupAdmin(t, client)
	sp := chatTestSpace(t, h, sess.Account.ID)
	configureTestImageConnection(t, sp)

	exec := testExecutor{run: func(ctx context.Context, job *generation.JobHandle) (map[string]any, error) {
		return map[string]any{"ok": true}, nil
	}}
	if err := sp.Generation.ReplaceExecutor(generation.KindEntityImage, exec); err != nil {
		t.Fatalf("ReplaceExecutor entity image: %v", err)
	}

	// Unknown universe owner is 404 before any action is recorded.
	resp := h.jsonReq(t, client, http.MethodPost, "/universes/missing/actions",
		map[string]any{"type": "cancel", "payload": map[string]any{}},
		map[string]string{"Idempotency-Key": "universe-missing"})
	resp.expect(t, http.StatusNotFound)
	if e := resp.errorBody(t); e.Code != "not_found" {
		t.Fatalf("missing universe code = %q", e.Code)
	}

	resp = h.jsonReq(t, client, http.MethodPost, "/universes", map[string]any{
		"name": "Action Realm",
		"data": map[string]any{},
	})
	resp.expect(t, http.StatusOK)
	var created struct {
		Universe struct {
			ID string `json:"id"`
		} `json:"universe"`
	}
	resp.decode(t, &created)
	if created.Universe.ID == "" {
		t.Fatalf("universe create body = %s", string(resp.Body))
	}
	universePath := "/universes/" + created.Universe.ID + "/actions"

	// Unknown type for universe owner is validation.
	resp = h.jsonReq(t, client, http.MethodPost, universePath,
		map[string]any{"type": "bogus", "payload": map[string]any{}},
		map[string]string{"Idempotency-Key": "universe-bogus"})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("unknown universe action type code = %q", e.Code)
	}

	// Valid image.generate action runs on the universe owner.
	resp = h.jsonReq(t, client, http.MethodPost, universePath,
		map[string]any{"type": "image.generate", "payload": map[string]any{"mode": "raw", "prompt": "realm art"}},
		map[string]string{"Idempotency-Key": "universe-image-1"})
	resp.expect(t, http.StatusAccepted)
	var act httpapi.ActionResponse
	resp.decode(t, &act)
	if act.ID == "" || act.JobID == "" || act.Type != "image.generate" ||
		act.Owner.Kind != "universe" || act.Owner.ID != created.Universe.ID {
		t.Fatalf("universe image action = %+v", act)
	}
	deadline := time.Now().Add(5 * time.Second)
	var job httpapi.JobResponse
	for {
		respJob := h.jsonReq(t, client, http.MethodGet, "/jobs/"+act.JobID, nil)
		respJob.expect(t, http.StatusOK)
		respJob.decode(t, &job)
		if job.State == "done" || job.State == "error" || job.State == "cancelled" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("universe image job %s did not finish: %+v", act.JobID, job)
		}
		time.Sleep(5 * time.Millisecond)
	}
	if job.State != "done" || job.Kind != "entity_image" ||
		job.Owner.Kind != "universe" || job.Owner.ID != created.Universe.ID || job.ChatID != "" {
		t.Fatalf("universe image job = %+v", job)
	}

	// Cancel is accepted on the universe owner queue (no active job -> noop).
	resp = h.jsonReq(t, client, http.MethodPost, universePath,
		map[string]any{"type": "cancel", "payload": map[string]any{}},
		map[string]string{"Idempotency-Key": "universe-cancel-1"})
	resp.expect(t, http.StatusAccepted)
	var cancel httpapi.ActionResponse
	resp.decode(t, &cancel)
	if cancel.Type != "cancel" || cancel.Owner.Kind != "universe" || cancel.Owner.ID != created.Universe.ID ||
		cancel.Outcome["noop"] != true {
		t.Fatalf("universe cancel action = %+v", cancel)
	}
}
