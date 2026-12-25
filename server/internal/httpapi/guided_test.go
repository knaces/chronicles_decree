package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/space"
)

func TestGuidedRouteRegistrationMetadata(t *testing.T) {
	noReq := reflect.TypeOf(httpapi.NoRequest{})
	catalogRes := reflect.TypeOf(httpapi.GuidedCatalogResponse{})
	previewReq := reflect.TypeOf(httpapi.GuidedPreviewRequest{})
	previewRes := reflect.TypeOf(httpapi.GuidedPreviewResponse{})

	base := httpapi.NewRegistry()
	httpapi.RegisterRoutes(base, httpapi.Deps{Modules: []httpapi.RouteModule{}})
	before := len(base.Routes())
	httpapi.RegisterGuidedRoutes(base, httpapi.Deps{})
	added := base.Routes()[before:]
	if len(added) != 3 {
		t.Fatalf("guided routes = %d, want 3", len(added))
	}
	wants := map[string]struct {
		req, res reflect.Type
	}{
		"GET /guided":          {noReq, catalogRes},
		"POST /guided/preview": {previewReq, previewRes},
		"POST /guided/page":    {reflect.TypeOf(httpapi.GuidedPageRequest{}), reflect.TypeOf(httpapi.GuidedPageResponse{})},
	}
	for _, rt := range added {
		w, ok := wants[rt.Method+" "+rt.Path]
		if !ok {
			t.Fatalf("unexpected guided route %s %s", rt.Method, rt.Path)
		}
		if rt.Access != httpapi.AccessSession || rt.Summary == "" || rt.Request != w.req || rt.Response != w.res || rt.Stream {
			t.Fatalf("guided route %s metadata = %+v", rt.Path, rt)
		}
	}

	full := httpapi.NewRegistry()
	httpapi.RegisterRoutes(full, httpapi.Deps{})
	seen := map[string]bool{}
	for _, rt := range full.Routes() {
		key := rt.Method + " " + rt.Path
		if seen[key] {
			t.Fatalf("duplicate default route %s", key)
		}
		seen[key] = true
		if _, ok := wants[key]; ok {
			if rt.Access != httpapi.AccessSession || rt.Request != wants[key].req || rt.Response != wants[key].res {
				t.Fatalf("default guided route %s metadata = %+v", key, rt)
			}
		}
	}
	if !seen["POST /guided/actions"] {
		t.Fatal("default route set missing POST /guided/actions")
	}
}

type guidedProviderFixture struct {
	h      *testHarness
	client *http.Client
	sp     *space.Space
	conn   provider.Connection
	hits   *int32
}

