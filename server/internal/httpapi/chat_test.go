package httpapi_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"reflect"
	"strings"
	"testing"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/space"
)

func TestChatRouteRegistrationMetadata(t *testing.T) {
	noReq := reflect.TypeOf(httpapi.NoRequest{})
	empty := reflect.TypeOf(httpapi.Empty{})
	type want struct {
		method, path string
		req, res     reflect.Type
	}
	wants := []want{
		{http.MethodGet, "/chats", noReq, reflect.TypeOf(httpapi.ChatListResponse{})},
		{http.MethodPost, "/chats", reflect.TypeOf(httpapi.ChatCreateRequest{}), reflect.TypeOf(httpapi.ChatResponse{})},
		{http.MethodGet, "/chats/{id}", noReq, reflect.TypeOf(httpapi.ChatResponse{})},
		{http.MethodPut, "/chats/{id}", reflect.TypeOf(httpapi.ChatUpdateRequest{}), reflect.TypeOf(httpapi.ChatResponse{})},
		{http.MethodDelete, "/chats/{id}", reflect.TypeOf(httpapi.ChatDeleteRequest{}), empty},
		{http.MethodGet, "/chats/{id}/state", noReq, reflect.TypeOf(httpapi.ChatStateResponse{})},
		{http.MethodGet, "/chats/{id}/rows", noReq, reflect.TypeOf(httpapi.ChatRowsResponse{})},
		{http.MethodPut, "/chats/{id}/rows/{rowID}", reflect.TypeOf(httpapi.ChatRowEditRequest{}), reflect.TypeOf(httpapi.ChatRowResponse{})},
		{http.MethodPut, "/chats/{id}/rows/{rowID}/hidden", reflect.TypeOf(httpapi.ChatRowHiddenRequest{}), reflect.TypeOf(httpapi.ChatRowResponse{})},
		{http.MethodDelete, "/chats/{id}/rows/{rowID}", reflect.TypeOf(httpapi.ChatRowDeleteRequest{}), empty},
		{http.MethodPost, "/chats/{id}/rows/delete-range", reflect.TypeOf(httpapi.ChatRowDeleteRangeRequest{}), empty},
		{http.MethodPost, "/chats/{id}/rows/{rowID}/move", reflect.TypeOf(httpapi.ChatRowMoveRequest{}), reflect.TypeOf(httpapi.ChatRowResponse{})},
		{http.MethodPost, "/chats/{id}/branch", reflect.TypeOf(httpapi.ChatBranchRequest{}), reflect.TypeOf(httpapi.ChatResponse{})},
		{http.MethodGet, "/chats/{id}/rows/{rowID}/compressed", noReq, reflect.TypeOf(httpapi.ChatRowCompressedResponse{})},
		{http.MethodPut, "/chats/{id}/rows/{rowID}/compressed", reflect.TypeOf(httpapi.ChatRowCompressedRequest{}), reflect.TypeOf(httpapi.ChatRowCompressedResponse{})},
		{http.MethodPost, "/chats/{id}/rows/{rowID}/variants/select", reflect.TypeOf(httpapi.ChatRowVariantRequest{}), reflect.TypeOf(httpapi.ChatRowResponse{})},
		{http.MethodPost, "/chats/{id}/rows/{rowID}/variants/remove", reflect.TypeOf(httpapi.ChatRowVariantRequest{}), reflect.TypeOf(httpapi.ChatRowResponse{})},
		{http.MethodGet, "/chats/{id}/search", noReq, reflect.TypeOf(httpapi.ChatSearchResponse{})},
		{http.MethodGet, "/search", noReq, reflect.TypeOf(httpapi.ChatSearchResponse{})},
		{http.MethodGet, "/chats/{id}/settings", noReq, reflect.TypeOf(httpapi.ChatSettingsResponse{})},
		{http.MethodPatch, "/chats/{id}/settings", reflect.TypeOf(httpapi.ChatSettingsPatchRequest{}), reflect.TypeOf(httpapi.ChatSettingsResponse{})},
		{http.MethodGet, "/chats/{id}/lorebooks", noReq, reflect.TypeOf(httpapi.ChatLorebooksResponse{})},
		{http.MethodPost, "/chats/{id}/lorebooks", reflect.TypeOf(httpapi.ChatLorebookCreateRequest{}), reflect.TypeOf(httpapi.ChatLorebookResponse{})},
		{http.MethodGet, "/chats/{id}/lorebooks/{bookID}", noReq, reflect.TypeOf(httpapi.ChatLorebookResponse{})},
		{http.MethodPut, "/chats/{id}/lorebooks/{bookID}", reflect.TypeOf(httpapi.ChatLorebookUpdateRequest{}), reflect.TypeOf(httpapi.ChatLorebookResponse{})},
		{http.MethodDelete, "/chats/{id}/lorebooks/{bookID}", reflect.TypeOf(httpapi.ChatLorebookDeleteRequest{}), empty},
		{http.MethodPost, "/chats/{id}/lorebooks/{bookID}/entries", reflect.TypeOf(httpapi.ChatLorebookEntryCreateRequest{}), reflect.TypeOf(httpapi.ChatLorebookEntryResponse{})},
		{http.MethodPut, "/chats/{id}/lorebooks/{bookID}/entries/{entryID}", reflect.TypeOf(httpapi.ChatLorebookEntryUpdateRequest{}), reflect.TypeOf(httpapi.ChatLorebookEntryResponse{})},
		{http.MethodDelete, "/chats/{id}/lorebooks/{bookID}/entries/{entryID}", reflect.TypeOf(httpapi.ChatLorebookEntryDeleteRequest{}), reflect.TypeOf(httpapi.LorebookEntryDeleteResponse{})},
		{http.MethodGet, "/chats/{id}/starred", noReq, reflect.TypeOf(httpapi.StarredListResponse{})},
		{http.MethodPost, "/chats/{id}/starred", reflect.TypeOf(httpapi.StarredCreateRequest{}), reflect.TypeOf(httpapi.StarredResponse{})},
		{http.MethodPatch, "/chats/{id}/starred/{noteID}", reflect.TypeOf(httpapi.StarredPatchRequest{}), reflect.TypeOf(httpapi.StarredResponse{})},
		{http.MethodDelete, "/chats/{id}/starred/{noteID}", reflect.TypeOf(httpapi.StarredDeleteRequest{}), empty},
		{http.MethodPost, "/chats/{id}/starred/reorder", reflect.TypeOf(httpapi.StarredReorderRequest{}), reflect.TypeOf(httpapi.StarredListResponse{})},
	}

	baseReg := httpapi.NewRegistry()
	httpapi.RegisterRoutes(baseReg, httpapi.Deps{Modules: []httpapi.RouteModule{}})
	baseCount := len(baseReg.Routes())
	httpapi.RegisterChatRoutes(baseReg, httpapi.Deps{})
	if got := len(baseReg.Routes()) - baseCount; got != len(wants) {
		t.Fatalf("chat routes = %d, want %d", got, len(wants))
	}
	standalone := map[string]httpapi.Route{}
	for _, rt := range baseReg.Routes()[baseCount:] {
		standalone[rt.Method+" "+rt.Path] = rt
	}
	for _, w := range wants {
		key := w.method + " " + w.path
		rt, ok := standalone[key]
		if !ok {
			t.Fatalf("standalone missing chat route %s", key)
		}
		if rt.Access != httpapi.AccessSession {
			t.Fatalf("%s access = %q, want session", key, rt.Access)
		}
		if rt.Summary == "" {
			t.Fatalf("%s summary is empty", key)
		}
		if rt.Request != w.req || rt.Response != w.res {
			t.Fatalf("%s types = %v -> %v, want %v -> %v", key, rt.Request, rt.Response, w.req, w.res)
		}
		if w.method == http.MethodGet && !httpapi.IsNoRequest(rt.Request) {
			t.Fatalf("%s GET must use NoRequest", key)
		}
	}

	// Default module registration includes chat routes exactly once alongside
	// prompt routes and the other domain modules.
	full := httpapi.NewRegistry()
	httpapi.RegisterRoutes(full, httpapi.Deps{})
	seen := map[string]httpapi.Route{}
	for _, rt := range full.Routes() {
		key := rt.Method + " " + rt.Path
		if _, dup := seen[key]; dup {
			t.Fatalf("duplicate route %s", key)
		}
		seen[key] = rt
	}
	for _, w := range wants {
		key := w.method + " " + w.path
		rt, ok := seen[key]
		if !ok {
			t.Fatalf("default route set missing chat route %s", key)
		}
		if rt.Access != httpapi.AccessSession || rt.Summary == "" || rt.Request != w.req || rt.Response != w.res {
			t.Fatalf("default route %s metadata = %+v, want types %v -> %v", key, rt, w.req, w.res)
		}
	}
	if _, ok := seen["GET /chats/{id}/context"]; !ok {
		t.Fatal("prompt route GET /chats/{id}/context missing from default routes")
	}
	if _, ok := seen["POST /chats/{id}/commands"]; !ok {
		t.Fatal("prompt route POST /chats/{id}/commands missing from default routes")
	}
}

