// HTTP route tests.
package httpapi_test

import (
	"net/http"
	"testing"
)

// TestPartyRoutes walks character creation + party roster CRUD.
func TestPartyRoutes(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)
	if res := doJSON(t, http.MethodPost, ts.URL+"/chats", `{"universe":"CYOA"}`); res.StatusCode != http.StatusCreated {
		t.Fatalf("create session: %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
	// A party persona must reference a real character sheet.
	res := doJSON(t, http.MethodPost, ts.URL+"/characters",
		`{"name":"Mira","description":{"content":"A wandering scout."}}`)
	if res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create character = %d", res.StatusCode)
	}
	charBody := decodeBody(t, res)
	res.Body.Close()
	charID := int64(charBody["id"].(float64))

	res = doJSON(t, http.MethodPost, ts.URL+"/chats/1/party", `{"persona":1,"config":{"mode":"mini"}}`)
	if res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("add party status = %d, want 201", res.StatusCode)
	}
	added := decodeBody(t, res)
	res.Body.Close()
	if int64(added["id"].(float64)) != 1 || int64(added["persona"].(float64)) != charID {
		t.Fatalf("added party = %v", added)
	}

	if res := doJSON(t, http.MethodPut, ts.URL+"/chats/1/party/1",
		`{"persona":1,"config":{"mode":"full","instructions":"Stay terse."}}`); res.StatusCode != http.StatusNoContent {
		res.Body.Close()
		t.Fatalf("put party status = %d, want 204", res.StatusCode)
	} else {
		res.Body.Close()
	}

	res = doJSON(t, http.MethodGet, ts.URL+"/chats/1/party", "")
	body := decodeBody(t, res)
	res.Body.Close()
	party, _ := body["party"].([]any)
	if len(party) != 2 { // row 0 (user) + row 1
		t.Fatalf("party = %d rows, want 2: %v", len(party), party)
	}

	// Unknown persona -> 400; row 0 (the user placeholder) is removable.
	if r := doJSON(t, http.MethodPost, ts.URL+"/chats/1/party", `{"persona":999}`); r.StatusCode != http.StatusBadRequest {
		r.Body.Close()
		t.Fatalf("unknown persona = %d, want 400", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodDelete, ts.URL+"/chats/1/party/0", ""); r.StatusCode != http.StatusNoContent {
		r.Body.Close()
		t.Fatalf("delete user row = %d, want 204", r.StatusCode)
	} else {
		r.Body.Close()
	}

	if res := doJSON(t, http.MethodDelete, ts.URL+"/chats/1/party/1", ""); res.StatusCode != http.StatusNoContent {
		res.Body.Close()
		t.Fatalf("delete party status = %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
	if res := doJSON(t, http.MethodDelete, ts.URL+"/chats/1/party/1", ""); res.StatusCode != http.StatusNotFound {
		res.Body.Close()
		t.Fatalf("delete missing party status = %d, want 404", res.StatusCode)
	} else {
		res.Body.Close()
	}
}