// newGuidedProviderFixture starts a fake upstream OpenAI server, creates the
// secret/API/chat connection rows, and points profile guided.connection_id at
// the connection.
func newGuidedProviderFixture(t *testing.T, upstream http.Handler) *guidedProviderFixture {
	t.Helper()
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	sess := h.setupAdmin(t, client)
	sp := chatTestSpace(t, h, sess.Account.ID)
	ctx := context.Background()

	var hits int32
	wrapped := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&hits, 1)
		upstream.ServeHTTP(w, r)
	}))
	t.Cleanup(wrapped.Close)

	if _, err := sp.Secrets.Set(ctx, "guided-secret", "sk-test", ""); err != nil {
		t.Fatalf("Secrets.Set: %v", err)
	}
	apiRow, err := sp.Providers.CreateAPI(ctx, provider.APIInput{
		Name:           "Guided API",
		Protocol:       "openai",
		BaseURL:        wrapped.URL + "/v1",
		EndpointMode:   "api",
		AuthMode:       "bearer",
		SecretName:     "guided-secret",
		MaxConcurrency: 1,
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	conn, err := sp.Providers.CreateConnection(ctx, provider.ConnectionInput{
		Name:           "guided-conn",
		Type:           "chat",
		APIID:          apiRow.ID,
		Model:          "gpt-test",
		Tokenizer:      "rune",
		ContextSize:    16384,
		MaxConcurrency: 1,
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	patchGuidedProfile(t, sp, map[string]any{"guided.connection_id": conn.ID}, nil)
	return &guidedProviderFixture{h: h, client: client, sp: sp, conn: conn, hits: &hits}
}

func patchGuidedProfile(t *testing.T, sp *space.Space, patch map[string]any, clear []string) {
	t.Helper()
	ctx := context.Background()
	snap, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, snap.Revision, patch, clear); err != nil {
		t.Fatalf("Profile.Patch: %v", err)
	}
}

func (f *guidedProviderFixture) createConnection(t *testing.T, name, connType string, contextSize int) provider.Connection {
	t.Helper()
	ctx := context.Background()
	apiRow, err := f.sp.Providers.CreateAPI(ctx, provider.APIInput{
		Name:           "Guided API " + name,
		Protocol:       "openai",
		BaseURL:        "http://127.0.0.1:9/v1",
		EndpointMode:   "api",
		AuthMode:       "bearer",
		SecretName:     "guided-secret",
		MaxConcurrency: 1,
	})
	if err != nil {
		t.Fatalf("CreateAPI(%s): %v", name, err)
	}
	model := "gpt-test"
	if connType == "image" {
		model = "img-model"
	}
	conn, err := f.sp.Providers.CreateConnection(ctx, provider.ConnectionInput{
		Name:           name,
		Type:           connType,
		APIID:          apiRow.ID,
		Model:          model,
		Tokenizer:      "rune",
		ContextSize:    contextSize,
		MaxConcurrency: 1,
	})
	if err != nil {
		t.Fatalf("CreateConnection(%s): %v", name, err)
	}
	return conn
}

func noProviderUpstream(t *testing.T) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("unexpected provider call: %s %s", r.Method, r.URL.Path)
		http.Error(w, "unexpected", http.StatusInternalServerError)
	})
}