func TestChatStrictDecodeAndErrorEnvelopes(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)

	// Strict decode rejects unknown fields before any chat is created.
	resp := h.jsonReq(t, client, http.MethodPost, "/chats", map[string]any{
		"name": "Bad", "unknown_field": true,
	})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" || !strings.Contains(e.Detail, "unknown field") {
		t.Fatalf("unknown field error = %+v body=%s", e, string(resp.Body))
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/chats", nil)
	resp.expect(t, http.StatusOK)
	if !strings.Contains(string(resp.Body), `"chats":[]`) {
		t.Fatalf("chats after rejected decode = %s", string(resp.Body))
	}

	// Wrong content type and non-object JSON are rejected by the shared decoder.
	resp = h.request(t, client, http.MethodPost, "/chats", []byte(`{"name":"Bad"}`), "text/plain", nil)
	resp.expect(t, http.StatusUnsupportedMediaType)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("wrong content type code = %q", e.Code)
	}
	resp = h.request(t, client, http.MethodPost, "/chats", []byte(`[]`), "application/json", nil)
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("non-object body code = %q", e.Code)
	}
	resp = h.jsonReq(t, client, http.MethodDelete, "/chats/any", map[string]any{
		"expected_revision": 1, "bogus": true,
	})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("delete unknown field code = %q", e.Code)
	}

	// Validation envelopes.
	for _, body := range []map[string]any{
		{"name": "   "},
		{"name": "Bad Ref", "universe_id": "missing"},
	} {
		resp = h.jsonReq(t, client, http.MethodPost, "/chats", body)
		resp.expect(t, http.StatusBadRequest)
		if e := resp.errorBody(t); e.Code != "validation" {
			t.Fatalf("create validation %v code = %q", body, e.Code)
		}
	}

	// Not-found and blank-path validation envelopes.
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/missing", nil)
	resp.expect(t, http.StatusNotFound)
	if e := resp.errorBody(t); e.Code != "not_found" {
		t.Fatalf("missing chat code = %q", e.Code)
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/%20", nil)
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("blank chat id code = %q", e.Code)
	}
	for _, path := range []string{
		"/chats/missing/state", "/chats/missing/rows", "/chats/missing/settings",
		"/chats/missing/lorebooks", "/chats/missing/starred", "/chats/missing/search?q=hello",
	} {
		resp = h.jsonReq(t, client, http.MethodGet, path, nil)
		resp.expect(t, http.StatusNotFound)
		if e := resp.errorBody(t); e.Code != "not_found" {
			t.Fatalf("%s code = %q, want not_found", path, e.Code)
		}
	}
	for _, path := range []string{"/search?cursor=bogus", "/search?q=x&cursor=bogus"} {
		resp = h.jsonReq(t, client, http.MethodGet, path, nil)
		resp.expect(t, http.StatusBadRequest)
		if e := resp.errorBody(t); e.Code != "validation" {
			t.Fatalf("%s code = %q, want validation", path, e.Code)
		}
	}

	// Create a chat for CAS conflict and query-validation checks.
	resp = h.jsonReq(t, client, http.MethodPost, "/chats", map[string]any{"name": "Conflict Chat"})
	resp.expect(t, http.StatusOK)
	var created httpapi.ChatResponse
	resp.decode(t, &created)
	chatID := created.Chat.ID
	if chatID == "" || created.Chat.Revision != 1 {
		t.Fatalf("created chat = %+v", created.Chat)
	}

	// Stale chat revision conflict carries current chat.
	resp = h.jsonReq(t, client, http.MethodPut, "/chats/"+chatID, map[string]any{
		"expected_revision": 0, "name": "Renamed",
	})
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); e.Code != "conflict" {
		t.Fatalf("chat conflict code = %q", e.Code)
	}
	assertCurrentKeys(t, resp, "id", "name", "created_at", "updated_at", "revision")

	// Stale settings revision conflict carries current settings.
	resp = h.jsonReq(t, client, http.MethodPatch, "/chats/"+chatID+"/settings", map[string]any{
		"expected_revision": 0,
		"patch":             map[string]any{"actions.toggles.db": true},
	})
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); e.Code != "conflict" {
		t.Fatalf("settings conflict code = %q", e.Code)
	}
	assertCurrentKeys(t, resp, "values", "revision", "updated_at")

	// Settings validation envelopes.
	for _, body := range []map[string]any{
		{"expected_revision": 1, "patch": map[string]any{"bogus.key": 1}},
		{"expected_revision": 1, "clear": []string{"bogus.key"}},
		{"expected_revision": 1, "patch": map[string]any{"context.settings.max_tokens": 0}},
		{"expected_revision": 1, "patch": map[string]any{"actions.toggles.db": "yes"}},
		{"expected_revision": 1, "patch": map[string]any{"context.settings.rebuild_turns": nil}},
	} {
		resp = h.jsonReq(t, client, http.MethodPatch, "/chats/"+chatID+"/settings", body)
		resp.expect(t, http.StatusBadRequest)
		if e := resp.errorBody(t); e.Code != "validation" {
			t.Fatalf("settings validation %v code = %q", body, e.Code)
		}
	}

	// Stale chat delete conflict carries current chat.
	resp = h.jsonReq(t, client, http.MethodDelete, "/chats/"+chatID, map[string]any{"expected_revision": 0})
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); e.Code != "conflict" {
		t.Fatalf("delete conflict code = %q", e.Code)
	}
	assertCurrentKeys(t, resp, "id", "name", "revision")

	// Query parameter validation.
	for _, path := range []string{
		"/chats/" + chatID + "/state?limit=nope",
		"/chats/" + chatID + "/state?limit=-1",
		"/chats/" + chatID + "/rows?before_position=nope",
		"/chats/" + chatID + "/rows?before_position=-2",
		"/chats/" + chatID + "/rows?limit=-1",
		"/chats/" + chatID + "/search?q=x&limit=abc",
		"/chats/" + chatID + "/search?q=x&limit=-1",
		"/search?q=x&limit=abc",
		"/search?q=x&limit=-3",
	} {
		resp = h.jsonReq(t, client, http.MethodGet, path, nil)
		resp.expect(t, http.StatusBadRequest)
		if e := resp.errorBody(t); e.Code != "validation" {
			t.Fatalf("%s code = %q, want validation", path, e.Code)
		}
	}
}

func createChatForTest(t *testing.T, h *testHarness, client *http.Client, name string) httpapi.Chat {
	t.Helper()
	resp := h.jsonReq(t, client, http.MethodPost, "/chats", map[string]any{
		"name":            name,
		"universe_id":     "",
		"scenario":        "",
		"connection_id":   "",
		"promptbook_refs": []string{},
	})
	resp.expect(t, http.StatusOK)
	var out httpapi.ChatResponse
	resp.decode(t, &out)
	if out.Chat.ID == "" {
		t.Fatalf("created chat missing id: %s", string(resp.Body))
	}
	return out.Chat
}

func chatTestSpace(t *testing.T, h *testHarness, accountID string) *space.Space {
	t.Helper()
	sp, release, err := h.spaces.BeginUse(context.Background(), accountID)
	if err != nil {
		t.Fatalf("BeginUse(%q): %v", accountID, err)
	}
	t.Cleanup(release)
	return sp
}

func getChatState(t *testing.T, h *testHarness, client *http.Client, chatID string, query string) httpapi.ChatStateResponse {
	t.Helper()
	resp := h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/state"+query, nil)
	resp.expect(t, http.StatusOK)
	var out httpapi.ChatStateResponse
	resp.decode(t, &out)
	return out
}

