package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/space"
	"chronicles-decree/server/internal/universe"
)

// e2eGate is a close-once synchronization gate used to block fake upstream
// handlers deterministically until a test releases them.
type e2eGate struct {
	ch   chan struct{}
	once sync.Once
}

func newE2EGate() *e2eGate { return &e2eGate{ch: make(chan struct{})} }

func (g *e2eGate) Close() {
	if g != nil {
		g.once.Do(func() { close(g.ch) })
	}
}

func (g *e2eGate) Wait() {
	if g != nil {
		<-g.ch
	}
}

type e2eEvent struct {
	Kind string // text | reasoning | usage | error
	Text string
}

// e2eReply scripts one upstream request.
type e2eReply struct {
	Status      int // 0 or 200 for SSE; non-2xx returns a JSON error
	RetryAfter  string
	ResponseID  string
	Events      []e2eEvent
	BeforeFirst *e2eGate // blocks after headers before the first event
	AfterEvent  int      // wait on AfterGate after this many events are written
	AfterGate   *e2eGate
	Sticky      bool   // reuse this reply for every later unexpected request
	Match       string // serve only a request whose messages contain this text
}

type e2eUpstreamRequest struct {
	Path    string
	Header  http.Header
	RawBody []byte
	Body    map[string]any
}

func (r e2eUpstreamRequest) StringField(key string) string {
	if r.Body == nil {
		return ""
	}
	v, _ := r.Body[key].(string)
	return v
}

func (r e2eUpstreamRequest) HasField(key string) bool {
	if r.Body == nil {
		return false
	}
	_, ok := r.Body[key]
	return ok
}

func (r e2eUpstreamRequest) MessageContents() []string {
	if r.Body == nil {
		return nil
	}
	raw, ok := r.Body["messages"].([]any)
	if !ok {
		return nil
	}
	out := make([]string, 0, len(raw))
	for _, item := range raw {
		msg, ok := item.(map[string]any)
		if !ok {
			continue
		}
		content, _ := msg["content"].(string)
		out = append(out, content)
	}
	return out
}

func (r e2eUpstreamRequest) AllMessageText() string {
	return strings.Join(r.MessageContents(), "\n")
}

type e2eFakeUpstream struct {
	srv      *httptest.Server
	mu       sync.Mutex
	replies  []e2eReply
	requests []e2eUpstreamRequest
	gates    []*e2eGate
	matched  []e2eReply
	wait     chan struct{}
}

func newE2EFakeUpstream(t *testing.T) *e2eFakeUpstream {
	t.Helper()
	f := &e2eFakeUpstream{wait: make(chan struct{})}
	f.srv = httptest.NewServer(http.HandlerFunc(f.serve))
	t.Cleanup(func() {
		f.mu.Lock()
		gates := append([]*e2eGate(nil), f.gates...)
		f.mu.Unlock()
		for _, g := range gates {
			g.Close()
		}
		f.srv.Close()
	})
	return f
}

func (f *e2eFakeUpstream) URL() string { return f.srv.URL }

func (f *e2eFakeUpstream) NewGate() *e2eGate {
	g := newE2EGate()
	f.mu.Lock()
	f.gates = append(f.gates, g)
	f.mu.Unlock()
	return g
}

func (f *e2eFakeUpstream) Queue(replies ...e2eReply) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, reply := range replies {
		if reply.Match != "" {
			f.matched = append(f.matched, reply)
			// Keeps later in-order replies aligned with the request count.
			reply = e2eReply{Status: http.StatusInternalServerError}
		}
		f.replies = append(f.replies, reply)
	}
}

func (f *e2eFakeUpstream) RequestCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.requests)
}

func (f *e2eFakeUpstream) RequestAt(i int) e2eUpstreamRequest {
	f.mu.Lock()
	defer f.mu.Unlock()
	if i < 0 || i >= len(f.requests) {
		return e2eUpstreamRequest{}
	}
	return f.requests[i]
}