func TestGuidedCatalogPreviewAndPreflightHTTP(t *testing.T) {
	f := newGuidedProviderFixture(t, noProviderUpstream(t))
	ctx := context.Background()
	before, err := f.sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}

	// GET /guided catalog.
	resp := f.h.jsonReq(t, f.client, http.MethodGet, "/guided", nil)
	resp.expect(t, http.StatusOK)
	var cat httpapi.GuidedCatalogResponse
	resp.decode(t, &cat)
	if len(cat.Scopes) != 6 || cat.Scopes[0].Kind != "universe" || cat.Scopes[4].Kind != "lorebook" {
		t.Fatalf("catalog scopes = %+v", cat.Scopes)
	}
	if !slices.Equal(cat.Scopes[0].NextKinds, []string{"scenario", "lorebook", "character"}) {
		t.Fatalf("universe next_kinds = %v", cat.Scopes[0].NextKinds)
	}
	if len(cat.Scopes[1].NextKinds) != 1 || cat.Scopes[1].NextKinds[0] != "greeting" {
		t.Fatalf("scenario next_kinds = %v", cat.Scopes[1].NextKinds)
	}
	if len(cat.Scopes[2].NextKinds) != 0 || len(cat.Scopes[3].NextKinds) != 0 {
		t.Fatalf("terminal next_kinds = %v / %v", cat.Scopes[2].NextKinds, cat.Scopes[3].NextKinds)
	}
	if cat.ConnectionID != f.conn.ID || cat.CatalogVersion == "" {
		t.Fatalf("catalog connection/version = %q/%q", cat.ConnectionID, cat.CatalogVersion)
	}
	if len(cat.Templates) != 6 || len(cat.Schemas) != 6 {
		t.Fatalf("catalog templates/schemas = %d/%d", len(cat.Templates), len(cat.Schemas))
	}

	// POST /guided/preview renders a prompt without calling the provider.
	resp = f.h.jsonReq(t, f.client, http.MethodPost, "/guided/preview", map[string]any{
		"kind":  "universe",
		"brief": "Soft sci-fi desert traders",
	})
	resp.expect(t, http.StatusOK)
	var preview httpapi.GuidedPreviewResponse
	resp.decode(t, &preview)
	if preview.Kind != "universe" || !preview.Fits || preview.PromptTokens <= 0 ||
		preview.ContextSize != 16384 || preview.TemplateSource != "shipped" || preview.SchemaSource != "shipped" {
		t.Fatalf("preview = %+v", preview)
	}
	if !strings.Contains(preview.Prompt, "Soft sci-fi desert traders") || strings.Contains(preview.Prompt, "{{SCHEMA}}") {
		t.Fatalf("preview prompt = %s", preview.Prompt)
	}
	if len(preview.Blocks) != 2 || preview.Blocks[0].Tokens <= 0 {
		t.Fatalf("preview blocks = %+v", preview.Blocks)
	}
	// Preview accepts host draft context and formats it into the prompt.
	hostContext := "host_surface: library:universes\nhost_draft:\n{\n  \"name\": \"X\"\n}"
	resp = f.h.jsonReq(t, f.client, http.MethodPost, "/guided/preview", map[string]any{
		"kind":    "scenario",
		"brief":   "A harbor chase",
		"context": hostContext,
	})
	resp.expect(t, http.StatusOK)
	var contextPreview httpapi.GuidedPreviewResponse
	resp.decode(t, &contextPreview)
	if !contextPreview.Fits || !strings.Contains(contextPreview.Prompt, hostContext) {
		t.Fatalf("context preview missing formatted context: %+v", contextPreview)
	}
	if atomic.LoadInt32(f.hits) != 0 {
		t.Fatalf("preview called provider %d times", atomic.LoadInt32(f.hits))
	}
	after, err := f.sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	if after.Revision != before.Revision {
		t.Fatalf("preview mutated profile revision %d -> %d", before.Revision, after.Revision)
	}
	active, err := f.sp.Generation.ListActiveActions(ctx, generation.Owner{Kind: generation.OwnerGuided})
	if err != nil {
		t.Fatalf("ListActiveActions: %v", err)
	}
	if len(active) != 0 {
		t.Fatalf("preview created actions: %+v", active)
	}

	// Preview validation errors.
	resp = f.h.jsonReq(t, f.client, http.MethodPost, "/guided/preview", map[string]any{"kind": "universe", "brief": " "})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("empty brief code = %q", e.Code)
	}
	imgConn := f.createConnection(t, "image-conn", "image", 4096)
	resp = f.h.jsonReq(t, f.client, http.MethodPost, "/guided/preview", map[string]any{
		"kind": "universe", "brief": "x", "connection_id": imgConn.ID,
	})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("image connection code = %q", e.Code)
	}
	tiny := f.createConnection(t, "tiny-conn", "chat", 40)
	resp = f.h.jsonReq(t, f.client, http.MethodPost, "/guided/preview", map[string]any{
		"kind": "universe", "brief": "x", "connection_id": tiny.ID,
	})
	resp.expect(t, http.StatusBadRequest)
	body := resp.mapBody(t)
	if body["code"] != "validation" || !strings.Contains(fmt.Sprint(body["error"]), "prompt tokens") {
		t.Fatalf("fit failure body = %+v", body)
	}
	if _, ok := body["context_size"]; !ok {
		t.Fatalf("fit failure details missing context_size: %+v", body)
	}

	// POST /guided/actions preflight runs before any action record is created.
	preflightFail := func(body map[string]any, code string, wantStatus int) {
		t.Helper()
		r := f.h.jsonReq(t, f.client, http.MethodPost, "/guided/actions", body,
			map[string]string{"Idempotency-Key": "pre-flight-1"})
		r.expect(t, wantStatus)
		if e := r.errorBody(t); e.Code != code {
			t.Fatalf("preflight %s code = %q, want %q; body=%s", body, e.Code, code, string(r.Body))
		}
	}
	preflightFail(map[string]any{"type": "card", "payload": map[string]any{"kind": "universe", "brief": "x", "extra": 1}}, "validation", http.StatusBadRequest)
	preflightFail(map[string]any{"type": "card", "payload": map[string]any{"kind": "universe", "brief": "x", "connection_id": imgConn.ID}}, "validation", http.StatusBadRequest)
	preflightFail(map[string]any{"type": "card", "payload": map[string]any{"kind": "universe", "brief": "x", "connection_id": tiny.ID}}, "validation", http.StatusBadRequest)
	preflightFail(map[string]any{"type": "card", "payload": map[string]any{"kind": "universe", "brief": "x", "template": "{{NOPE}} {{BRIEF}}"}}, "validation", http.StatusBadRequest)

	// Missing profile connection -> not_configured 400 before action creation.
	patchGuidedProfile(t, f.sp, nil, []string{"guided.connection_id"})
	preflightFail(map[string]any{"type": "card", "payload": map[string]any{"kind": "universe", "brief": "first"}}, "not_configured", http.StatusBadRequest)

	// The failed preflight created no action record: reuse the key with a
	// different (now valid) body and expect a fresh action, not idempotency_conflict.
	patchGuidedProfile(t, f.sp, map[string]any{"guided.connection_id": f.conn.ID}, nil)
	// Cancel avoids starting a provider job while proving the key is unused.
	resp = f.h.jsonReq(t, f.client, http.MethodPost, "/guided/actions", map[string]any{
		"type": "cancel", "payload": map[string]any{},
	}, map[string]string{"Idempotency-Key": "cancel-noop-1"})
	resp.expect(t, http.StatusAccepted)
	resp = f.h.jsonReq(t, f.client, http.MethodPost, "/guided/actions", map[string]any{
		"type": "card", "payload": map[string]any{"kind": "universe", "brief": "second", "template": "{{NOPE}} {{BRIEF}}"},
	}, map[string]string{"Idempotency-Key": "pre-flight-1"})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("reused key code = %q (action record leaked from preflight?)", e.Code)
	}
	if atomic.LoadInt32(f.hits) != 0 {
		t.Fatalf("preflight/preview called provider %d times", atomic.LoadInt32(f.hits))
	}
}

