// HTTP route tests.
package httpapi_test

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"

	"chronicles-decree/server/src/httpapi"
)

func commitAllGroups(t *testing.T, base, chatPath string) {
	t.Helper()
	res := doJSON(t, http.MethodGet, base+chatPath+"/groups", "")
	var body struct {
		Groups []struct {
			GroupID string `json:"group_id"`
		} `json:"groups"`
	}
	if err := json.NewDecoder(res.Body).Decode(&body); err != nil {
		t.Fatalf("decode groups: %v", err)
	}
	res.Body.Close()
	for _, g := range body.Groups {
		r := doJSON(t, http.MethodPost,
			base+chatPath+"/groups/"+url.PathEscape(g.GroupID)+"/commit", `{"final":true}`)
		r.Body.Close()
		if r.StatusCode != http.StatusNoContent {
			t.Fatalf("commit group %s: %d", g.GroupID, r.StatusCode)
		}
	}
}

// TestChatLifecycle walks session creation -> get -> list -> context.
func TestChatLifecycle(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	res := doJSON(t, http.MethodPost, ts.URL+"/chats",
		`{"universe":"CYOA","scenario":"pokemon","greeting_index":0}`)
	defer res.Body.Close()
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("create status = %d, want 201", res.StatusCode)
	}
	body := decodeBody(t, res)
	if body["id"].(float64) != 1 || body["universe"] != "CYOA" || body["scenario"] != "pokemon" {
		t.Fatalf("created session wrong: %v", body)
	}

	res2 := doJSON(t, http.MethodGet, ts.URL+"/chats/1", "")
	defer res2.Body.Close()
	if res2.StatusCode != http.StatusOK {
		t.Fatalf("get status = %d", res2.StatusCode)
	}
	body2 := decodeBody(t, res2)
	if body2["id"].(float64) != 1 || body2["turns"].(float64) != 0 {
		t.Fatalf("get body wrong: %v", body2)
	}

	res3 := doJSON(t, http.MethodGet, ts.URL+"/chats", "")
	defer res3.Body.Close()
	if res3.StatusCode != http.StatusOK {
		t.Fatalf("list status = %d", res3.StatusCode)
	}

	res4 := doJSON(t, http.MethodGet, ts.URL+"/chats/1/context", "")
	defer res4.Body.Close()
	if res4.StatusCode != http.StatusOK {
		t.Fatalf("context status = %d", res4.StatusCode)
	}
	payload := decodeBody(t, res4)
	blocks, ok := payload["blocks"].([]any)
	if !ok || len(blocks) == 0 {
		t.Fatalf("context blocks missing: %v", payload)
	}
	first, _ := blocks[0].(map[string]any)
	if first["section"] != "static" {
		t.Fatalf("first block section = %v", first["section"])
	}

	if res5 := doJSON(t, http.MethodGet, ts.URL+"/chats/999", ""); res5.StatusCode != http.StatusNotFound {
		res5.Body.Close()
		t.Fatalf("unknown chat status = %d, want 404", res5.StatusCode)
	} else {
		res5.Body.Close()
	}
	if res6 := doJSON(t, http.MethodGet, ts.URL+"/chats/notanumber", ""); res6.StatusCode != http.StatusBadRequest {
		res6.Body.Close()
		t.Fatalf("bad id status = %d, want 400", res6.StatusCode)
	} else {
		res6.Body.Close()
	}
	if res7 := doJSON(t, http.MethodPost, ts.URL+"/chats", `{"universe":"NOPE"}`); res7.StatusCode != http.StatusBadRequest {
		res7.Body.Close()
		t.Fatalf("bad universe status = %d, want 400", res7.StatusCode)
	} else {
		res7.Body.Close()
	}
	if res8 := doJSON(t, http.MethodPost, ts.URL+"/chats", `{"universe":"CYOA","bogus":true}`); res8.StatusCode != http.StatusBadRequest {
		res8.Body.Close()
		t.Fatalf("unknown field status = %d, want 400", res8.StatusCode)
	} else {
		res8.Body.Close()
	}
	if res9 := doJSON(t, http.MethodDelete, ts.URL+"/healthz", ""); res9.StatusCode != http.StatusMethodNotAllowed {
		res9.Body.Close()
		t.Fatalf("wrong method status = %d, want 405", res9.StatusCode)
	} else {
		res9.Body.Close()
	}
}