func (f *e2eFakeUpstream) LastRequest() e2eUpstreamRequest {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.requests) == 0 {
		return e2eUpstreamRequest{}
	}
	return f.requests[len(f.requests)-1]
}

func (f *e2eFakeUpstream) notifyLocked() {
	if f.wait != nil {
		close(f.wait)
	}
	f.wait = make(chan struct{})
}

// WaitRequests blocks until at least n upstream requests have been recorded.
func (f *e2eFakeUpstream) WaitRequests(t *testing.T, n int) {
	t.Helper()
	timer := time.NewTimer(5 * time.Second)
	defer timer.Stop()
	for {
		f.mu.Lock()
		count := len(f.requests)
		ch := f.wait
		f.mu.Unlock()
		if count >= n {
			return
		}
		select {
		case <-ch:
		case <-timer.C:
			t.Fatalf("timed out waiting for %d upstream requests (got %d)", n, count)
		}
	}
}

func writeSSEJSON(w io.Writer, payload any) {
	raw, _ := json.Marshal(payload)
	_, _ = io.WriteString(w, "data: ")
	_, _ = w.Write(raw)
	_, _ = io.WriteString(w, "\n\n")
}

func e2eHasErrorEvent(events []e2eEvent) bool {
	for _, ev := range events {
		if ev.Kind == "error" {
			return true
		}
	}
	return false
}