func sseChunk(w io.Writer, payload string) {
	_, _ = io.WriteString(w, "data: "+payload+"\n\n")
}

func writeArtifactSSE(w http.ResponseWriter, responseID, content, finishReason string) {
	w.Header().Set("Content-Type", "text/event-stream")
	flusher, _ := w.(http.Flusher)
	contentJSON, _ := json.Marshal(content)
	sseChunk(w, fmt.Sprintf(`{"id":%q,"choices":[{"delta":{"content":%s}}]}`, responseID, contentJSON))
	if flusher != nil {
		flusher.Flush()
	}
	sseChunk(w, fmt.Sprintf(`{"id":%q,"choices":[{"delta":{},"finish_reason":%q}]}`, responseID, finishReason))
	sseChunk(w, "[DONE]")
	if flusher != nil {
		flusher.Flush()
	}
}

type guidedMockUpstream struct {
	mu           sync.Mutex
	mode         string
	calls        int
	lastBody     string
	started      chan struct{}
	firstAttempt int
}

func (m *guidedMockUpstream) setMode(mode string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.mode = mode
}

func (m *guidedMockUpstream) callCount() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.calls
}

func (m *guidedMockUpstream) handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(io.LimitReader(r.Body, 1<<20))
		m.mu.Lock()
		m.calls++
		call := m.calls
		mode := m.mode
		m.lastBody = string(body)
		m.mu.Unlock()
		switch mode {
		case "success":
			writeArtifactSSE(w, "resp-guided-1", `{"greetings": ["Hello {{user}}"]}`, "stop")
		case "invalid":
			writeArtifactSSE(w, "resp-guided-bad", "not json at all", "stop")
		case "truncated":
			writeArtifactSSE(w, "resp-guided-trunc", `{"greetings": ["Hel`, "length")
		case "provider_error":
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusBadRequest)
			_, _ = io.WriteString(w, `{"error":{"message":"bad request"}}`)
		case "throttle":
			if call <= 1 {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusTooManyRequests)
				_, _ = io.WriteString(w, `{"error":{"message":"slow down"}}`)
				return
			}
			writeArtifactSSE(w, "resp-guided-retry", `{"greetings": ["Retried"]}`, "stop")
		case "cancel":
			w.Header().Set("Content-Type", "text/event-stream")
			flusher, _ := w.(http.Flusher)
			sseChunk(w, `{"id":"resp-guided-cancel","choices":[{"delta":{"content":"{\"greetings\": [\""}}]}`)
			if flusher != nil {
				flusher.Flush()
			}
			if m.started != nil {
				select {
				case m.started <- struct{}{}:
				default:
				}
			}
			<-r.Context().Done()
		default:
			w.WriteHeader(http.StatusInternalServerError)
		}
	})
}