// TestChatTurnRoutes walks append (greeting autofill), list, edit,
// move, delete and validation.
func TestChatTurnRoutes(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	if res := doJSON(t, http.MethodPost, ts.URL+"/chats",
		`{"universe":"CYOA","scenario":"pokemon","greeting_index":0}`); res.StatusCode != http.StatusCreated {
		t.Fatalf("create session: %d", res.StatusCode)
	} else {
		res.Body.Close()
	}

	// Append user turn: greeting materializes first.
	res := doJSON(t, http.MethodPost, ts.URL+"/chats/1/turns",
		`{"role":"user","member":0,"text":"I choose Squirtle."}`)
	defer res.Body.Close()
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("append status = %d, want 201", res.StatusCode)
	}
	body := decodeBody(t, res)
	turns, _ := body["turns"].([]any)
	if len(turns) != 2 {
		t.Fatalf("turns = %d, want 2 (greeting + prompt)", len(turns))
	}
	first := turns[0].(map[string]any)
	if first["role"] != "assistant" || first["text"] != "greet one" || first["member"] != nil {
		t.Fatalf("greeting wrong: %v", first)
	}

	// Bad role -> 400; malformed JSON -> 400.
	if r := doJSON(t, http.MethodPost, ts.URL+"/chats/1/turns", `{"role":"narrator","text":"x"}`); r.StatusCode != http.StatusBadRequest {
		r.Body.Close()
		t.Fatalf("bad role status = %d, want 400", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodPost, ts.URL+"/chats/1/turns", `{not json`); r.StatusCode != http.StatusBadRequest {
		r.Body.Close()
		t.Fatalf("bad json status = %d, want 400", r.StatusCode)
	} else {
		r.Body.Close()
	}

	// GET turns.
	res2 := doJSON(t, http.MethodGet, ts.URL+"/chats/1/turns", "")
	defer res2.Body.Close()
	if res2.StatusCode != http.StatusOK {
		t.Fatalf("list turns status = %d", res2.StatusCode)
	}
	body2 := decodeBody(t, res2)
	list, _ := body2["turns"].([]any)
	if len(list) != 2 {
		t.Fatalf("listed turns = %d, want 2", len(list))
	}
	firstID := int64(list[0].(map[string]any)["id"].(float64))

	// Edit the greeting.
	res3 := doJSON(t, http.MethodPatch, ts.URL+"/chats/1/turns/1",
		`{"text":"greet one (edited)"}`)
	res3.Body.Close()
	if res3.StatusCode != http.StatusNoContent {
		t.Fatalf("edit status = %d, want 204", res3.StatusCode)
	}

	// Move the user turn before the greeting.
	res4 := doJSON(t, http.MethodPost, ts.URL+"/chats/1/turns/2/move", `{"before":1}`)
	res4.Body.Close()
	if res4.StatusCode != http.StatusNoContent {
		t.Fatalf("move status = %d, want 204", res4.StatusCode)
	}
	res5 := doJSON(t, http.MethodGet, ts.URL+"/chats/1/turns", "")
	defer res5.Body.Close()
	body5 := decodeBody(t, res5)
	moved := body5["turns"].([]any)
	if int64(moved[0].(map[string]any)["id"].(float64)) != 2 {
		t.Fatalf("move did not reorder: %v", moved)
	}

	// Delete the greeting (id captured earlier).
	if firstID != 0 {
		res6 := doJSON(t, http.MethodDelete, ts.URL+"/chats/1/turns/1", "")
		res6.Body.Close()
		if res6.StatusCode != http.StatusNoContent {
			t.Fatalf("delete status = %d, want 204", res6.StatusCode)
		}
	}
	if r := doJSON(t, http.MethodDelete, ts.URL+"/chats/1/turns/999", ""); r.StatusCode != http.StatusNotFound {
		r.Body.Close()
		t.Fatalf("delete missing status = %d, want 404", r.StatusCode)
	} else {
		r.Body.Close()
	}
}