func TestChatCRUDAndLifecycle(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)

	// Empty list is an explicit empty array.
	resp := h.jsonReq(t, client, http.MethodGet, "/chats", nil)
	resp.expect(t, http.StatusOK)
	if !strings.Contains(string(resp.Body), `"chats":[]`) {
		t.Fatalf("initial chats body = %s", string(resp.Body))
	}

	first := createChatForTest(t, h, client, "Alpha")
	if first.Revision != 1 || first.CreatedAt <= 0 || first.UpdatedAt < first.CreatedAt {
		t.Fatalf("created chat metadata = %+v", first)
	}
	second := createChatForTest(t, h, client, "Beta")

	resp = h.jsonReq(t, client, http.MethodGet, "/chats", nil)
	resp.expect(t, http.StatusOK)
	var list httpapi.ChatListResponse
	resp.decode(t, &list)
	if len(list.Chats) != 2 {
		t.Fatalf("chat list len = %d, want 2", len(list.Chats))
	}
	foundIDs := map[string]bool{}
	for _, c := range list.Chats {
		foundIDs[c.ID] = true
	}
	if !foundIDs[first.ID] || !foundIDs[second.ID] {
		t.Fatalf("chat list ids = %+v", list.Chats)
	}
	for i := 1; i < len(list.Chats); i++ {
		prev, cur := list.Chats[i-1], list.Chats[i]
		if prev.UpdatedAt < cur.UpdatedAt || (prev.UpdatedAt == cur.UpdatedAt && prev.ID > cur.ID) {
			t.Fatalf("chat list order %d: %+v before %+v", i, prev, cur)
		}
	}

	// Get.
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+first.ID, nil)
	resp.expect(t, http.StatusOK)
	var fetched httpapi.ChatResponse
	resp.decode(t, &fetched)
	if !reflect.DeepEqual(fetched.Chat, first) {
		t.Fatalf("fetched chat = %+v, want %+v", fetched.Chat, first)
	}

	// Update with CAS.
	resp = h.jsonReq(t, client, http.MethodPut, "/chats/"+first.ID, map[string]any{
		"expected_revision": 1, "name": "Alpha Renamed",
	})
	resp.expect(t, http.StatusOK)
	var updated httpapi.ChatResponse
	resp.decode(t, &updated)
	if updated.Chat.Name != "Alpha Renamed" || updated.Chat.Revision != 2 ||
		updated.Chat.ID != first.ID || updated.Chat.CreatedAt != first.CreatedAt {
		t.Fatalf("updated chat = %+v", updated.Chat)
	}
	resp = h.jsonReq(t, client, http.MethodPut, "/chats/"+first.ID, map[string]any{
		"expected_revision": 1, "name": "Stale",
	})
	resp.expect(t, http.StatusConflict)
	assertCurrentKeys(t, resp, "id", "name", "revision")
	var current chat.Chat
	if err := json.Unmarshal(resp.errorBody(t).Current, &current); err != nil {
		t.Fatalf("decode current chat: %v", err)
	}
	if current.Name != "Alpha Renamed" || current.Revision != 2 {
		t.Fatalf("conflict current chat = %+v", current)
	}

	// DELETE requires a JSON body and revision CAS.
	resp = h.jsonReq(t, client, http.MethodDelete, "/chats/"+first.ID, nil)
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("bodyless delete code = %q", e.Code)
	}
	resp = h.jsonReq(t, client, http.MethodDelete, "/chats/"+first.ID, map[string]any{"expected_revision": 1})
	resp.expect(t, http.StatusConflict)
	assertCurrentKeys(t, resp, "id", "name", "revision")
	resp = h.jsonReq(t, client, http.MethodDelete, "/chats/"+first.ID, map[string]any{"expected_revision": 2})
	resp.expect(t, http.StatusOK)
	if strings.TrimSpace(string(resp.Body)) != "{}" {
		t.Fatalf("delete response body = %q, want {}", string(resp.Body))
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+first.ID, nil)
	resp.expect(t, http.StatusNotFound)

	resp = h.jsonReq(t, client, http.MethodDelete, "/chats/"+second.ID, map[string]any{"expected_revision": 1})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, client, http.MethodGet, "/chats", nil)
	resp.expect(t, http.StatusOK)
	if !strings.Contains(string(resp.Body), `"chats":[]`) {
		t.Fatalf("chats after deletes = %s", string(resp.Body))
	}
}