func assertErrorFrame(t *testing.T, frames []actionSSEFrame, wantCode string) map[string]any {
	t.Helper()
	if len(frames) < 2 || frames[len(frames)-1].Event != "error" {
		t.Fatalf("frames = %+v, want terminal error event", frames)
	}
	var payload struct {
		Error   string         `json:"error"`
		Code    string         `json:"code"`
		Details map[string]any `json:"details"`
	}
	if err := json.Unmarshal([]byte(frames[len(frames)-1].Data), &payload); err != nil {
		t.Fatalf("decode error frame: %v (%s)", err, frames[len(frames)-1].Data)
	}
	if payload.Code != wantCode {
		t.Fatalf("error frame code = %q, want %q (payload=%+v)", payload.Code, wantCode, payload)
	}
	return payload.Details
}

func TestGuidedCardActionStreamSuccessAndDiagnostics(t *testing.T) {
	up := &guidedMockUpstream{mode: "success"}
	f := newGuidedProviderFixture(t, up.handler())

	body := map[string]any{"type": "card", "payload": map[string]any{"kind": "greeting", "brief": "Write an opening"}}
	resp := f.h.jsonReq(t, f.client, http.MethodPost, "/guided/actions", body, map[string]string{
		"Accept":          "text/event-stream",
		"Idempotency-Key": "guided-card-1",
	})
	resp.expect(t, http.StatusOK)
	if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "text/event-stream") {
		t.Fatalf("Content-Type = %q", ct)
	}
	frames, err := scanActionSSEFrames(bytes.NewReader(resp.Body), nil)
	if err != nil {
		t.Fatalf("scan frames: %v", err)
	}
	if len(frames) != 3 {
		t.Fatalf("frames (%d) = %+v, want start/artifact/job_done", len(frames), frames)
	}
	events := []string{frames[0].Event, frames[1].Event, frames[2].Event}
	if events[0] != "start" || events[1] != "artifact" || events[2] != "job_done" {
		t.Fatalf("events = %v", events)
	}
	var startPayload struct {
		ActionID  string `json:"action_id"`
		JobID     string `json:"job_id"`
		Operation string `json:"operation"`
	}
	if err := json.Unmarshal([]byte(frames[0].Data), &startPayload); err != nil {
		t.Fatalf("decode start: %v", err)
	}
	if startPayload.Operation != "guided" || startPayload.JobID == "" || startPayload.ActionID == "" {
		t.Fatalf("start payload = %+v", startPayload)
	}
	var artifactFound bool
	for _, frame := range frames {
		if frame.Event != "artifact" {
			continue
		}
		var payload struct {
			Kind string         `json:"kind"`
			Row  map[string]any `json:"row"`
		}
		if err := json.Unmarshal([]byte(frame.Data), &payload); err != nil {
			t.Fatalf("decode artifact: %v", err)
		}
		if payload.Kind != "guided" || payload.Row["kind"] != "greeting" {
			t.Fatalf("artifact payload = %+v", payload)
		}
		artifact, ok := payload.Row["artifact"].(map[string]any)
		if !ok || len(artifact["greetings"].([]any)) != 1 {
			t.Fatalf("artifact row = %+v", payload.Row)
		}
		artifactFound = true
	}
	if !artifactFound {
		t.Fatalf("artifact event missing: %+v", frames)
	}
	if frames[len(frames)-1].Event != "job_done" {
		t.Fatalf("terminal event = %s", frames[len(frames)-1].Event)
	}
	if up.callCount() != 1 {
		t.Fatalf("provider calls = %d, want 1", up.callCount())
	}
	// The provider received the rendered template + brief (not the bare brief).
	if !strings.Contains(up.lastBody, "Write an opening") || !strings.Contains(up.lastBody, "TARGET OUTPUT FORMAT") {
		t.Fatalf("provider request body missing rendered prompt: %s", up.lastBody)
	}

	// Idempotent replay returns the same action without a second provider call.
	replay := f.h.jsonReq(t, f.client, http.MethodPost, "/guided/actions", body,
		map[string]string{"Idempotency-Key": "guided-card-1"})
	replay.expect(t, http.StatusAccepted)
	var act httpapi.ActionResponse
	replay.decode(t, &act)
	if act.ID != startPayload.ActionID || act.State != "done" || act.JobID != startPayload.JobID {
		t.Fatalf("replayed action = %+v, want id %s", act, startPayload.ActionID)
	}
	if up.callCount() != 1 {
		t.Fatalf("provider calls after replay = %d, want 1", up.callCount())
	}
	// Same key with a different payload conflicts.
	conflict := f.h.jsonReq(t, f.client, http.MethodPost, "/guided/actions",
		map[string]any{"type": "card", "payload": map[string]any{"kind": "greeting", "brief": "different"}},
		map[string]string{"Idempotency-Key": "guided-card-1"})
	conflict.expect(t, http.StatusConflict)
	if e := conflict.errorBody(t); e.Code != "idempotency_conflict" {
		t.Fatalf("conflict code = %q", e.Code)
	}

	// Invalid model output -> terminal error guided_invalid with diagnostics.
	// Context from the card payload reaches the provider through the same
	// formatter as preview.
	hostContext := "host_surface: library:universes\nhost_draft:\n{\n  \"name\": \"Context World\"\n}"
	resp = f.h.jsonReq(t, f.client, http.MethodPost, "/guided/actions",
		map[string]any{"type": "card", "payload": map[string]any{
			"kind": "greeting", "brief": "Context opening", "context": hostContext,
		}},
		map[string]string{"Accept": "text/event-stream", "Idempotency-Key": "guided-card-context"})
	resp.expect(t, http.StatusOK)
	frames, err = scanActionSSEFrames(bytes.NewReader(resp.Body), nil)
	if err != nil {
		t.Fatalf("scan context frames: %v", err)
	}
	if frames[len(frames)-1].Event != "job_done" {
		t.Fatalf("context action frames = %+v", frames)
	}
	if up.callCount() != 2 || !strings.Contains(up.lastBody, "Context World") ||
		strings.Contains(up.lastBody, "{{CONTEXT}}") {
		t.Fatalf("provider body missing formatted context: %s", up.lastBody)
	}

	up.setMode("invalid")
	resp = f.h.jsonReq(t, f.client, http.MethodPost, "/guided/actions", body, map[string]string{
		"Accept": "text/event-stream", "Idempotency-Key": "guided-card-invalid",
	})
	resp.expect(t, http.StatusOK)
	frames, err = scanActionSSEFrames(bytes.NewReader(resp.Body), nil)
	if err != nil {
		t.Fatalf("scan invalid frames: %v", err)
	}
	details := assertErrorFrame(t, frames, "guided_invalid")
	if details["raw_tail"] != "not json at all" || details["response_id"] != "resp-guided-bad" || details["finish_reason"] != "stop" {
		t.Fatalf("guided_invalid details = %+v", details)
	}
	// Truncated output-cap response -> guided_invalid with truncation diagnostics.
	up.setMode("truncated")
	resp = f.h.jsonReq(t, f.client, http.MethodPost, "/guided/actions", body, map[string]string{
		"Accept": "text/event-stream", "Idempotency-Key": "guided-card-trunc",
	})
	resp.expect(t, http.StatusOK)
	frames, err = scanActionSSEFrames(bytes.NewReader(resp.Body), nil)
	if err != nil {
		t.Fatalf("scan truncated frames: %v", err)
	}
	details = assertErrorFrame(t, frames, "guided_invalid")
	if details["finish_reason"] != "length" || details["truncation_cause"] != "output_cap" || details["truncated"] != true {
		t.Fatalf("truncation details = %+v", details)
	}
	if _, legacy := details["truncation"]; legacy {
		t.Fatalf("legacy truncation key present: %+v", details)
	}
	// Provider failure -> terminal upstream error.
	up.setMode("provider_error")
	resp = f.h.jsonReq(t, f.client, http.MethodPost, "/guided/actions", body, map[string]string{
		"Accept": "text/event-stream", "Idempotency-Key": "guided-card-upstream",
	})
	resp.expect(t, http.StatusOK)
	frames, err = scanActionSSEFrames(bytes.NewReader(resp.Body), nil)
	if err != nil {
		t.Fatalf("scan upstream frames: %v", err)
	}
	assertErrorFrame(t, frames, "upstream")
}