// TestDeleteChatRoute pins DELETE /chats/{id}.
func TestDeleteChatRoute(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	if r := doJSON(t, http.MethodPost, ts.URL+"/chats", `{"universe":"CYOA"}`); r.StatusCode != http.StatusCreated {
		r.Body.Close()
		t.Fatalf("create = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodDelete, ts.URL+"/chats/1", ""); r.StatusCode != http.StatusNoContent {
		r.Body.Close()
		t.Fatalf("delete = %d, want 204", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodGet, ts.URL+"/chats/1", ""); r.StatusCode != http.StatusNotFound {
		r.Body.Close()
		t.Fatalf("get after delete = %d, want 404", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodDelete, ts.URL+"/chats/1", ""); r.StatusCode != http.StatusNotFound {
		r.Body.Close()
		t.Fatalf("second delete = %d, want 404", r.StatusCode)
	} else {
		r.Body.Close()
	}
}

// TestChatPayloadPreviewAndKeepAlive pins the dry-run payload route and
// the keepalive activity bump (no turn persisted).
func TestChatPayloadPreviewAndKeepAlive(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	if r := doJSON(t, http.MethodPost, ts.URL+"/apis",
		`{"connection":"https://provider.test/v1","protocol":"openai","config":{"auth_scheme":"none"}}`); r.StatusCode != http.StatusCreated {
		r.Body.Close()
		t.Fatalf("create api = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodPost, ts.URL+"/connections",
		`{"name":"preview-conn","api_id":1,"config":{"model":"mock-model","params":{"chat":{"temperature":0.4}}}}`); r.StatusCode != http.StatusCreated {
		r.Body.Close()
		t.Fatalf("create connection = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}
	res := doJSON(t, http.MethodPost, ts.URL+"/chats",
		`{"universe":"CYOA","connection_id":1}`)
	if res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create chat = %d", res.StatusCode)
	}
	res.Body.Close()

	res2 := doJSON(t, http.MethodPost, ts.URL+"/chats/1/payload", `{"text":"preview me"}`)
	if res2.StatusCode != http.StatusOK {
		res2.Body.Close()
		t.Fatalf("payload status = %d", res2.StatusCode)
	}
	preview := decodeBody(t, res2)
	res2.Body.Close()
	messages, _ := preview["messages"].([]any)
	foundDraft := false
	for _, raw := range messages {
		msg, _ := raw.(map[string]any)
		if msg["role"] == "user" && strings.Contains(msg["content"].(string), "preview me") {
			foundDraft = true
		}
	}
	if !foundDraft {
		t.Fatalf("draft not in preview messages: %v", preview["messages"])
	}
	body, _ := preview["body"].(map[string]any)
	if body["model"] != "mock-model" {
		t.Fatalf("preview body model = %v", body["model"])
	}

	turns := doJSON(t, http.MethodGet, ts.URL+"/chats/1/turns", "")
	var turnsBody struct {
		Turns []any `json:"turns"`
	}
	_ = json.NewDecoder(turns.Body).Decode(&turnsBody)
	turns.Body.Close()
	if len(turnsBody.Turns) != 0 {
		t.Fatalf("preview persisted %d turns", len(turnsBody.Turns))
	}

	keep := doJSON(t, http.MethodPost, ts.URL+"/chats/1/keepalive", "")
	if keep.StatusCode != http.StatusOK {
		keep.Body.Close()
		t.Fatalf("keepalive status = %d", keep.StatusCode)
	}
	keepBody := decodeBody(t, keep)
	keep.Body.Close()
	if ts2, _ := keepBody["last_activity"].(float64); ts2 <= 0 {
		t.Fatalf("keepalive = %v", keepBody)
	}
}

// TestCreateChatPromptbookRefs pins chat-scoped promptbook refs.
func TestCreateChatPromptbookRefs(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	res := doJSON(t, http.MethodPost, ts.URL+"/chats",
		`{"universe":"CYOA","promptbook":["style","style","  "]} `)
	if res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create status = %d", res.StatusCode)
	}
	body := decodeBody(t, res)
	res.Body.Close()
	refs, _ := body["promptbook_refs"].([]any)
	if len(refs) != 1 || refs[0] != "style" {
		t.Fatalf("promptbook_refs = %v, want [style]", body["promptbook_refs"])
	}

	// The setting round-trips through SessionInfo on read.
	res2 := doJSON(t, http.MethodGet, ts.URL+"/chats/1", "")
	if res2.StatusCode != http.StatusOK {
		res2.Body.Close()
		t.Fatalf("get chat status = %d", res2.StatusCode)
	}
	got := decodeBody(t, res2)
	res2.Body.Close()
	readRefs, _ := got["promptbook_refs"].([]any)
	if len(readRefs) != 1 || readRefs[0] != "style" {
		t.Fatalf("read promptbook_refs = %v", got["promptbook_refs"])
	}
}

// TestReplyRoute streams a fake provider reply as SSE and persists the
// stripped turn + summary; the replay endpoint serves the same events.
func TestReplyRoute(t *testing.T) {
	t.Parallel()

	providerSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Hel\"}}]}\n\n")
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"lo <preplan>LOC: lab</preplan> world\"}}]}\n\n")
		io.WriteString(w, "data: [DONE]\n\n")
	}))
	defer providerSrv.Close()

	deps := newTestDeps(t, writeFixtureTree(t))
	mux := http.NewServeMux()
	httpapi.Mount(mux, deps)
	ts := httptest.NewServer(mux)
	t.Cleanup(ts.Close)

	// Provider api + connection (auth none).
	if res := doJSON(t, http.MethodPost, ts.URL+"/apis",
		`{"connection":"`+providerSrv.URL+`","protocol":"openai","config":{"auth_scheme":"none"}}`); res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create api: %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
	if res := doJSON(t, http.MethodPost, ts.URL+"/connections",
		`{"name":"test","api_id":1,"config":{"model":"test-model","params":{"chat":{"stream":true}}}}`); res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create connection: %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
	if res := doJSON(t, http.MethodPost, ts.URL+"/chats",
		`{"universe":"CYOA","connection_id":1}`); res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create chat: %d", res.StatusCode)
	} else {
		res.Body.Close()
	}

	// Stream the reply.
	res := doJSON(t, http.MethodPost, ts.URL+"/chats/1/reply?stream=1", `{"text":"hi"}`)
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("reply status = %d", res.StatusCode)
	}
	body, _ := io.ReadAll(res.Body)
	text := string(body)
	for _, want := range []string{"event: start", "event: delta", "event: done"} {
		if !strings.Contains(text, want) {
			t.Fatalf("stream missing %q:\n%s", want, text)
		}
	}

	// Persisted assistant turn is stripped + summarized.
	commitAllGroups(t, ts.URL, "/chats/1")
	res2 := doJSON(t, http.MethodGet, ts.URL+"/chats/1/turns", "")
	defer res2.Body.Close()
	var listed struct {
		Turns []map[string]any `json:"turns"`
	}
	if err := json.NewDecoder(res2.Body).Decode(&listed); err != nil {
		t.Fatalf("decode turns: %v", err)
	}
	if len(listed.Turns) != 2 {
		t.Fatalf("turns = %d, want user+assistant", len(listed.Turns))
	}
	asst := listed.Turns[1]
	if strings.Contains(asst["text"].(string), "preplan") {
		t.Fatalf("preplan not stripped: %v", asst["text"])
	}
	if asst["summary"] != "LOC: lab" {
		t.Fatalf("summary = %v", asst["summary"])
	}

	// Job replay: buffered events are replayed per job and the stream
	// closes. The legacy chat-wide replay route is retired.
	res3 := doJSON(t, http.MethodGet, ts.URL+"/chats/1/jobs", "")
	var jobList struct {
		Jobs []struct {
			ID string `json:"id"`
		} `json:"jobs"`
	}
	if err := json.NewDecoder(res3.Body).Decode(&jobList); err != nil {
		t.Fatalf("decode jobs: %v", err)
	}
	res3.Body.Close()
	if len(jobList.Jobs) == 0 {
		t.Fatal("no jobs listed for replay")
	}
	res4 := doJSON(t, http.MethodGet, ts.URL+"/chats/1/jobs/"+jobList.Jobs[0].ID+"/events?after=0", "")
	defer res4.Body.Close()
	replay, _ := io.ReadAll(res4.Body)
	if !strings.Contains(string(replay), "event: delta") {
		t.Fatalf("replay missing events:\n%s", string(replay))
	}
	if !strings.Contains(string(replay), "id: 1") {
		t.Fatalf("replay has no event ids:\n%s", string(replay))
	}
}