func TestChatRowsStateAndBranchRoutes(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	sess := h.setupAdmin(t, client)
	sp := chatTestSpace(t, h, sess.Account.ID)

	created := createChatForTest(t, h, client, "Rows Chat")
	chatID := created.ID
	ctx := context.Background()

	// Empty state and rows normalize to empty arrays.
	emptyState := getChatState(t, h, client, chatID, "")
	if len(emptyState.Rows) != 0 || emptyState.HasMoreRows {
		t.Fatalf("empty chat state = %+v", emptyState)
	}
	resp := h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/rows", nil)
	resp.expect(t, http.StatusOK)
	if !strings.Contains(string(resp.Body), `"rows":[]`) {
		t.Fatalf("empty rows body = %s", string(resp.Body))
	}

	// Seed committed rows through the manager (no row-create route exists).
	u1, err := sp.Chat.AppendRow(ctx, chatID, chat.RowInput{Role: "user", Text: "hello"})
	if err != nil {
		t.Fatalf("AppendRow u1: %v", err)
	}
	a1, err := sp.Chat.AppendRow(ctx, chatID, chat.RowInput{
		Role: "assistant", Author: "Bot", Text: "first answer", Meta: chat.RowMeta{Phase: "reply"},
	})
	if err != nil {
		t.Fatalf("AppendRow a1: %v", err)
	}
	a2, err := sp.Chat.AppendRow(ctx, chatID, chat.RowInput{
		Role: "assistant", Author: "Bot", Text: "second answer", Meta: chat.RowMeta{Phase: "reply"},
	})
	if err != nil {
		t.Fatalf("AppendRow a2: %v", err)
	}
	u2, err := sp.Chat.AppendRow(ctx, chatID, chat.RowInput{Role: "user", Text: "next question"})
	if err != nil {
		t.Fatalf("AppendRow u2: %v", err)
	}
	a3, err := sp.Chat.AppendRow(ctx, chatID, chat.RowInput{
		Role: "assistant", Author: "Bot", Text: "next answer", Meta: chat.RowMeta{Phase: "reply"},
	})
	if err != nil {
		t.Fatalf("AppendRow a3: %v", err)
	}
	if u1.Position != 0 || a1.Position != 1000 || a2.Position != 2000 || u2.Position != 3000 || a3.Position != 4000 {
		t.Fatalf("allocated positions = %d,%d,%d,%d,%d", u1.Position, a1.Position, a2.Position, u2.Position, a3.Position)
	}

	// State snapshot exposes frozen row fields only, with derived parent/turn.
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/state", nil)
	resp.expect(t, http.StatusOK)
	body := string(resp.Body)
	for _, internal := range []string{`"summary"`, `"compressed_text"`, `"compressed_at"`, `"compressed_model"`} {
		if strings.Contains(body, internal) {
			t.Fatalf("state response leaked internal row field %s: %s", internal, body)
		}
	}
	var state httpapi.ChatStateResponse
	resp.decode(t, &state)
	if state.Chat.ID != chatID || state.Settings.Values == nil || state.HasMoreRows {
		t.Fatalf("state envelope = %+v", state)
	}
	if len(state.Rows) != 5 {
		t.Fatalf("state rows = %d, want 5", len(state.Rows))
	}
	wantRows := []struct {
		id      string
		pos     int64
		parent  string
		role    string
		author  string
		text    string
		ordinal int
	}{
		{u1.ID, 0, "", "user", "", "hello", 0},
		{a1.ID, 1000, u1.ID, "assistant", "Bot", "first answer", 0},
		{a2.ID, 2000, u1.ID, "assistant", "Bot", "second answer", 0},
		{u2.ID, 3000, "", "user", "", "next question", 1},
		{a3.ID, 4000, u2.ID, "assistant", "Bot", "next answer", 1},
	}
	for i, w := range wantRows {
		r := state.Rows[i]
		if r.ID != w.id || r.Position != w.pos || r.Parent != w.parent || r.Role != w.role ||
			r.Author != w.author || r.Text != w.text || r.TurnOrdinal != w.ordinal {
			t.Fatalf("state row[%d] = %+v, want %+v", i, r, w)
		}
		if r.Revision != 1 || r.CreatedAt <= 0 || r.UpdatedAt <= 0 {
			t.Fatalf("state row[%d] metadata = %+v", i, r)
		}
	}
	if state.Rows[1].Meta.Phase != "reply" || state.Rows[0].Meta.Phase != "" || state.Rows[0].Meta.JobID != "" {
		t.Fatalf("state row meta = %+v / %+v", state.Rows[0].Meta, state.Rows[1].Meta)
	}

	// State limit returns the newest rows ascending with HasMoreRows.
	limited := getChatState(t, h, client, chatID, "?limit=2")
	if !limited.HasMoreRows || len(limited.Rows) != 2 ||
		limited.Rows[0].ID != u2.ID || limited.Rows[1].ID != a3.ID ||
		limited.Rows[0].TurnOrdinal != 1 || limited.Rows[1].Parent != u2.ID {
		t.Fatalf("limited state = %+v", limited)
	}

	// Rows page with limit and before_position cursor.
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/rows?limit=2", nil)
	resp.expect(t, http.StatusOK)
	var page httpapi.ChatRowsResponse
	resp.decode(t, &page)
	if !page.HasMore || len(page.Rows) != 2 || page.Rows[0].ID != u2.ID || page.Rows[1].ID != a3.ID {
		t.Fatalf("rows newest page = %+v", page)
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/rows?before_position=3000&limit=2", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &page)
	if !page.HasMore || len(page.Rows) != 2 ||
		page.Rows[0].ID != a1.ID || page.Rows[1].ID != a2.ID ||
		page.Rows[0].Position != 1000 || page.Rows[1].Position != 2000 ||
		page.Rows[0].Parent != u1.ID || page.Rows[1].Parent != u1.ID ||
		page.Rows[0].TurnOrdinal != 0 || page.Rows[1].TurnOrdinal != 0 {
		t.Fatalf("rows before page = %+v", page)
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/rows?before_position=1000&limit=2", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &page)
	if page.HasMore || len(page.Rows) != 1 || page.Rows[0].ID != u1.ID {
		t.Fatalf("rows oldest page = %+v", page)
	}

	// Edit row with CAS; compression state stays internal.
	resp = h.jsonReq(t, client, http.MethodPut, "/chats/"+chatID+"/rows/"+a1.ID, map[string]any{
		"expected_revision": 1, "text": "edited answer",
	})
	resp.expect(t, http.StatusOK)
	var edited httpapi.ChatRowResponse
	resp.decode(t, &edited)
	if edited.Row.ID != a1.ID || edited.Row.Text != "edited answer" || edited.Row.Revision != 2 ||
		edited.Row.Position != 1000 || edited.Row.Parent != u1.ID || edited.Row.TurnOrdinal != 0 ||
		edited.Row.Author != "Bot" {
		t.Fatalf("edited row = %+v", edited.Row)
	}
	resp = h.jsonReq(t, client, http.MethodPut, "/chats/"+chatID+"/rows/"+a1.ID, map[string]any{
		"expected_revision": 1, "text": "stale edit",
	})
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); e.Code != "conflict" {
		t.Fatalf("row edit conflict code = %q", e.Code)
	}
	assertCurrentKeys(t, resp, "id", "position", "parent", "role", "author", "member_id",
		"text", "origin", "meta", "turn_ordinal", "created_at", "updated_at", "revision")
	var currentRow httpapi.ChatRow
	if err := json.Unmarshal(resp.errorBody(t).Current, &currentRow); err != nil {
		t.Fatalf("decode current row: %v", err)
	}
	if currentRow.Text != "edited answer" || currentRow.Revision != 2 {
		t.Fatalf("row conflict current = %+v", currentRow)
	}
	resp = h.jsonReq(t, client, http.MethodPut, "/chats/"+chatID+"/rows/%20", map[string]any{
		"expected_revision": 1, "text": "x",
	})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("blank row id code = %q", e.Code)
	}

	// Move row between neighbors; only the moved row changes position.
	resp = h.jsonReq(t, client, http.MethodPost, "/chats/"+chatID+"/rows/"+a2.ID+"/move", map[string]any{
		"before_row_id": u1.ID, "after_row_id": a1.ID,
	})
	resp.expect(t, http.StatusOK)
	var moved httpapi.ChatRowResponse
	resp.decode(t, &moved)
	if moved.Row.ID != a2.ID || moved.Row.Position != 500 || moved.Row.Revision != 2 ||
		moved.Row.Parent != u1.ID || moved.Row.TurnOrdinal != 0 || moved.Row.Text != "second answer" {
		t.Fatalf("moved row = %+v", moved.Row)
	}
	for _, body := range []map[string]any{
		{"before_row_id": "", "after_row_id": ""},
		{"before_row_id": a2.ID, "after_row_id": ""},
	} {
		resp = h.jsonReq(t, client, http.MethodPost, "/chats/"+chatID+"/rows/"+a2.ID+"/move", body)
		resp.expect(t, http.StatusBadRequest)
		if e := resp.errorBody(t); e.Code != "validation" {
			t.Fatalf("move validation %v code = %q", body, e.Code)
		}
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/rows", nil)
	resp.expect(t, http.StatusOK)
	var allRows httpapi.ChatRowsResponse
	resp.decode(t, &allRows)
	if len(allRows.Rows) != 5 || allRows.Rows[0].ID != u1.ID || allRows.Rows[1].ID != a2.ID ||
		allRows.Rows[2].ID != a1.ID || allRows.Rows[3].ID != u2.ID || allRows.Rows[4].ID != a3.ID ||
		allRows.HasMore {
		t.Fatalf("rows after move = %+v", allRows)
	}

	// Branch through a row copies settings and prefix rows; source is untouched.
	resp = h.jsonReq(t, client, http.MethodPost, "/chats/"+chatID+"/branch", map[string]any{
		"through_row_id": a1.ID, "name": "Branch Copy",
	})
	resp.expect(t, http.StatusOK)
	var branched httpapi.ChatResponse
	resp.decode(t, &branched)
	if branched.Chat.ID == "" || branched.Chat.ID == chatID || branched.Chat.Name != "Branch Copy" ||
		branched.Chat.Revision != 1 {
		t.Fatalf("branch response = %+v", branched.Chat)
	}
	branchState := getChatState(t, h, client, branched.Chat.ID, "")
	if len(branchState.Rows) != 3 || branchState.Rows[0].ID != u1.ID ||
		branchState.Rows[1].ID != a2.ID || branchState.Rows[2].ID != a1.ID ||
		branchState.Settings.Revision != state.Settings.Revision ||
		!reflect.DeepEqual(branchState.Settings.Values, state.Settings.Values) {
		t.Fatalf("branch state rows=%+v settings=%+v", branchState.Rows, branchState.Settings)
	}
	for _, body := range []map[string]any{
		{"through_row_id": "", "name": "Nope"},
		{"through_row_id": a1.ID, "name": "   "},
	} {
		resp = h.jsonReq(t, client, http.MethodPost, "/chats/"+chatID+"/branch", body)
		resp.expect(t, http.StatusBadRequest)
		if e := resp.errorBody(t); e.Code != "validation" {
			t.Fatalf("branch validation %v code = %q", body, e.Code)
		}
	}
	resp = h.jsonReq(t, client, http.MethodPost, "/chats/"+chatID+"/branch", map[string]any{
		"through_row_id": "missing", "name": "Nope",
	})
	resp.expect(t, http.StatusNotFound)
	if e := resp.errorBody(t); e.Code != "not_found" {
		t.Fatalf("branch missing row code = %q, want not_found", e.Code)
	}

	// Bounded range delete: invalid orders reject; same-turn range deletes end-inclusive.
	resp = h.jsonReq(t, client, http.MethodPost, "/chats/"+chatID+"/rows/delete-range", map[string]any{
		"start_row_id": u2.ID, "end_row_id": a2.ID,
	})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("invalid range order code = %q", e.Code)
	}
	resp = h.jsonReq(t, client, http.MethodPost, "/chats/"+chatID+"/rows/delete-range", map[string]any{
		"start_row_id": "", "end_row_id": "",
	})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("blank range code = %q", e.Code)
	}
	resp = h.jsonReq(t, client, http.MethodPost, "/chats/"+chatID+"/rows/delete-range", map[string]any{
		"start_row_id": a2.ID, "end_row_id": a1.ID,
	})
	resp.expect(t, http.StatusOK)
	if strings.TrimSpace(string(resp.Body)) != "{}" {
		t.Fatalf("delete-range body = %q", string(resp.Body))
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/rows", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &allRows)
	if len(allRows.Rows) != 3 || allRows.Rows[0].ID != u1.ID ||
		allRows.Rows[1].ID != u2.ID || allRows.Rows[2].ID != a3.ID {
		t.Fatalf("rows after range delete = %+v", allRows.Rows)
	}

	// Non-boundary delete with stale revision conflict, then success.
	resp = h.jsonReq(t, client, http.MethodDelete, "/chats/"+chatID+"/rows/"+a3.ID, map[string]any{
		"expected_revision": 99,
	})
	resp.expect(t, http.StatusConflict)
	assertCurrentKeys(t, resp, "id", "revision", "text", "parent", "turn_ordinal")
	resp = h.jsonReq(t, client, http.MethodDelete, "/chats/"+chatID+"/rows/"+a3.ID, map[string]any{
		"expected_revision": a3.Revision,
	})
	resp.expect(t, http.StatusOK)
	if strings.TrimSpace(string(resp.Body)) != "{}" {
		t.Fatalf("row delete body = %q", string(resp.Body))
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/rows", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &allRows)
	if len(allRows.Rows) != 2 || allRows.Rows[0].ID != u1.ID || allRows.Rows[1].ID != u2.ID {
		t.Fatalf("rows after row delete = %+v", allRows.Rows)
	}

	// Boundary delete removes its turn.
	resp = h.jsonReq(t, client, http.MethodDelete, "/chats/"+chatID+"/rows/"+u1.ID, map[string]any{
		"expected_revision": u1.Revision,
	})
	resp.expect(t, http.StatusOK)
	afterBoundary := getChatState(t, h, client, chatID, "")
	if len(afterBoundary.Rows) != 1 || afterBoundary.Rows[0].ID != u2.ID ||
		afterBoundary.Rows[0].Parent != "" || afterBoundary.Rows[0].TurnOrdinal != 0 {
		t.Fatalf("state after boundary delete = %+v", afterBoundary.Rows)
	}
	resp = h.jsonReq(t, client, http.MethodDelete, "/chats/"+chatID+"/rows/"+u2.ID, map[string]any{
		"expected_revision": u2.Revision,
	})
	resp.expect(t, http.StatusOK)
	finalState := getChatState(t, h, client, chatID, "")
	if len(finalState.Rows) != 0 || finalState.Rows == nil {
		t.Fatalf("final rows = %#v", finalState.Rows)
	}
}

func TestChatSettingsRoutes(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)

	created := createChatForTest(t, h, client, "Settings Chat")
	chatID := created.ID

	// Creation snapshot settings are materialized with non-nil values.
	resp := h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/settings", nil)
	resp.expect(t, http.StatusOK)
	if strings.Contains(string(resp.Body), `"values":null`) {
		t.Fatalf("settings values null: %s", string(resp.Body))
	}
	var got httpapi.ChatSettingsResponse
	resp.decode(t, &got)
	if got.Settings.Values == nil || got.Settings.Revision != 1 || got.Settings.UpdatedAt <= 0 {
		t.Fatalf("initial settings = %+v", got.Settings)
	}
	for key, want := range map[string]any{
		"universe_id": "",
		"scenario":    "",
	} {
		v, ok := got.Settings.Values[key]
		if !ok || v != want {
			t.Fatalf("initial setting %s = %#v (ok=%v), want %#v", key, v, ok, want)
		}
	}
	if v, ok := got.Settings.Values["connection_id"]; ok {
		t.Fatalf("initial connection_id = %#v, want absent (inherit profile default)", v)
	}
	if idx, ok := got.Settings.Values["greeting_index"].(float64); !ok || idx != 0 {
		t.Fatalf("initial greeting_index = %#v", got.Settings.Values["greeting_index"])
	}
	for _, key := range []string{"promptbook.refs", "greetings"} {
		list, ok := got.Settings.Values[key].([]any)
		if !ok || len(list) != 0 {
			t.Fatalf("initial %s = %#v, want empty array", key, got.Settings.Values[key])
		}
	}

	// Sparse patch.
	resp = h.jsonReq(t, client, http.MethodPatch, "/chats/"+chatID+"/settings", map[string]any{
		"expected_revision": 1,
		"patch": map[string]any{
			"context.settings.max_tokens": 4096,
			"toggles.promptbook":          map[string]any{"entry-a": true},
			"actions.toggles.db":          false,
			"regex.disabled":              []string{"r1"},
		},
	})
	resp.expect(t, http.StatusOK)
	var patched httpapi.ChatSettingsResponse
	resp.decode(t, &patched)
	if patched.Settings.Revision != 2 || patched.Settings.UpdatedAt < got.Settings.UpdatedAt {
		t.Fatalf("patched settings metadata = %+v", patched.Settings)
	}
	if v, ok := patched.Settings.Values["context.settings.max_tokens"].(float64); !ok || v != 4096 {
		t.Fatalf("patched max_tokens = %#v", patched.Settings.Values["context.settings.max_tokens"])
	}
	if v, ok := patched.Settings.Values["actions.toggles.db"].(bool); !ok || v {
		t.Fatalf("patched actions.toggles.db = %#v", patched.Settings.Values["actions.toggles.db"])
	}
	toggles, ok := patched.Settings.Values["toggles.promptbook"].(map[string]any)
	if !ok || toggles["entry-a"] != true {
		t.Fatalf("patched toggles.promptbook = %#v", patched.Settings.Values["toggles.promptbook"])
	}
	disabled, ok := patched.Settings.Values["regex.disabled"].([]any)
	if !ok || len(disabled) != 1 || disabled[0] != "r1" {
		t.Fatalf("patched regex.disabled = %#v", patched.Settings.Values["regex.disabled"])
	}

	// Clear wins over patch and only removes the cleared key.
	resp = h.jsonReq(t, client, http.MethodPatch, "/chats/"+chatID+"/settings", map[string]any{
		"expected_revision": 2,
		"patch":             map[string]any{"context.settings.rebuild_turns": 2},
		"clear":             []string{"context.settings.max_tokens"},
	})
	resp.expect(t, http.StatusOK)
	var cleared httpapi.ChatSettingsResponse
	resp.decode(t, &cleared)
	if cleared.Settings.Revision != 3 {
		t.Fatalf("cleared settings revision = %d, want 3", cleared.Settings.Revision)
	}
	if _, exists := cleared.Settings.Values["context.settings.max_tokens"]; exists {
		t.Fatalf("max_tokens still present after clear: %+v", cleared.Settings.Values)
	}
	if v, ok := cleared.Settings.Values["context.settings.rebuild_turns"].(float64); !ok || v != 2 {
		t.Fatalf("rebuild_turns = %#v", cleared.Settings.Values["context.settings.rebuild_turns"])
	}
	if _, exists := cleared.Settings.Values["toggles.promptbook"]; !exists {
		t.Fatalf("clear dropped unrelated setting: %+v", cleared.Settings.Values)
	}

	// GET reflects persisted state.
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/settings", nil)
	resp.expect(t, http.StatusOK)
	var fetched httpapi.ChatSettingsResponse
	resp.decode(t, &fetched)
	if !reflect.DeepEqual(fetched.Settings, cleared.Settings) {
		t.Fatalf("fetched settings = %+v, want %+v", fetched.Settings, cleared.Settings)
	}

	// Stale revision conflict includes current settings; invalid writes do not mutate.
	resp = h.jsonReq(t, client, http.MethodPatch, "/chats/"+chatID+"/settings", map[string]any{
		"expected_revision": 2,
		"patch":             map[string]any{"actions.toggles.db": true},
	})
	resp.expect(t, http.StatusConflict)
	assertCurrentKeys(t, resp, "values", "revision", "updated_at")
	var current httpapi.ChatSettings
	if err := json.Unmarshal(resp.errorBody(t).Current, &current); err != nil {
		t.Fatalf("decode current settings: %v", err)
	}
	if current.Revision != 3 {
		t.Fatalf("conflict current settings revision = %d, want 3", current.Revision)
	}
	resp = h.jsonReq(t, client, http.MethodPatch, "/chats/"+chatID+"/settings", map[string]any{
		"expected_revision": 3,
		"patch":             map[string]any{"context.settings.max_tokens": -1},
	})
	resp.expect(t, http.StatusBadRequest)
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/settings", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &fetched)
	if fetched.Settings.Revision != 3 || !reflect.DeepEqual(fetched.Settings.Values, cleared.Settings.Values) {
		t.Fatalf("settings mutated by rejected patch: %+v", fetched.Settings)
	}
}