func TestGuidedCardRetryBeforeDeltaAndCancel(t *testing.T) {
	up := &guidedMockUpstream{mode: "throttle"}
	f := newGuidedProviderFixture(t, up.handler())
	// Zero retry wait so the throttle retry is instant.
	patchGuidedProfile(t, f.sp, map[string]any{
		"generation.adaptive.initial_cooldown_secs": 0,
		"generation.adaptive.max_retry_wait_secs":   0,
	}, nil)
	body := map[string]any{"type": "card", "payload": map[string]any{"kind": "greeting", "brief": "Retry me"}}
	resp := f.h.jsonReq(t, f.client, http.MethodPost, "/guided/actions", body, map[string]string{
		"Accept": "text/event-stream", "Idempotency-Key": "guided-card-retry",
	})
	resp.expect(t, http.StatusOK)
	frames, err := scanActionSSEFrames(bytes.NewReader(resp.Body), nil)
	if err != nil {
		t.Fatalf("scan retry frames: %v", err)
	}
	var sawThrottled, sawArtifact, sawDone bool
	for _, frame := range frames {
		switch frame.Event {
		case "throttled":
			var p struct {
				Attempt    int   `json:"attempt"`
				RetryAfter int64 `json:"retry_after"`
				Network    bool  `json:"network"`
			}
			if err := json.Unmarshal([]byte(frame.Data), &p); err != nil {
				t.Fatalf("decode throttled: %v", err)
			}
			if p.Attempt != 1 || p.Network {
				t.Fatalf("throttled payload = %+v", p)
			}
			sawThrottled = true
		case "artifact":
			sawArtifact = true
		case "job_done":
			sawDone = true
		}
	}
	if !sawThrottled || !sawArtifact || !sawDone {
		t.Fatalf("retry frames missing throttled/artifact/job_done: %+v", frames)
	}
	if up.callCount() != 2 {
		t.Fatalf("provider calls = %d, want 2", up.callCount())
	}

	// Cancel a live guided job: terminal cancelled event, no artifact.
	up2 := &guidedMockUpstream{mode: "cancel", started: make(chan struct{}, 1)}
	f2 := newGuidedProviderFixture(t, up2.handler())
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	reqBody := []byte(`{"type":"card","payload":{"kind":"greeting","brief":"Cancel me"}}`)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, f2.h.ts.URL+"/guided/actions", bytes.NewReader(reqBody))
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	req.Header.Set("Idempotency-Key", "guided-card-cancel")
	resp2, err := f2.client.Do(req)
	if err != nil {
		t.Fatalf("cancel SSE request: %v", err)
	}
	defer resp2.Body.Close()
	if resp2.StatusCode != http.StatusOK {
		data, _ := io.ReadAll(resp2.Body)
		t.Fatalf("cancel stream status = %d body=%s", resp2.StatusCode, string(data))
	}
	<-up2.started
	var cancelOnce sync.Once
	var cancelErr error
	frames, err = scanActionSSEFrames(resp2.Body, func(frame actionSSEFrame) {
		if frame.Event != "start" {
			return
		}
		cancelOnce.Do(func() {
			cancelResp := f2.h.jsonReq(t, f2.client, http.MethodPost, "/guided/actions",
				map[string]any{"type": "cancel", "payload": map[string]any{}},
				map[string]string{"Idempotency-Key": "guided-cancel-1"})
			if cancelResp.Status != http.StatusAccepted {
				cancelErr = fmt.Errorf("cancel status %d body=%s", cancelResp.Status, string(cancelResp.Body))
			}
		})
	})
	if err != nil {
		t.Fatalf("scan cancel frames: %v", err)
	}
	if cancelErr != nil {
		t.Fatal(cancelErr)
	}
	if len(frames) < 2 || frames[len(frames)-1].Event != "cancelled" {
		t.Fatalf("cancel frames = %+v, want terminal cancelled event", frames)
	}
	for _, frame := range frames {
		if frame.Event == "artifact" {
			t.Fatalf("canceled job emitted artifact: %+v", frame)
		}
	}
}