// TestCompressedRoute pins the per-turn compressor write endpoint.
func TestCompressedRoute(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	if res := doJSON(t, http.MethodPost, ts.URL+"/chats", `{"universe":"CYOA"}`); res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create chat: %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
	if res := doJSON(t, http.MethodPost, ts.URL+"/chats/1/turns",
		`{"role":"user","member":0,"text":"a long original message"}`); res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("append turn: %d", res.StatusCode)
	} else {
		res.Body.Close()
	}

	// A stale source (the turn changed while the worker ran) is a no-op.
	res := doJSON(t, http.MethodPut, ts.URL+"/chats/1/turns/1/compressed",
		`{"source":"edited text","text":"stale compressed"}`)
	res.Body.Close()
	if res.StatusCode != http.StatusNoContent {
		t.Fatalf("stale compressed status = %d, want 204", res.StatusCode)
	}
	res2 := doJSON(t, http.MethodGet, ts.URL+"/chats/1/turns", "")
	var listed struct {
		Turns []map[string]any `json:"turns"`
	}
	if err := json.NewDecoder(res2.Body).Decode(&listed); err != nil {
		t.Fatalf("decode turns: %v", err)
	}
	res2.Body.Close()
	if len(listed.Turns) != 1 || listed.Turns[0]["compressed"] == true {
		t.Fatalf("stale compression was written: %v", listed.Turns)
	}

	res = doJSON(t, http.MethodPut, ts.URL+"/chats/1/turns/1/compressed",
		`{"source":"a long original message","text":"short compressed"}`)
	res.Body.Close()
	if res.StatusCode != http.StatusNoContent {
		t.Fatalf("put compressed status = %d, want 204", res.StatusCode)
	}

	// The turn now reports compressed state and text.
	res2 = doJSON(t, http.MethodGet, ts.URL+"/chats/1/turns", "")
	if err := json.NewDecoder(res2.Body).Decode(&listed); err != nil {
		t.Fatalf("decode turns: %v", err)
	}
	res2.Body.Close()
	if len(listed.Turns) != 1 || listed.Turns[0]["compressed"] != true {
		t.Fatalf("compressed flag missing: %v", listed.Turns)
	}
	if listed.Turns[0]["compressed_text"] != "short compressed" {
		t.Fatalf("compressed text missing: %v", listed.Turns[0]["compressed_text"])
	}

	// Empty text/source -> 400; unknown turn -> 404.
	if r := doJSON(t, http.MethodPut, ts.URL+"/chats/1/turns/1/compressed", `{"source":"a long original message","text":"  "}`); r.StatusCode != http.StatusBadRequest {
		r.Body.Close()
		t.Fatalf("empty text status = %d, want 400", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodPut, ts.URL+"/chats/1/turns/1/compressed", `{"text":"x"}`); r.StatusCode != http.StatusBadRequest {
		r.Body.Close()
		t.Fatalf("missing source status = %d, want 400", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodPut, ts.URL+"/chats/1/turns/999/compressed", `{"source":"x","text":"x"}`); r.StatusCode != http.StatusNotFound {
		r.Body.Close()
		t.Fatalf("unknown turn status = %d, want 404", r.StatusCode)
	} else {
		r.Body.Close()
	}
}

// TestPatchChatSettings pins PATCH /chats/{id}: scenario, toggles, and
// validation.
func TestPatchChatSettings(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	if res := doJSON(t, http.MethodPost, ts.URL+"/chats", `{"universe":"CYOA"}`); res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create chat: %d", res.StatusCode)
	} else {
		res.Body.Close()
	}

	res := doJSON(t, http.MethodPatch, ts.URL+"/chats/1",
		`{"scenario":"pokemon","instructions":{"core_rules":false},"post_instructions":{"format_reminder":false},"promptbook":{"style_guide":false}}`)
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("patch status = %d", res.StatusCode)
	}
	body := decodeBody(t, res)
	if body["scenario"] != "pokemon" {
		t.Fatalf("scenario = %v", body["scenario"])
	}
	instr, _ := body["instructions"].(map[string]any)
	if instr["core_rules"] != false {
		t.Fatalf("instructions = %v", body["instructions"])
	}
	promptbook, _ := body["promptbook"].(map[string]any)
	if promptbook["style_guide"] != false {
		t.Fatalf("promptbook = %v", body["promptbook"])
	}

	// Unknown scenario -> 400.
	if r := doJSON(t, http.MethodPatch, ts.URL+"/chats/1", `{"scenario":"nope"}`); r.StatusCode != http.StatusBadRequest {
		r.Body.Close()
		t.Fatalf("bad scenario status = %d, want 400", r.StatusCode)
	} else {
		r.Body.Close()
	}
	// Unknown field -> 400 (strict decode).
	if r := doJSON(t, http.MethodPatch, ts.URL+"/chats/1", `{"bogus":true}`); r.StatusCode != http.StatusBadRequest {
		r.Body.Close()
		t.Fatalf("unknown field status = %d, want 400", r.StatusCode)
	} else {
		r.Body.Close()
	}
}

