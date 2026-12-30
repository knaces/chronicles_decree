package httpapi_test

import (
	"encoding/json"
	"net/http"
	"reflect"
	"strings"
	"testing"

	"chronicles-decree/server/internal/httpapi"
)

func TestPartyRouteRegistrationMetadata(t *testing.T) {
	noReq := reflect.TypeOf(httpapi.NoRequest{})
	type want struct {
		method, path string
		req, res     reflect.Type
	}
	wants := []want{
		{http.MethodGet, "/chats/{id}/party", noReq, reflect.TypeOf(httpapi.PartyResponse{})},
		{http.MethodPut, "/chats/{id}/party", reflect.TypeOf(httpapi.PartyPutRequest{}), reflect.TypeOf(httpapi.PartyResponse{})},
		{http.MethodPost, "/chats/{id}/party/members/{memberID}/rename", reflect.TypeOf(httpapi.PartyRenameRequest{}), reflect.TypeOf(httpapi.PartyResponse{})},
		{http.MethodPost, "/chats/{id}/party/next", reflect.TypeOf(httpapi.PartyNextRequest{}), reflect.TypeOf(httpapi.PartyNextResponse{})},
	}

	baseReg := httpapi.NewRegistry()
	httpapi.RegisterRoutes(baseReg, httpapi.Deps{Modules: []httpapi.RouteModule{}})
	baseCount := len(baseReg.Routes())
	httpapi.RegisterPartyRoutes(baseReg, httpapi.Deps{})
	if got := len(baseReg.Routes()) - baseCount; got != len(wants) {
		t.Fatalf("party routes = %d, want %d", got, len(wants))
	}
	standalone := map[string]httpapi.Route{}
	for _, rt := range baseReg.Routes()[baseCount:] {
		standalone[rt.Method+" "+rt.Path] = rt
	}
	for _, w := range wants {
		key := w.method + " " + w.path
		rt, ok := standalone[key]
		if !ok {
			t.Fatalf("standalone missing party route %s", key)
		}
		if rt.Access != httpapi.AccessSession || rt.Summary == "" {
			t.Fatalf("%s metadata = %+v, want session access and summary", key, rt)
		}
		if rt.Request != w.req || rt.Response != w.res {
			t.Fatalf("%s types = %v -> %v, want %v -> %v", key, rt.Request, rt.Response, w.req, w.res)
		}
	}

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
			t.Fatalf("default route set missing party route %s", key)
		}
		if rt.Access != httpapi.AccessSession || rt.Summary == "" || rt.Request != w.req || rt.Response != w.res {
			t.Fatalf("default route %s metadata = %+v, want types %v -> %v", key, rt, w.req, w.res)
		}
	}
}