func TestChatLorebookRoutes(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)

	created := createChatForTest(t, h, client, "Lorebook Chat")
	chatID := created.ID

	resp := h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/lorebooks", nil)
	resp.expect(t, http.StatusOK)
	if !strings.Contains(string(resp.Body), `"books":[]`) {
		t.Fatalf("initial lorebooks body = %s", string(resp.Body))
	}

	resp = h.jsonReq(t, client, http.MethodPost, "/chats/"+chatID+"/lorebooks", map[string]any{"name": "   "})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("blank book name code = %q", e.Code)
	}

	resp = h.jsonReq(t, client, http.MethodPost, "/chats/"+chatID+"/lorebooks", map[string]any{"name": "World"})
	resp.expect(t, http.StatusOK)
	var bookResp httpapi.ChatLorebookResponse
	resp.decode(t, &bookResp)
	book := bookResp.Book
	if book.ID == "" || book.Name != "World" || book.Revision != 1 ||
		book.CreatedAt <= 0 || book.UpdatedAt < book.CreatedAt {
		t.Fatalf("created book = %+v", book)
	}
	if len(bookResp.Entries) != 0 || strings.Contains(string(resp.Body), `"entries":[`) {
		t.Fatalf("book create should omit entries: %s", string(resp.Body))
	}

	resp = h.jsonReq(t, client, http.MethodPost, "/chats/"+chatID+"/lorebooks", map[string]any{"name": "World"})
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); e.Code != "conflict" {
		t.Fatalf("duplicate book code = %q", e.Code)
	}
	assertCurrentKeys(t, resp, "id", "name", "revision")

	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/lorebooks/"+book.ID, nil)
	resp.expect(t, http.StatusOK)
	var bookGet httpapi.ChatLorebookResponse
	resp.decode(t, &bookGet)
	if !reflect.DeepEqual(bookGet.Book, book) || len(bookGet.Entries) != 0 {
		t.Fatalf("book get = %+v", bookGet)
	}

	// Entry validation and CRUD.
	for _, body := range []map[string]any{
		{"key": "", "position": 0, "spec": map[string]any{"description": "x"}},
		{"key": "bad", "position": 0, "spec": map[string]any{"description": ""}},
	} {
		resp = h.jsonReq(t, client, http.MethodPost, "/chats/"+chatID+"/lorebooks/"+book.ID+"/entries", body)
		resp.expect(t, http.StatusBadRequest)
		if e := resp.errorBody(t); e.Code != "validation" {
			t.Fatalf("entry validation %v code = %q", body, e.Code)
		}
	}
	resp = h.jsonReq(t, client, http.MethodPost, "/chats/"+chatID+"/lorebooks/"+book.ID+"/entries", map[string]any{
		"key": "dragon", "position": 0, "spec": map[string]any{"description": "a dragon appears"},
	})
	resp.expect(t, http.StatusOK)
	var entryResp httpapi.ChatLorebookEntryResponse
	resp.decode(t, &entryResp)
	entry := entryResp.Entry
	if entry.ID == "" || entry.BookID != book.ID || entry.Key != "dragon" ||
		entry.Position != 0 || entry.Revision != 1 || entry.CreatedAt <= 0 ||
		!strings.Contains(string(entry.Spec), "a dragon appears") {
		t.Fatalf("created entry = %+v", entry)
	}
	resp = h.jsonReq(t, client, http.MethodPost, "/chats/"+chatID+"/lorebooks/"+book.ID+"/entries", map[string]any{
		"key": "dragon", "position": 1, "spec": map[string]any{"description": "duplicate"},
	})
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); e.Code != "conflict" {
		t.Fatalf("duplicate entry code = %q", e.Code)
	}
	assertCurrentKeys(t, resp, "id", "book_id", "key", "position", "spec", "revision")

	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/lorebooks/"+book.ID, nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &bookGet)
	if len(bookGet.Entries) != 1 || bookGet.Entries[0].ID != entry.ID || bookGet.Entries[0].Key != "dragon" {
		t.Fatalf("book with entries = %+v", bookGet)
	}

	resp = h.jsonReq(t, client, http.MethodPut, "/chats/"+chatID+"/lorebooks/"+book.ID+"/entries/"+entry.ID, map[string]any{
		"expected_revision": 1, "key": "wyrm", "position": 3,
		"spec": map[string]any{"description": "a wyrm appears"},
	})
	resp.expect(t, http.StatusOK)
	var updatedEntry httpapi.ChatLorebookEntryResponse
	resp.decode(t, &updatedEntry)
	if updatedEntry.Entry.Key != "wyrm" || updatedEntry.Entry.Position != 3 ||
		updatedEntry.Entry.Revision != 2 || !strings.Contains(string(updatedEntry.Entry.Spec), "a wyrm appears") {
		t.Fatalf("updated entry = %+v", updatedEntry.Entry)
	}
	resp = h.jsonReq(t, client, http.MethodPut, "/chats/"+chatID+"/lorebooks/"+book.ID+"/entries/"+entry.ID, map[string]any{
		"expected_revision": 1, "key": "stale", "position": 0,
		"spec": map[string]any{"description": "stale"},
	})
	resp.expect(t, http.StatusConflict)
	assertCurrentKeys(t, resp, "id", "book_id", "key", "revision")

	// Book rename with CAS and listing order.
	resp = h.jsonReq(t, client, http.MethodPut, "/chats/"+chatID+"/lorebooks/"+book.ID, map[string]any{
		"expected_revision": 1, "name": "World Updated",
	})
	resp.expect(t, http.StatusOK)
	var renamed httpapi.ChatLorebookResponse
	resp.decode(t, &renamed)
	if renamed.Book.Name != "World Updated" || renamed.Book.Revision != 2 {
		t.Fatalf("renamed book = %+v", renamed.Book)
	}
	resp = h.jsonReq(t, client, http.MethodPut, "/chats/"+chatID+"/lorebooks/"+book.ID, map[string]any{
		"expected_revision": 1, "name": "Stale",
	})
	resp.expect(t, http.StatusConflict)
	assertCurrentKeys(t, resp, "id", "name", "revision")

	resp = h.jsonReq(t, client, http.MethodPost, "/chats/"+chatID+"/lorebooks", map[string]any{"name": "Other"})
	resp.expect(t, http.StatusOK)
	var otherResp httpapi.ChatLorebookResponse
	resp.decode(t, &otherResp)
	other := otherResp.Book

	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/lorebooks", nil)
	resp.expect(t, http.StatusOK)
	var listed httpapi.ChatLorebooksResponse
	resp.decode(t, &listed)
	if len(listed.Books) != 2 || listed.Books[0].Name != "Other" || listed.Books[1].Name != "World Updated" {
		t.Fatalf("listed books = %+v", listed.Books)
	}

	// Entry delete with CAS leaves the book intact.
	resp = h.jsonReq(t, client, http.MethodDelete, "/chats/"+chatID+"/lorebooks/"+book.ID+"/entries/"+entry.ID, map[string]any{
		"expected_revision": 1,
	})
	resp.expect(t, http.StatusConflict)
	resp = h.jsonReq(t, client, http.MethodDelete, "/chats/"+chatID+"/lorebooks/"+book.ID+"/entries/"+entry.ID, map[string]any{
		"expected_revision": 2,
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/lorebooks/"+book.ID, nil)
	resp.expect(t, http.StatusOK)
	var bookAfterDelete httpapi.ChatLorebookResponse
	resp.decode(t, &bookAfterDelete)
	if len(bookAfterDelete.Entries) != 0 || bookAfterDelete.Book.ID != book.ID {
		t.Fatalf("entries after delete = %+v", bookAfterDelete)
	}

	// Book delete with CAS.
	resp = h.jsonReq(t, client, http.MethodDelete, "/chats/"+chatID+"/lorebooks/"+other.ID, map[string]any{
		"expected_revision": 0,
	})
	resp.expect(t, http.StatusConflict)
	resp = h.jsonReq(t, client, http.MethodDelete, "/chats/"+chatID+"/lorebooks/"+other.ID, map[string]any{
		"expected_revision": other.Revision,
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, client, http.MethodDelete, "/chats/"+chatID+"/lorebooks/"+book.ID, map[string]any{
		"expected_revision": 2,
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/lorebooks", nil)
	resp.expect(t, http.StatusOK)
	if !strings.Contains(string(resp.Body), `"books":[]`) {
		t.Fatalf("lorebooks after deletes = %s", string(resp.Body))
	}
}

func TestChatStarredRoutes(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)

	created := createChatForTest(t, h, client, "Starred Chat")
	chatID := created.ID

	resp := h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/starred", nil)
	resp.expect(t, http.StatusOK)
	if !strings.Contains(string(resp.Body), `"notes":[]`) {
		t.Fatalf("initial starred body = %s", string(resp.Body))
	}
	for _, body := range []map[string]any{
		{"id": "no", "text": "x"},
		{"title": "x", "text": ""},
		{"entry_id": "e", "lorebook_id": "b", "book_scope": "bogus"},
	} {
		resp = h.jsonReq(t, client, http.MethodPost, "/chats/"+chatID+"/starred", body)
		resp.expect(t, http.StatusBadRequest)
		if e := resp.errorBody(t); e.Code != "validation" {
			t.Fatalf("starred validation %v code = %q", body, e.Code)
		}
	}

	// Quick note creates a transient chat entry and reference.
	resp = h.jsonReq(t, client, http.MethodPost, "/chats/"+chatID+"/starred", map[string]any{
		"title": "Rules", "text": "Always roll dice", "comment": "first",
	})
	resp.expect(t, http.StatusOK)
	var note1Resp httpapi.StarredResponse
	resp.decode(t, &note1Resp)
	n1 := note1Resp.Note
	if n1.ID == "" || n1.EntryID == "" || n1.LorebookID == "" || n1.BookScope != "chat" ||
		n1.Position != 0 || !n1.Enabled || n1.Comment != "first" || n1.Missing ||
		n1.Title != "Rules" || n1.Text != "Always roll dice" || n1.Revision != 1 ||
		n1.CreatedAt <= 0 || n1.UpdatedAt < n1.CreatedAt {
		t.Fatalf("quick note = %+v", n1)
	}
	resp = h.jsonReq(t, client, http.MethodPost, "/chats/"+chatID+"/starred", map[string]any{
		"title": "Lore", "text": "Second note",
	})
	resp.expect(t, http.StatusOK)
	var note2Resp httpapi.StarredResponse
	resp.decode(t, &note2Resp)
	n2 := note2Resp.Note
	if n2.Position != 1 || n2.Title != "Lore" || n2.EntryID == n1.EntryID {
		t.Fatalf("second quick note = %+v", n2)
	}

	// Attach an existing chat lorebook entry as a reference only.
	resp = h.jsonReq(t, client, http.MethodPost, "/chats/"+chatID+"/lorebooks", map[string]any{"name": "Cast"})
	resp.expect(t, http.StatusOK)
	var bookResp httpapi.ChatLorebookResponse
	resp.decode(t, &bookResp)
	resp = h.jsonReq(t, client, http.MethodPost, "/chats/"+chatID+"/lorebooks/"+bookResp.Book.ID+"/entries", map[string]any{
		"key": "Knight", "position": 0, "spec": map[string]any{"description": "A knight"},
	})
	resp.expect(t, http.StatusOK)
	var entryResp httpapi.ChatLorebookEntryResponse
	resp.decode(t, &entryResp)
	resp = h.jsonReq(t, client, http.MethodPost, "/chats/"+chatID+"/starred", map[string]any{
		"entry_id": entryResp.Entry.ID, "lorebook_id": bookResp.Book.ID,
		"book_scope": "chat", "comment": "attach",
	})
	resp.expect(t, http.StatusOK)
	var attachResp httpapi.StarredResponse
	resp.decode(t, &attachResp)
	attach := attachResp.Note
	if attach.EntryID != entryResp.Entry.ID || attach.LorebookID != bookResp.Book.ID ||
		attach.BookScope != "chat" || attach.Position != 2 || !attach.Enabled ||
		attach.Title != "Knight" || attach.Text != "A knight" || attach.Comment != "attach" ||
		attach.Revision != 1 {
		t.Fatalf("attached note = %+v", attach)
	}

	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/starred", nil)
	resp.expect(t, http.StatusOK)
	var list httpapi.StarredListResponse
	resp.decode(t, &list)
	if len(list.Notes) != 3 || list.Notes[0].ID != n1.ID || list.Notes[1].ID != n2.ID ||
		list.Notes[2].ID != attach.ID {
		t.Fatalf("starred list = %+v", list.Notes)
	}

	// Patch quick note; underlying entry key/description follow.
	resp = h.jsonReq(t, client, http.MethodPatch, "/chats/"+chatID+"/starred/"+n1.ID, map[string]any{
		"expected_revision": 1,
		"title":             "Rules v2",
		"text":              "Always roll 2d6",
		"comment":           "updated",
		"position":          5,
		"enabled":           false,
	})
	resp.expect(t, http.StatusOK)
	var patched httpapi.StarredResponse
	resp.decode(t, &patched)
	p1 := patched.Note
	if p1.Title != "Rules v2" || p1.Text != "Always roll 2d6" || p1.Comment != "updated" ||
		p1.Position != 5 || p1.Enabled || p1.Revision != 2 || p1.ID != n1.ID {
		t.Fatalf("patched note = %+v", p1)
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/lorebooks/"+n1.LorebookID, nil)
	resp.expect(t, http.StatusOK)
	var notesBook httpapi.ChatLorebookResponse
	resp.decode(t, &notesBook)
	foundUpdated := false
	for _, e := range notesBook.Entries {
		if e.ID == n1.EntryID {
			if e.Key != "Rules v2" || !strings.Contains(string(e.Spec), "Always roll 2d6") {
				t.Fatalf("underlying quick note entry = %+v", e)
			}
			foundUpdated = true
		}
	}
	if !foundUpdated {
		t.Fatalf("quick note entry %q missing from lorebook: %+v", n1.EntryID, notesBook.Entries)
	}

	// Stale patch conflict carries current derived note.
	resp = h.jsonReq(t, client, http.MethodPatch, "/chats/"+chatID+"/starred/"+n1.ID, map[string]any{
		"expected_revision": 1, "comment": "stale",
	})
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); e.Code != "conflict" {
		t.Fatalf("starred conflict code = %q", e.Code)
	}
	assertCurrentKeys(t, resp, "id", "entry_id", "lorebook_id", "book_scope", "position",
		"enabled", "comment", "title", "text", "missing", "created_at", "updated_at", "revision")
	var current httpapi.StarredNote
	if err := json.Unmarshal(resp.errorBody(t).Current, &current); err != nil {
		t.Fatalf("decode current starred note: %v", err)
	}
	if current.Comment != "updated" || current.Revision != 2 || current.Title != "Rules v2" {
		t.Fatalf("starred conflict current = %+v", current)
	}
	resp = h.jsonReq(t, client, http.MethodPatch, "/chats/"+chatID+"/starred/"+n1.ID, map[string]any{
		"expected_revision": 2, "position": -1,
	})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("negative position code = %q", e.Code)
	}

	// Reorder: listed ids first in order, unlisted keep relative order after.
	resp = h.jsonReq(t, client, http.MethodPost, "/chats/"+chatID+"/starred/reorder", map[string]any{
		"ids": []string{n2.ID, n1.ID},
	})
	resp.expect(t, http.StatusOK)
	var reordered httpapi.StarredListResponse
	resp.decode(t, &reordered)
	if len(reordered.Notes) != 3 || reordered.Notes[0].ID != n2.ID ||
		reordered.Notes[1].ID != n1.ID || reordered.Notes[2].ID != attach.ID ||
		reordered.Notes[0].Position != 0 || reordered.Notes[1].Position != 1 ||
		reordered.Notes[2].Position != 2 {
		t.Fatalf("reordered notes = %+v", reordered.Notes)
	}
	if reordered.Notes[0].Revision != 2 || reordered.Notes[1].Revision != 3 {
		t.Fatalf("reordered revisions = %d,%d, want 2,3", reordered.Notes[0].Revision, reordered.Notes[1].Revision)
	}
	for _, ids := range [][]string{{"missing"}, {n2.ID, n2.ID}} {
		resp = h.jsonReq(t, client, http.MethodPost, "/chats/"+chatID+"/starred/reorder", map[string]any{"ids": ids})
		resp.expect(t, http.StatusBadRequest)
		if e := resp.errorBody(t); e.Code != "validation" {
			t.Fatalf("reorder validation %v code = %q", ids, e.Code)
		}
	}

	// Deleting a reference leaves the underlying entry intact.
	resp = h.jsonReq(t, client, http.MethodDelete, "/chats/"+chatID+"/starred/"+attach.ID, map[string]any{
		"expected_revision": attach.Revision,
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/starred", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &list)
	if len(list.Notes) != 2 || list.Notes[0].ID != n2.ID || list.Notes[1].ID != n1.ID {
		t.Fatalf("notes after reference delete = %+v", list.Notes)
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/lorebooks/"+bookResp.Book.ID, nil)
	resp.expect(t, http.StatusOK)
	var castAfter httpapi.ChatLorebookResponse
	resp.decode(t, &castAfter)
	if len(castAfter.Entries) != 1 || castAfter.Entries[0].ID != entryResp.Entry.ID {
		t.Fatalf("entry removed with starred delete: %+v", castAfter.Entries)
	}

	// Move a quick note into a lorebook, which clears transient/ignore-budget
	// overrides; the underlying entry becomes baked normal lore.
	resp = h.jsonReq(t, client, http.MethodPatch, "/chats/"+chatID+"/starred/"+n2.ID, map[string]any{
		"expected_revision": 2,
		"to_lorebook":       bookResp.Book.ID,
	})
	resp.expect(t, http.StatusOK)
	var promoted httpapi.StarredResponse
	resp.decode(t, &promoted)
	if promoted.Note.ID != n2.ID || promoted.Note.Revision != 3 || promoted.Note.Missing {
		t.Fatalf("promoted note = %+v", promoted.Note)
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/lorebooks/"+bookResp.Book.ID, nil)
	resp.expect(t, http.StatusOK)
	var promotedBook httpapi.ChatLorebookResponse
	resp.decode(t, &promotedBook)
	foundPromoted := false
	for _, e := range promotedBook.Entries {
		if e.ID == n2.EntryID {
			var spec lore.Spec
			if err := json.Unmarshal(e.Spec, &spec); err != nil {
				t.Fatalf("decode promoted spec: %v", err)
			}
			if spec.Transient != nil || spec.IgnoreBudget != nil {
				t.Fatalf("promoted entry spec kept overrides = %+v", spec)
			}
			foundPromoted = true
		}
	}
	if !foundPromoted {
		t.Fatalf("promoted entry missing from %+v", promotedBook.Entries)
	}

	// Stale delete conflict, then delete remaining notes.
	resp = h.jsonReq(t, client, http.MethodDelete, "/chats/"+chatID+"/starred/"+n2.ID, map[string]any{
		"expected_revision": 1,
	})
	resp.expect(t, http.StatusConflict)
	assertCurrentKeys(t, resp, "id", "revision", "title", "text", "missing")
	resp = h.jsonReq(t, client, http.MethodDelete, "/chats/"+chatID+"/starred/"+n2.ID, map[string]any{
		"expected_revision": 3,
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, client, http.MethodDelete, "/chats/"+chatID+"/starred/"+n1.ID, map[string]any{
		"expected_revision": 3,
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/starred", nil)
	resp.expect(t, http.StatusOK)
	if !strings.Contains(string(resp.Body), `"notes":[]`) {
		t.Fatalf("starred after deletes = %s", string(resp.Body))
	}
}

func TestChatSearchRoutes(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	sess := h.setupAdmin(t, client)
	sp := chatTestSpace(t, h, sess.Account.ID)
	ctx := context.Background()

	chatA := createChatForTest(t, h, client, "Search A")
	chatB := createChatForTest(t, h, client, "Search B")
	aUser, err := sp.Chat.AppendRow(ctx, chatA.ID, chat.RowInput{Role: "user", Text: "orion signal"})
	if err != nil {
		t.Fatalf("AppendRow aUser: %v", err)
	}
	if _, err := sp.Chat.AppendRow(ctx, chatA.ID, chat.RowInput{
		Role: "assistant", Author: "Bot", Text: "common bridge", Meta: chat.RowMeta{Phase: "reply"},
	}); err != nil {
		t.Fatalf("AppendRow aAssistant: %v", err)
	}
	if _, err := sp.Chat.AppendRow(ctx, chatB.ID, chat.RowInput{Role: "user", Text: "vega signal"}); err != nil {
		t.Fatalf("AppendRow bUser: %v", err)
	}
	if _, err := sp.Chat.AppendRow(ctx, chatB.ID, chat.RowInput{
		Role: "assistant", Author: "Bot", Text: "common bridge", Meta: chat.RowMeta{Phase: "reply"},
	}); err != nil {
		t.Fatalf("AppendRow bAssistant: %v", err)
	}

	beforeA := getChatState(t, h, client, chatA.ID, "")
	beforeB := getChatState(t, h, client, chatB.ID, "")

	// Chat-scoped search returns only rows from that chat with full ChatRow shape.
	resp := h.jsonReq(t, client, http.MethodGet, "/chats/"+chatA.ID+"/search?q="+url.QueryEscape("orion signal"), nil)
	resp.expect(t, http.StatusOK)
	var hits httpapi.ChatSearchResponse
	resp.decode(t, &hits)
	if len(hits.Hits) != 1 || hits.Hits[0].ChatID != chatA.ID ||
		hits.Hits[0].Row.ID != aUser.ID || hits.Hits[0].Row.Text != "orion signal" ||
		hits.Hits[0].Row.Role != "user" || hits.Hits[0].Row.Parent != "" ||
		hits.Hits[0].Row.TurnOrdinal != 0 || hits.Hits[0].Row.Position != 0 {
		t.Fatalf("chat A search hits = %+v", hits.Hits)
	}

	// Isolation: another chat's unique term does not match in chat A.
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+chatA.ID+"/search?q=vega", nil)
	resp.expect(t, http.StatusOK)
	if !strings.Contains(string(resp.Body), `"hits":[]`) {
		t.Fatalf("isolated search body = %s", string(resp.Body))
	}

	// Leading/trailing query whitespace is trimmed by the manager.
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+chatA.ID+"/search?q="+url.QueryEscape("  orion  "), nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &hits)
	if len(hits.Hits) != 1 || hits.Hits[0].ChatID != chatA.ID {
		t.Fatalf("trimmed query hits = %+v", hits.Hits)
	}

	// Common term appears once per chat in chat search and in profile search.
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+chatA.ID+"/search?q=common", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &hits)
	if len(hits.Hits) != 1 || hits.Hits[0].ChatID != chatA.ID || hits.Hits[0].Row.Role != "assistant" {
		t.Fatalf("chat A common hits = %+v", hits.Hits)
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/search?q=common", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &hits)
	if len(hits.Hits) != 2 {
		t.Fatalf("profile common hits = %+v", hits.Hits)
	}
	chatIDs := map[string]bool{}
	for _, hit := range hits.Hits {
		chatIDs[hit.ChatID] = true
		if hit.Row.Text != "common bridge" || hit.Row.Revision != 1 {
			t.Fatalf("profile hit row = %+v", hit.Row)
		}
	}
	if !chatIDs[chatA.ID] || !chatIDs[chatB.ID] {
		t.Fatalf("profile search chat ids = %v", chatIDs)
	}

	// Limit bounds results.
	resp = h.jsonReq(t, client, http.MethodGet, "/search?q=common&limit=1", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &hits)
	if len(hits.Hits) != 1 {
		t.Fatalf("limited profile hits = %d, want 1", len(hits.Hits))
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+chatA.ID+"/search?q=signal&limit=1", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &hits)
	if len(hits.Hits) != 1 {
		t.Fatalf("limited chat hits = %d, want 1", len(hits.Hits))
	}

	// Empty query browses newest first with a cursor.
	var first httpapi.ChatSearchResponse
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+chatA.ID+"/search?limit=1", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &first)
	if len(first.Hits) != 1 || first.Hits[0].Row.Text != "common bridge" || first.NextCursor == "" || first.Hits[0].Snippet != nil {
		t.Fatalf("browse page 1 = %+v", first)
	}
	var second httpapi.ChatSearchResponse
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+chatA.ID+"/search?q=%20&cursor="+url.QueryEscape(first.NextCursor), nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &second)
	if len(second.Hits) != 1 || second.Hits[0].Row.ID != aUser.ID || second.NextCursor != "" {
		t.Fatalf("browse page 2 = %+v", second)
	}

	// Search never mutates chat state.
	afterA := getChatState(t, h, client, chatA.ID, "")
	afterB := getChatState(t, h, client, chatB.ID, "")
	if !reflect.DeepEqual(beforeA, afterA) {
		t.Fatalf("search mutated chat A:\nbefore=%+v\nafter=%+v", beforeA, afterA)
	}
	if !reflect.DeepEqual(beforeB, afterB) {
		t.Fatalf("search mutated chat B:\nbefore=%+v\nafter=%+v", beforeB, afterB)
	}
}

func TestChatRowsOlderTurnsPagingDefaultAndClamp(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	sess := h.setupAdmin(t, client)
	sp := chatTestSpace(t, h, sess.Account.ID)
	ctx := context.Background()
	created := createChatForTest(t, h, client, "Older Turns Paging")
	for i := 0; i < 205; i++ {
		if _, err := sp.Chat.AppendRow(ctx, created.ID, chat.RowInput{
			Role: "assistant", Text: fmt.Sprintf("row %03d", i), Meta: chat.RowMeta{Phase: "reply"},
		}); err != nil {
			t.Fatalf("AppendRow %d: %v", i, err)
		}
	}
	getRows := func(query string) httpapi.ChatRowsResponse {
		t.Helper()
		resp := h.jsonReq(t, client, http.MethodGet, "/chats/"+created.ID+"/rows"+query, nil)
		resp.expect(t, http.StatusOK)
		var out httpapi.ChatRowsResponse
		resp.decode(t, &out)
		return out
	}

	// No explicit limit uses profile history.older_turns default (100).
	page := getRows("")
	if len(page.Rows) != 100 || !page.HasMore {
		t.Fatalf("default rows page = %d rows hasMore=%v, want 100/true", len(page.Rows), page.HasMore)
	}
	if page.Rows[len(page.Rows)-1].Text != "row 204" {
		t.Fatalf("default newest row = %q, want row 204", page.Rows[len(page.Rows)-1].Text)
	}

	// Sparse chat history.older_turns override changes the default limit.
	imageTestPatchChatSettings(t, h, client, created.ID, map[string]any{"history.older_turns": 3})
	page = getRows("")
	if len(page.Rows) != 3 || !page.HasMore {
		t.Fatalf("sparse override rows page = %d rows hasMore=%v, want 3/true", len(page.Rows), page.HasMore)
	}

	// Explicit limit wins over the sparse default.
	page = getRows("?limit=5")
	if len(page.Rows) != 5 || !page.HasMore {
		t.Fatalf("explicit limit page = %d rows hasMore=%v, want 5/true", len(page.Rows), page.HasMore)
	}

	// Explicit limit clamps to the 1..200 range.
	page = getRows("?limit=999")
	if len(page.Rows) != 200 || !page.HasMore {
		t.Fatalf("upper clamp page = %d rows hasMore=%v, want 200/true", len(page.Rows), page.HasMore)
	}
	page = getRows("?limit=0")
	if len(page.Rows) != 1 || !page.HasMore {
		t.Fatalf("lower clamp page = %d rows hasMore=%v, want 1/true", len(page.Rows), page.HasMore)
	}
}