// TestSwipeRoutes pins regenerate -> swipe view -> select -> commit.
func TestSwipeRoutes(t *testing.T) {
	t.Parallel()

	var calls int
	var mu sync.Mutex
	providerSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		calls++
		n := calls
		mu.Unlock()
		text := "reply one"
		if n > 1 {
			text = "reply two"
		}
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, `data: {"choices":[{"delta":{"content":"`+text+`"}}]}`+"\n\n")
		io.WriteString(w, "data: [DONE]\n\n")
	}))
	defer providerSrv.Close()

	deps := newTestDeps(t, writeFixtureTree(t))
	mux := http.NewServeMux()
	httpapi.Mount(mux, deps)
	ts := httptest.NewServer(mux)
	t.Cleanup(ts.Close)

	if res := doJSON(t, http.MethodPost, ts.URL+"/apis",
		`{"connection":"`+providerSrv.URL+`","protocol":"openai","config":{"auth_scheme":"none"}}`); res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create api: %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
	if res := doJSON(t, http.MethodPost, ts.URL+"/connections",
		`{"name":"test","api_id":1,"config":{"model":"m","params":{"chat":{"stream":true}}}}`); res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create connection: %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
	if res := doJSON(t, http.MethodPost, ts.URL+"/chats",
		`{"universe":"CYOA","connection_id":1}`); res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create chat: %d", res.StatusCode)
	} else {
		res.Body.Close()
	}

	// First reply creates a transient group; finalize it.
	res := doJSON(t, http.MethodPost, ts.URL+"/chats/1/reply?stream=1", `{"text":"hi"}`)
	body, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != http.StatusOK || !strings.Contains(string(body), "event: done") {
		t.Fatalf("reply failed: %d\n%s", res.StatusCode, string(body))
	}
	commitAllGroups(t, ts.URL, "/chats/1")
	turnRes := doJSON(t, http.MethodGet, ts.URL+"/chats/1/turns", "")
	var initial struct {
		Turns []map[string]any `json:"turns"`
	}
	if err := json.NewDecoder(turnRes.Body).Decode(&initial); err != nil {
		t.Fatalf("decode turns: %v", err)
	}
	turnRes.Body.Close()
	turnID := int64(initial.Turns[1]["id"].(float64))

	// Regenerate streams a variant into the reopened group.
	res2 := doJSON(t, http.MethodPost, ts.URL+"/chats/1/regenerate?stream=1",
		`{"turn_id":`+fmt.Sprint(turnID)+`}`)
	body2, _ := io.ReadAll(res2.Body)
	res2.Body.Close()
	if res2.StatusCode != http.StatusOK || !strings.Contains(string(body2), `"swipe"`) {
		t.Fatalf("regenerate failed: %d\n%s", res2.StatusCode, string(body2))
	}

	// Draft view: two variants, second selected.
	res3 := doJSON(t, http.MethodGet, ts.URL+"/chats/1/drafts", "")
	var draftBody struct {
		Drafts []struct {
			DraftKey string   `json:"draft_key"`
			GroupID  string   `json:"group_id"`
			Slot     string   `json:"slot"`
			Variants []string `json:"variants"`
			Index    int      `json:"index"`
		} `json:"drafts"`
	}
	if err := json.NewDecoder(res3.Body).Decode(&draftBody); err != nil {
		t.Fatalf("decode drafts: %v", err)
	}
	res3.Body.Close()
	var mainDraft struct {
		DraftKey string
		GroupID  string
		Index    int
		Variants []string
	}
	for _, d := range draftBody.Drafts {
		if d.Slot == "main" {
			mainDraft.DraftKey, mainDraft.GroupID, mainDraft.Index, mainDraft.Variants =
				d.DraftKey, d.GroupID, d.Index, d.Variants
		}
	}
	if mainDraft.DraftKey == "" || len(mainDraft.Variants) != 2 || mainDraft.Index != 1 {
		t.Fatalf("main draft = %+v (all=%+v)", mainDraft, draftBody.Drafts)
	}

	// Edit the selected variant through PATCH, then select it.
	resEdit := doJSON(t, http.MethodPatch,
		ts.URL+"/chats/1/drafts/"+url.PathEscape(mainDraft.DraftKey),
		`{"index":1,"text":"edited two"}`)
	resEdit.Body.Close()
	if resEdit.StatusCode != http.StatusOK {
		t.Fatalf("edit draft variant: %d", resEdit.StatusCode)
	}
	res4 := doJSON(t, http.MethodPost,
		ts.URL+"/chats/1/drafts/"+url.PathEscape(mainDraft.DraftKey)+"/select", `{"index":1}`)
	res4.Body.Close()
	if res4.StatusCode != http.StatusOK {
		t.Fatalf("select draft: %d", res4.StatusCode)
	}

	// Commit, then drafts are cleared and the turn is persisted.
	if res := doJSON(t, http.MethodPost,
		ts.URL+"/chats/1/groups/"+url.PathEscape(mainDraft.GroupID)+"/commit",
		`{"final":true}`); res.StatusCode != http.StatusNoContent {
		res.Body.Close()
		t.Fatalf("commit group: %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
	res5 := doJSON(t, http.MethodGet, ts.URL+"/chats/1/drafts", "")
	var emptyDrafts struct {
		Drafts []any `json:"drafts"`
	}
	if err := json.NewDecoder(res5.Body).Decode(&emptyDrafts); err != nil {
		t.Fatalf("decode empty drafts: %v", err)
	}
	res5.Body.Close()
	if len(emptyDrafts.Drafts) != 0 {
		t.Fatalf("drafts not cleared: %+v", emptyDrafts.Drafts)
	}
	res6 := doJSON(t, http.MethodGet, ts.URL+"/chats/1/turns", "")
	var turns struct {
		Turns []map[string]any `json:"turns"`
	}
	if err := json.NewDecoder(res6.Body).Decode(&turns); err != nil {
		t.Fatalf("decode turns: %v", err)
	}
	res6.Body.Close()
	if len(turns.Turns) != 2 || turns.Turns[1]["text"] != "edited two" {
		t.Fatalf("committed turns wrong: %v", turns.Turns)
	}
	meta, _ := turns.Turns[1]["meta"].(map[string]any)
	if meta["owner_kind"] != "universe" || meta["target_kind"] != "user" {
		t.Fatalf("turn meta = %v", meta)
	}
}