func TestPartyRoutesRoundtripAndEnvelopes(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)

	resp := h.jsonReq(t, client, http.MethodGet, "/chats/missing/party", nil)
	resp.expect(t, http.StatusNotFound)

	resp = h.jsonReq(t, client, http.MethodPost, "/chats", map[string]any{"name": "Party Chat"})
	resp.expect(t, http.StatusOK)
	var created httpapi.ChatResponse
	resp.decode(t, &created)
	chatID := created.Chat.ID
	basePath := "/chats/" + chatID + "/party"

	resp = h.jsonReq(t, client, http.MethodGet, basePath, nil)
	resp.expect(t, http.StatusOK)
	var got httpapi.PartyResponse
	resp.decode(t, &got)
	if got.Party.User.Name != "" || got.Party.User.CharacterID != "" ||
		got.Party.Order != "roster" || got.Party.ResponseMode != "parallel" ||
		got.Party.UniverseReaction != "off" || got.Party.Revision != 1 ||
		got.Party.CreatedAt <= 0 || got.Party.UpdatedAt != got.Party.CreatedAt {
		t.Fatalf("default party = %+v", got.Party)
	}
	if len(got.Party.Members) != 0 {
		t.Fatalf("default members = %+v, want empty", got.Party.Members)
	}
	if got.Party.Members == nil {
		t.Fatal("default members = null, want []")
	}

	// Strict decode rejects unknown fields before any mutation.
	resp = h.jsonReq(t, client, http.MethodPut, basePath, map[string]any{
		"expected_revision": 1,
		"user":              map[string]any{"name": "Knace", "character_id": ""},
		"members":           []any{},
		"order":             "roster",
		"response_mode":     "parallel",
		"universe_reaction": "off",
		"unknown_field":     true,
	})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" || !strings.Contains(e.Detail, "unknown field") {
		t.Fatalf("unknown field error = %+v body=%s", e, string(resp.Body))
	}

	// Invalid enum values and member trigger/toggle/override shapes reject with
	// validation and do not mutate.
	for _, body := range []map[string]any{
		{"expected_revision": 1, "user": map[string]any{}, "members": []any{}, "order": "bogus", "response_mode": "parallel", "universe_reaction": "off"},
		{"expected_revision": 1, "user": map[string]any{}, "members": []any{}, "order": "roster", "response_mode": "bogus", "universe_reaction": "off"},
		{"expected_revision": 1, "user": map[string]any{}, "members": []any{}, "order": "roster", "response_mode": "parallel", "universe_reaction": "bogus"},
		{"expected_revision": 1, "user": map[string]any{}, "members": []any{map[string]any{"id": "", "name": "Bad", "trigger_mode": "normal", "triggers": []string{"turn:universe:0"}}}, "order": "roster", "response_mode": "parallel", "universe_reaction": "off"},
		{"expected_revision": 1, "user": map[string]any{}, "members": []any{map[string]any{"id": "", "name": "Bad", "trigger_mode": "normal", "toggles": map[string]bool{"a": false}, "triggers": []string{"toggle:ghost"}}}, "order": "roster", "response_mode": "parallel", "universe_reaction": "off"},
		{"expected_revision": 1, "user": map[string]any{}, "members": []any{map[string]any{"id": "", "name": "Bad", "trigger_mode": "normal", "overrides": map[string]any{"instruction_append": 4}}}, "order": "roster", "response_mode": "parallel", "universe_reaction": "off"},
		{"expected_revision": 1, "user": map[string]any{}, "members": []any{map[string]any{"id": "", "name": "Bad", "trigger_mode": "normal", "toggles": map[string]bool{"a": false}, "toggle_state": map[string]any{" a ": true, "a": false}}}, "order": "roster", "response_mode": "parallel", "universe_reaction": "off"},
	} {
		resp = h.jsonReq(t, client, http.MethodPut, basePath, body)
		resp.expect(t, http.StatusBadRequest)
		if e := resp.errorBody(t); e.Code != "validation" {
			t.Fatalf("invalid enum body=%v code=%q", body, e.Code)
		}
	}

	// PUT adds two members with allocated decimal ids.
	resp = h.jsonReq(t, client, http.MethodPut, basePath, map[string]any{
		"expected_revision": 1,
		"user":              map[string]any{"name": "Knace", "character_id": ""},
		"members": []any{
			map[string]any{
				"id": "", "name": "Mira", "character_id": "",
				"trigger_mode": "sticky", "triggers": []string{"keyword:mira"},
				"toggles": map[string]bool{"focus": true}, "toggle_state": map[string]any{},
				"overrides": map[string]any{},
			},
			map[string]any{
				"id": "", "name": "Jax", "character_id": "",
				"enabled": true, "present": true,
				"triggers": []string{"always"}, "toggles": map[string]bool{},
				"toggle_state": map[string]any{}, "overrides": map[string]any{},
			},
		},
		"order":             "roster",
		"response_mode":     "grouped",
		"universe_reaction": "user",
	})
	resp.expect(t, http.StatusOK)
	var put httpapi.PartyResponse
	resp.decode(t, &put)
	if put.Party.Revision != 2 || put.Party.User.Name != "Knace" || len(put.Party.Members) != 2 {
		t.Fatalf("put party = %+v", put.Party)
	}
	if put.Party.Members[0].ID != "1" || put.Party.Members[1].ID != "2" ||
		put.Party.Members[0].Name != "Mira" || put.Party.Members[1].Name != "Jax" ||
		put.Party.Members[0].TriggerMode != "sticky" || !put.Party.Members[0].Enabled {
		t.Fatalf("put members = %+v", put.Party.Members)
	}
	if put.Party.Members[0].Triggers[0] != "keyword:mira" || !put.Party.Members[0].Toggles["focus"] {
		t.Fatalf("put member config = %+v", put.Party.Members[0])
	}

	// Stale revision conflicts with current party in the envelope.
	resp = h.jsonReq(t, client, http.MethodPut, basePath, map[string]any{
		"expected_revision": 1,
		"user":              map[string]any{"name": "Knace"},
		"members":           []any{},
		"order":             "roster",
		"response_mode":     "parallel",
		"universe_reaction": "off",
	})
	resp.expect(t, http.StatusConflict)
	e := resp.errorBody(t)
	if e.Code != "conflict" || len(e.Current) == 0 {
		t.Fatalf("conflict envelope = %+v body=%s", e, string(resp.Body))
	}
	var current httpapi.Party
	if err := json.Unmarshal(e.Current, &current); err != nil {
		t.Fatalf("decode conflict current: %v (%s)", err, string(e.Current))
	}
	if current.Revision != 2 || len(current.Members) != 2 || current.Members[0].ID != "1" {
		t.Fatalf("conflict current = %+v", current)
	}

	// Update existing member preserving omitted flow state, drop id "2", and
	// allocate a new non-recycling id "3".
	resp = h.jsonReq(t, client, http.MethodPut, basePath, map[string]any{
		"expected_revision": 2,
		"user":              map[string]any{"name": "Knace"},
		"members": []any{
			map[string]any{
				"id": "1", "name": "Mira Prime", "trigger_mode": "sticky",
			},
			map[string]any{
				"id": "", "name": "Newcomer", "trigger_mode": "normal",
			},
		},
		"fallback":          "longest_waiting",
		"order":             "random",
		"response_mode":     "sequential",
		"universe_reaction": "individual",
	})
	resp.expect(t, http.StatusOK)
	resp.decode(t, &put)
	if put.Party.Revision != 3 || len(put.Party.Members) != 2 {
		t.Fatalf("update party = %+v", put.Party)
	}
	if put.Party.Members[0].ID != "1" || put.Party.Members[0].Name != "Mira" || // only a rename changes it
		put.Party.Members[0].Revision != 2 {
		t.Fatalf("updated member = %+v", put.Party.Members[0])
	}
	if put.Party.Members[0].Triggers[0] != "keyword:mira" || !put.Party.Members[0].Toggles["focus"] {
		t.Fatalf("omitted config not preserved: %+v", put.Party.Members[0])
	}
	if put.Party.Members[1].ID != "3" || put.Party.Members[1].Name != "Newcomer" {
		t.Fatalf("new member = %+v", put.Party.Members[1])
	}

	// A rename needs the current revision and gives a new one.
	rename := func(revision int64) *apiResponse {
		return h.jsonReq(t, client, http.MethodPost, basePath+"/members/1/rename", map[string]any{
			"expected_revision": revision, "name": "Mira Prime", "tell": true,
		})
	}
	rename(2).expect(t, http.StatusConflict)
	resp = rename(3)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &put)
	if put.Party.Revision != 4 || put.Party.Members[0].Name != "Mira Prime" {
		t.Fatalf("renamed = %+v", put.Party)
	}

	// Member id "9" was never given out.
	resp = h.jsonReq(t, client, http.MethodPut, basePath, map[string]any{
		"expected_revision": 4,
		"user":              map[string]any{"name": "Knace"},
		"members": []any{
			map[string]any{"id": "9", "name": "Ghost", "trigger_mode": "normal"},
		},
		"order":             "roster",
		"response_mode":     "parallel",
		"universe_reaction": "off",
	})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("unknown id code = %q, want validation", e.Code)
	}

	// GET returns the committed roundtrip state.
	resp = h.jsonReq(t, client, http.MethodGet, basePath, nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &got)
	if got.Party.Revision != 4 || got.Party.Order != "random" || got.Party.Fallback != "longest_waiting" ||
		got.Party.ResponseMode != "sequential" || got.Party.UniverseReaction != "individual" ||
		len(got.Party.Members) != 2 || got.Party.Members[1].ID != "3" {
		t.Fatalf("get roundtrip = %+v", got.Party)
	}
}
