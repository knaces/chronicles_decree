package httpapi_test

import (
	"encoding/json"
	"net/http"
	"testing"
)

// TestStateRoutes pins the chat state-note surface: replace, list, and
// the chat-level toggle via PATCH.
func TestStateRoutes(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	if res := doJSON(t, http.MethodPost, ts.URL+"/chats", `{"universe":"CYOA"}`); res.StatusCode != http.StatusCreated {
		t.Fatalf("create chat: %d", res.StatusCode)
	} else {
		res.Body.Close()
	}

	body := `{"entries":[
		{"name":" scene ","text":"Rain over the harbor.","order":2},
		{"name":"inventory","text":"Torch, rope.","section":"static","order":1},
		{"name":"disabled","text":"hidden","enabled":false}
	]}`
	res := doJSON(t, http.MethodPut, ts.URL+"/chats/1/state", body)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("put state: %d", res.StatusCode)
	}
	var put struct {
		Entries []struct {
			Name    string `json:"name"`
			Section string `json:"section"`
		} `json:"entries"`
		Enabled  bool `json:"enabled"`
		DBAction bool `json:"db_action"`
	}
	if err := json.NewDecoder(res.Body).Decode(&put); err != nil {
		t.Fatalf("decode put: %v", err)
	}
	res.Body.Close()
	if len(put.Entries) != 3 {
		t.Fatalf("entries = %d", len(put.Entries))
	}
	// The PUT response is the same shape as GET (stored order + toggles).
	if !put.Enabled || put.DBAction {
		t.Fatalf("put toggles = enabled:%v db:%v", put.Enabled, put.DBAction)
	}
	scene := false
	for _, entry := range put.Entries {
		if entry.Name == "scene" {
			scene = true
			if entry.Section != "volatile" {
				t.Fatalf("default section = %q", entry.Section)
			}
		}
	}
	if !scene {
		t.Fatalf("scene note missing or untrimmed: %+v", put.Entries)
	}

	res = doJSON(t, http.MethodGet, ts.URL+"/chats/1/state", "")
	if res.StatusCode != http.StatusOK {
		t.Fatalf("get state: %d", res.StatusCode)
	}
	var got struct {
		Entries []map[string]any `json:"entries"`
		Enabled bool             `json:"enabled"`
	}
	if err := json.NewDecoder(res.Body).Decode(&got); err != nil {
		t.Fatalf("decode get: %v", err)
	}
	res.Body.Close()
	if len(got.Entries) != 3 || !got.Enabled {
		t.Fatalf("get state = %+v", got)
	}

	// Invalid entries are 400 validation errors.
	if res := doJSON(t, http.MethodPut, ts.URL+"/chats/1/state",
		`{"entries":[{"name":"","text":"x"}]}`); res.StatusCode != http.StatusBadRequest {
		t.Fatalf("empty name status = %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
	if res := doJSON(t, http.MethodPut, ts.URL+"/chats/1/state",
		`{"entries":[{"name":"a","text":"x"},{"name":"a","text":"y"}]}`); res.StatusCode != http.StatusBadRequest {
		t.Fatalf("duplicate name status = %d", res.StatusCode)
	} else {
		res.Body.Close()
	}

	// Per-row writes: POST upserts, PUT/{name} updates, DELETE/{name}
	// removes. Every response returns the whole list.
	res = doJSON(t, http.MethodPost, ts.URL+"/chats/1/state",
		`{"name":"mood","text":"Wary.","writable":true}`)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("post state entry: %d", res.StatusCode)
	}
	res.Body.Close()
	res = doJSON(t, http.MethodPut, ts.URL+"/chats/1/state/inventory",
		`{"text":"Torch, rope, lantern."}`)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("put state entry: %d", res.StatusCode)
	}
	res.Body.Close()
	res = doJSON(t, http.MethodDelete, ts.URL+"/chats/1/state/disabled", "")
	if res.StatusCode != http.StatusOK {
		t.Fatalf("delete state entry: %d", res.StatusCode)
	}
	res.Body.Close()

	res = doJSON(t, http.MethodGet, ts.URL+"/chats/1/state", "")
	if res.StatusCode != http.StatusOK {
		t.Fatalf("get state after rows: %d", res.StatusCode)
	}
	var rows struct {
		Entries []struct {
			Name     string `json:"name"`
			Text     string `json:"text"`
			Writable bool   `json:"writable"`
		} `json:"entries"`
	}
	if err := json.NewDecoder(res.Body).Decode(&rows); err != nil {
		t.Fatalf("decode rows: %v", err)
	}
	res.Body.Close()
	if len(rows.Entries) != 3 {
		t.Fatalf("rows after per-entry writes = %+v", rows.Entries)
	}
	byName := map[string]string{}
	for _, entry := range rows.Entries {
		byName[entry.Name] = entry.Text
	}
	if byName["inventory"] != "Torch, rope, lantern." || byName["mood"] != "Wary." {
		t.Fatalf("per-entry writes = %+v", rows.Entries)
	}
	if _, ok := byName["disabled"]; ok {
		t.Fatalf("deleted entry still present: %+v", rows.Entries)
	}

	// Chat-level toggle rides on PATCH /chats/{id}.
	res = doJSON(t, http.MethodPatch, ts.URL+"/chats/1", `{"state":false}`)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("patch state toggle: %d", res.StatusCode)
	}
	var info struct {
		StateEnabled bool `json:"state_enabled"`
	}
	if err := json.NewDecoder(res.Body).Decode(&info); err != nil {
		t.Fatalf("decode patch: %v", err)
	}
	res.Body.Close()
	if info.StateEnabled {
		t.Fatal("state_enabled should be false after toggle")
	}
}
