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
	}
	if err := json.NewDecoder(res.Body).Decode(&put); err != nil {
		t.Fatalf("decode put: %v", err)
	}
	res.Body.Close()
	if len(put.Entries) != 3 {
		t.Fatalf("entries = %d", len(put.Entries))
	}
	if put.Entries[0].Name != "scene" {
		t.Fatalf("name not trimmed: %+v", put.Entries[0])
	}
	if put.Entries[0].Section != "volatile" {
		t.Fatalf("default section = %q", put.Entries[0].Section)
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
