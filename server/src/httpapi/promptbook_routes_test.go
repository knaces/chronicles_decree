// HTTP route tests.
package httpapi_test

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

// TestPromptbookRoutes pins the name-keyed CRUD surface.
func TestPromptbookRoutes(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	res := doJSON(t, http.MethodPut, ts.URL+"/promptbook/style",
		`{"text":"Write tersely.","note":"tone","placement":"post","scope":["user"]}`)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("put status = %d, want 200", res.StatusCode)
	}
	body := decodeBody(t, res)
	res.Body.Close()
	canonical := body["name"].(string)
	if !strings.HasPrefix(canonical, "7") || !strings.HasSuffix(canonical, "_style") || body["text"] != "Write tersely." {
		t.Fatalf("put body = %v", body)
	}
	if body["placement"] != "post" {
		t.Fatalf("placement = %v", body["placement"])
	}
	scope, _ := body["scope"].([]any)
	if len(scope) != 1 || scope[0] != "user" {
		t.Fatalf("scope = %v", body["scope"])
	}

	// List + get.
	res = doJSON(t, http.MethodGet, ts.URL+"/promptbook", "")
	list := decodeBody(t, res)
	res.Body.Close()
	entries, _ := list["entries"].([]any)
	if len(entries) != 1 {
		t.Fatalf("entries = %v", list["entries"])
	}
	res = doJSON(t, http.MethodGet, ts.URL+"/promptbook/"+canonical, "")
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("get status = %d", res.StatusCode)
	}
	res.Body.Close()

	// Missing entry -> 404.
	if r := doJSON(t, http.MethodGet, ts.URL+"/promptbook/nope", ""); r.StatusCode != http.StatusNotFound {
		r.Body.Close()
		t.Fatalf("missing get = %d, want 404", r.StatusCode)
	} else {
		r.Body.Close()
	}
	// Empty text -> 400; unknown field -> 400 (strict decode).
	if r := doJSON(t, http.MethodPut, ts.URL+"/promptbook/bad", `{"text":"   "}`); r.StatusCode != http.StatusBadRequest {
		r.Body.Close()
		t.Fatalf("empty text = %d, want 400", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodPut, ts.URL+"/promptbook/bad", `{"text":"x","placement":"middle"}`); r.StatusCode != http.StatusBadRequest {
		r.Body.Close()
		t.Fatalf("bad placement = %d, want 400", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodPut, ts.URL+"/promptbook/bad", `{"text":"x","scope":["camera"]}`); r.StatusCode != http.StatusBadRequest {
		r.Body.Close()
		t.Fatalf("bad scope = %d, want 400", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodPut, ts.URL+"/promptbook/bad", `{"text":"x","bogus":true}`); r.StatusCode != http.StatusBadRequest {
		r.Body.Close()
		t.Fatalf("unknown field = %d, want 400", r.StatusCode)
	} else {
		r.Body.Close()
	}

	// Delete, then delete again -> 404.
	if r := doJSON(t, http.MethodDelete, ts.URL+"/promptbook/"+canonical, ""); r.StatusCode != http.StatusNoContent {
		r.Body.Close()
		t.Fatalf("delete = %d, want 204", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodDelete, ts.URL+"/promptbook/"+canonical, ""); r.StatusCode != http.StatusNotFound {
		r.Body.Close()
		t.Fatalf("second delete = %d, want 404", r.StatusCode)
	} else {
		r.Body.Close()
	}
}

// TestPromptbookInContext pins end-to-end: user config ref -> static
// supplement block in GET /chats/{id}/context.
func TestPromptbookInContext(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	var entryName string
	if r := doJSON(t, http.MethodPut, ts.URL+"/promptbook/style",
		`{"text":"Write in terse prose."}`); r.StatusCode != http.StatusOK {
		r.Body.Close()
		t.Fatalf("put entry = %d", r.StatusCode)
	} else {
		saved := decodeBody(t, r)
		r.Body.Close()
		entryName, _ = saved["name"].(string)
	}
	if entryName == "" {
		t.Fatal("entry name missing from the PUT response")
	}
	if r := doJSON(t, http.MethodPost, ts.URL+"/chats", `{"universe":"CYOA"}`); r.StatusCode != http.StatusCreated {
		r.Body.Close()
		t.Fatalf("create chat = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodPut, ts.URL+"/user",
		`{"name":"Knace","config":{"promptbook":["style"]}}`); r.StatusCode != http.StatusOK {
		r.Body.Close()
		t.Fatalf("put user = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}

	res := doJSON(t, http.MethodGet, ts.URL+"/chats/1/context", "")
	var payload struct {
		Blocks []struct {
			Source string `json:"source"`
			Name   string `json:"name"`
			Text   string `json:"text"`
		} `json:"blocks"`
	}
	if err := json.NewDecoder(res.Body).Decode(&payload); err != nil {
		t.Fatalf("decode context: %v", err)
	}
	res.Body.Close()
	found := false
	for _, b := range payload.Blocks {
		if b.Source == "user-supplement" && b.Name == entryName {
			found = true
			if b.Text != "Write in terse prose." {
				t.Fatalf("supplement text = %q", b.Text)
			}
		}
	}
	if !found {
		t.Fatalf("user-supplement block missing: %+v", payload.Blocks)
	}
}