func (f *e2eFakeUpstream) serve(w http.ResponseWriter, r *http.Request) {
	raw, _ := io.ReadAll(r.Body)
	var body map[string]any
	_ = json.Unmarshal(raw, &body)

	f.mu.Lock()
	idx := len(f.requests)
	f.requests = append(f.requests, e2eUpstreamRequest{
		Path: r.URL.Path, Header: r.Header.Clone(), RawBody: raw, Body: body,
	})
	var step e2eReply
	unexpected := false
	switch {
	case idx < len(f.replies):
		step = f.replies[idx]
	case len(f.replies) > 0 && f.replies[len(f.replies)-1].Sticky:
		step = f.replies[len(f.replies)-1]
	default:
		unexpected = true
		step = e2eReply{Status: http.StatusInternalServerError}
	}
	text := e2eUpstreamRequest{Body: body}.AllMessageText()
	for i, reply := range f.matched {
		if strings.Contains(text, reply.Match) {
			step, unexpected = reply, false
			f.matched = append(f.matched[:i:i], f.matched[i+1:]...)
			break
		}
	}
	f.notifyLocked()
	f.mu.Unlock()

	if unexpected {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = io.WriteString(w, `{"error":{"message":"unexpected upstream request","type":"fake_error"}}`)
		return
	}
	if step.Status != 0 && step.Status != http.StatusOK {
		if step.BeforeFirst != nil {
			step.BeforeFirst.Wait()
		}
		if step.RetryAfter != "" {
			w.Header().Set("Retry-After", step.RetryAfter)
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(step.Status)
		_, _ = io.WriteString(w, `{"error":{"message":"fake upstream error","type":"fake_error"}}`)
		return
	}

	if stream, _ := body["stream"].(bool); !stream {
		var text strings.Builder
		for _, ev := range step.Events {
			if ev.Kind == "text" {
				text.WriteString(ev.Text)
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{
			"message": map[string]any{"role": "assistant", "content": text.String()}, "finish_reason": "stop",
		}}})
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.WriteHeader(http.StatusOK)
	flusher, _ := w.(http.Flusher)
	flush := func() {
		if flusher != nil {
			flusher.Flush()
		}
	}
	flush()
	if step.BeforeFirst != nil {
		step.BeforeFirst.Wait()
	}
	id := step.ResponseID
	if id == "" {
		id = fmt.Sprintf("resp-fake-%d", idx+1)
	}
	for i, ev := range step.Events {
		switch ev.Kind {
		case "text":
			writeSSEJSON(w, map[string]any{
				"id":      id,
				"choices": []any{map[string]any{"delta": map[string]any{"content": ev.Text}}},
			})
		case "reasoning":
			writeSSEJSON(w, map[string]any{
				"id":      id,
				"choices": []any{map[string]any{"delta": map[string]any{"reasoning_content": ev.Text}}},
			})
		case "usage":
			writeSSEJSON(w, map[string]any{
				"id":      id,
				"choices": []any{},
				"usage":   map[string]any{"prompt_tokens": 1, "completion_tokens": 0},
			})
		case "finish":
			writeSSEJSON(w, map[string]any{
				"id":      id,
				"choices": []any{map[string]any{"delta": map[string]any{}, "finish_reason": ev.Text}},
			})
		case "error":
			writeSSEJSON(w, map[string]any{
				"error": map[string]any{"message": ev.Text, "type": "server_error"},
			})
		}
		flush()
		if step.AfterGate != nil && step.AfterEvent == i+1 {
			step.AfterGate.Wait()
		}
	}
	if !e2eHasErrorEvent(step.Events) {
		_, _ = io.WriteString(w, "data: [DONE]\n\n")
		flush()
	}
}

type e2eFixture struct {
	t      *testing.T
	h      *testHarness
	client *http.Client
	sp     *space.Space
	ctx    context.Context
	fake   *e2eFakeUpstream
	api    provider.API
	conn   provider.Connection
	card   universe.Card
}

func newE2EFixture(t *testing.T) *e2eFixture {
	t.Helper()
	return newE2EFixtureWith(t, harnessOptions{})
}

func newE2EFixtureWith(t *testing.T, opts harnessOptions) *e2eFixture {
	t.Helper()
	h := newHarness(t, opts)
	client := newJarClient(t)
	sess := h.setupAdmin(t, client)
	sp := chatTestSpace(t, h, sess.Account.ID)
	configureTestImageConnection(t, sp)
	ctx := context.Background()

	fake := newE2EFakeUpstream(t)

	snap, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, snap.Revision, map[string]any{
		"generation.adaptive.initial_cooldown_secs": 0,
		"generation.adaptive.max_cooldown_secs":     0,
		"generation.adaptive.max_retry_wait_secs":   0,
	}, nil); err != nil {
		t.Fatalf("Profile.Patch adaptive: %v", err)
	}

	apiRow, err := sp.Providers.CreateAPI(ctx, provider.APIInput{
		Name:           "E2E API",
		Protocol:       "openai",
		BaseURL:        fake.URL(),
		EndpointMode:   "api",
		AuthMode:       "bearer",
		MaxConcurrency: 1,
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	conn, err := sp.Providers.CreateConnection(ctx, provider.ConnectionInput{
		Name:           "e2e-conn",
		Type:           "chat",
		APIID:          apiRow.ID,
		Model:          "gpt-test",
		ContextSize:    8192,
		MaxConcurrency: 1,
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	card, err := sp.Universes.Create(ctx, universe.CardInput{
		Name: "E2E World",
		Data: universe.CardData{
			Instructions: []universe.InstructionSet{{
				Name: "core", Instructions: "World rules for {{self}}.", DefaultToggle: true,
			}},
			Scenarios: []universe.Scenario{{
				Name: "start", Instruction: "Start scene instruction.",
				Greetings: []string{"E2E greeting."},
			}},
		},
	})
	if err != nil {
		t.Fatalf("Universes.Create: %v", err)
	}
	return &e2eFixture{
		t: t, h: h, client: client, sp: sp, ctx: ctx,
		fake: fake, api: apiRow, conn: conn, card: card,
	}
}

func (f *e2eFixture) newChat(t *testing.T, name string) string {
	t.Helper()
	resp := f.h.jsonReq(t, f.client, http.MethodPost, "/chats", map[string]any{
		"name":            name,
		"universe_id":     f.card.ID,
		"scenario":        "",
		"connection_id":   f.conn.ID,
		"promptbook_refs": []string{},
	})
	resp.expect(t, http.StatusOK)
	var created httpapi.ChatResponse
	resp.decode(t, &created)
	if created.Chat.ID == "" {
		t.Fatalf("created chat missing id: %s", string(resp.Body))
	}
	return created.Chat.ID
}

func (f *e2eFixture) appendRow(t *testing.T, chatID string, in chat.RowInput) chat.Row {
	t.Helper()
	row, err := f.sp.Chat.AppendRow(f.ctx, chatID, in)
	if err != nil {
		t.Fatalf("AppendRow %+v: %v", in, err)
	}
	return row
}

func (f *e2eFixture) httpState(t *testing.T, chatID string) httpapi.ChatStateResponse {
	t.Helper()
	resp := f.h.jsonReq(t, f.client, http.MethodGet, "/chats/"+chatID+"/state", nil)
	resp.expect(t, http.StatusOK)
	var state httpapi.ChatStateResponse
	resp.decode(t, &state)
	return state
}

func (f *e2eFixture) dbRows(t *testing.T, chatID string) []chat.Row {
	t.Helper()
	state, err := f.sp.Chat.State(f.ctx, chatID, 200)
	if err != nil {
		t.Fatalf("Chat.State: %v", err)
	}
	return state.Rows
}

func (f *e2eFixture) submitAction(t *testing.T, chatID, typ string, payload any, key string) *apiResponse {
	t.Helper()
	return f.h.jsonReq(t, f.client, http.MethodPost, "/chats/"+chatID+"/actions",
		map[string]any{"type": typ, "payload": payload},
		map[string]string{"Idempotency-Key": key})
}

func (f *e2eFixture) openActionSSE(t *testing.T, chatID, typ string, payload any, key string) (*http.Response, context.CancelFunc) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	t.Cleanup(cancel)
	data, err := json.Marshal(map[string]any{"type": typ, "payload": payload})
	if err != nil {
		t.Fatalf("marshal action: %v", err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, f.h.ts.URL+"/chats/"+chatID+"/actions", bytes.NewReader(data))
	if err != nil {
		t.Fatalf("new action request: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	req.Header.Set("Idempotency-Key", key)
	resp, err := f.client.Do(req)
	if err != nil {
		t.Fatalf("SSE action request: %v", err)
	}
	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		t.Fatalf("SSE action status = %d, want 200; body=%s", resp.StatusCode, string(body))
	}
	return resp, cancel
}

func assertE2ESSEHeaders(t *testing.T, resp *http.Response) {
	t.Helper()
	if got := resp.Header.Get("Content-Type"); !strings.HasPrefix(got, "text/event-stream") {
		t.Fatalf("SSE Content-Type = %q", got)
	}
	if got := resp.Header.Get("Cache-Control"); got != "no-cache" {
		t.Fatalf("SSE Cache-Control = %q", got)
	}
	if got := resp.Header.Get("X-Accel-Buffering"); got != "no" {
		t.Fatalf("SSE X-Accel-Buffering = %q", got)
	}
}

func readE2EFrames(t *testing.T, resp *http.Response, onFrame func(actionSSEFrame)) []actionSSEFrame {
	t.Helper()
	defer resp.Body.Close()
	frames, err := scanActionSSEFrames(resp.Body, onFrame)
	if err != nil {
		t.Fatalf("scan SSE frames: %v", err)
	}
	return frames
}

func e2eFrameData[T any](t *testing.T, fr actionSSEFrame) T {
	t.Helper()
	var out T
	if err := json.Unmarshal([]byte(fr.Data), &out); err != nil {
		t.Fatalf("decode %s frame %q: %v", fr.Event, fr.Data, err)
	}
	return out
}

func e2eEventNames(frames []actionSSEFrame) []string {
	out := make([]string, len(frames))
	for i, fr := range frames {
		out[i] = fr.Event
	}
	return out
}

func e2eAssertMonotonicIDs(t *testing.T, frames []actionSSEFrame) {
	t.Helper()
	var prev int64
	for i, fr := range frames {
		if fr.ID <= prev {
			t.Fatalf("frame %d (%s) id=%d not > previous %d", i, fr.Event, fr.ID, prev)
		}
		prev = fr.ID
	}
}

func e2eFindEvent(t *testing.T, frames []actionSSEFrame, event string) int {
	t.Helper()
	for i, fr := range frames {
		if fr.Event == event {
			return i
		}
	}
	t.Fatalf("SSE frames missing event %q: %v", event, e2eEventNames(frames))
	return -1
}

func e2eFirstCommitIndex(t *testing.T, frames []actionSSEFrame, match func(generation.CommitPayload) bool) int {
	t.Helper()
	for i, fr := range frames {
		if fr.Event != "commit" {
			continue
		}
		p := e2eFrameData[generation.CommitPayload](t, fr)
		if match(p) {
			return i
		}
	}
	t.Fatalf("no matching commit frame in %v", e2eEventNames(frames))
	return -1
}

func e2eCommitPayloads(t *testing.T, frames []actionSSEFrame) []generation.CommitPayload {
	t.Helper()
	out := make([]generation.CommitPayload, 0)
	for _, fr := range frames {
		if fr.Event == "commit" {
			out = append(out, e2eFrameData[generation.CommitPayload](t, fr))
		}
	}
	return out
}

func e2eCommitRows(t *testing.T, frames []actionSSEFrame) []generation.EventRow {
	t.Helper()
	out := make([]generation.EventRow, 0)
	for _, p := range e2eCommitPayloads(t, frames) {
		out = append(out, p.Rows...)
	}
	return out
}

func e2eStagePayloads(t *testing.T, frames []actionSSEFrame) []generation.StagePayload {
	t.Helper()
	out := make([]generation.StagePayload, 0)
	for _, fr := range frames {
		if fr.Event == "stage" {
			out = append(out, e2eFrameData[generation.StagePayload](t, fr))
		}
	}
	return out
}

func e2eHasStageEvent(t *testing.T, frames []actionSSEFrame, stage, state string) bool {
	t.Helper()
	for _, p := range e2eStagePayloads(t, frames) {
		if p.Stage == stage && p.State == state {
			return true
		}
	}
	return false
}

// e2eProvisional applies delta/retract frames in order exactly like the job
// rollup: delta appends, retract removes rune counts from the tail.
func e2eProvisional(t *testing.T, frames []actionSSEFrame, stage string) (string, []string, []int) {
	t.Helper()
	provisional := ""
	var deltas []string
	var retracts []int
	for _, fr := range frames {
		switch fr.Event {
		case "delta":
			p := e2eFrameData[generation.DeltaPayload](t, fr)
			if p.Stage != stage {
				continue
			}
			deltas = append(deltas, p.Text)
			provisional += p.Text
		case "retract":
			p := e2eFrameData[generation.RetractPayload](t, fr)
			if p.Stage != stage {
				continue
			}
			retracts = append(retracts, p.Runes)
			runes := []rune(provisional)
			remove := p.Runes
			if remove > len(runes) {
				remove = len(runes)
			}
			provisional = string(runes[:len(runes)-remove])
		}
	}
	return provisional, deltas, retracts
}

func e2eWaitFor(t *testing.T, timeout time.Duration, desc string, fn func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for {
		if fn() {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", desc)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// e2eTerminalSnapshot reads the terminal replay snapshot for a finished job.
func e2eTerminalSnapshot(t *testing.T, f *e2eFixture, jobID string) generation.SnapshotPayload {
	t.Helper()
	s, err := f.sp.Generation.OpenJobStream(f.ctx, jobID, 0)
	if err != nil {
		t.Fatalf("OpenJobStream %s: %v", jobID, err)
	}
	defer s.Close()
	_, ev, data, err := s.Next(f.ctx)
	if err != nil {
		t.Fatalf("terminal snapshot Next: %v", err)
	}
	if ev != "snapshot" {
		t.Fatalf("terminal stream first event = %s, want snapshot", ev)
	}
	var snap generation.SnapshotPayload
	if err := json.Unmarshal(data, &snap); err != nil {
		t.Fatalf("decode terminal snapshot: %v", err)
	}
	return snap
}

func (f *e2eFixture) patchSettings(t *testing.T, chatID string, patch map[string]any) httpapi.ChatSettingsResponse {
	t.Helper()
	resp := f.h.jsonReq(t, f.client, http.MethodGet, "/chats/"+chatID+"/settings", nil)
	resp.expect(t, http.StatusOK)
	var got httpapi.ChatSettingsResponse
	resp.decode(t, &got)
	resp = f.h.jsonReq(t, f.client, http.MethodPatch, "/chats/"+chatID+"/settings", map[string]any{
		"expected_revision": got.Settings.Revision,
		"patch":             patch,
	})
	resp.expect(t, http.StatusOK)
	var patched httpapi.ChatSettingsResponse
	resp.decode(t, &patched)
	return patched
}

func (f *e2eFixture) putParty(t *testing.T, chatID, responseMode, universeReaction string, members []map[string]any) httpapi.Party {
	t.Helper()
	resp := f.h.jsonReq(t, f.client, http.MethodGet, "/chats/"+chatID+"/party", nil)
	resp.expect(t, http.StatusOK)
	var current httpapi.PartyResponse
	resp.decode(t, &current)
	resp = f.h.jsonReq(t, f.client, http.MethodPut, "/chats/"+chatID+"/party", map[string]any{
		"expected_revision": current.Party.Revision,
		"user":              map[string]any{"name": "Tester", "character_id": ""},
		"members":           members,
		"order":             "roster",
		"response_mode":     responseMode,
		"universe_reaction": universeReaction,
	})
	resp.expect(t, http.StatusOK)
	var out httpapi.PartyResponse
	resp.decode(t, &out)
	return out.Party
}

func e2ePartyMember(name, characterID string, present bool, triggers []string) map[string]any {
	return map[string]any{
		"id":           "",
		"name":         name,
		"character_id": characterID,
		"enabled":      true,
		"present":      present,
		"trigger_mode": "normal",
		"triggers":     triggers,
		"toggles":      map[string]bool{},
		"toggle_state": map[string]any{},
		"overrides":    map[string]any{},
	}
}

func e2eContainsNonEmptyField(t *testing.T, req e2eUpstreamRequest, field, context string) string {
	t.Helper()
	v := req.StringField(field)
	if strings.TrimSpace(v) == "" {
		t.Fatalf("%s request missing non-empty %s; body=%s", context, field, string(req.RawBody))
	}
	return v
}

func e2ePreviousResponseID(req e2eUpstreamRequest) string {
	if v, ok := req.Body["previous_response_id"].(string); ok {
		return v
	}
	return ""
}

// e2eBlockingImageExecutor creates a blocking image executor that emits one
// artifact before blocking; each Run sends its gate to entered.
type e2eBlockedImageCall struct {
	jobID string
	gate  chan struct{}
}

func e2eRegisterBlockingImageExecutor(t *testing.T, sp *space.Space) <-chan e2eBlockedImageCall {
	t.Helper()
	entered := make(chan e2eBlockedImageCall, 8)
	exec := testExecutor{run: func(ctx context.Context, job *generation.JobHandle) (map[string]any, error) {
		job.EmitArtifact("image", map[string]any{"job_id": job.ID()})
		gate := make(chan struct{})
		select {
		case entered <- e2eBlockedImageCall{jobID: job.ID(), gate: gate}:
		default:
		}
		select {
		case <-gate:
			return map[string]any{"image_id": "img_e2e_done"}, nil
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}}
	if err := sp.Generation.ReplaceExecutor(generation.KindImage, exec); err != nil {
		t.Fatalf("ReplaceExecutor image: %v", err)
	}
	return entered
}

func e2eWaitBlockedCall(t *testing.T, entered <-chan e2eBlockedImageCall) e2eBlockedImageCall {
	t.Helper()
	select {
	case call := <-entered:
		return call
	case <-time.After(5 * time.Second):
		t.Fatal("blocking image executor did not start")
		return e2eBlockedImageCall{}
	}
}

func e2eBlockedImageUnblock(t *testing.T, call e2eBlockedImageCall) {
	t.Helper()
	select {
	case <-call.gate:
	default:
		close(call.gate)
	}
}
