// HTTP route tests.
package httpapi_test

import (
	"net/http"
	"testing"
)

// TestQuickReplyRoutes pins the name-keyed CRUD surface and reorder.
func TestQuickReplyRoutes(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	res := doJSON(t, http.MethodPut, ts.URL+"/quickreplies/Greet",
		`{"text":"Hello {{user}}.","shortcut":"hi","category":"social"}`)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("put = %d, want 200", res.StatusCode)
	}
	body := decodeBody(t, res)
	res.Body.Close()
	if body["name"] != "Greet" || body["shortcut"] != "/hi" || body["category"] != "social" {
		t.Fatalf("put body = %v", body)
	}
	// Auto-prefixed and listable.
	if r := doJSON(t, http.MethodPut, ts.URL+"/quickreplies/OOC",
		`{"text":"(OOC)","shortcut":"ooc"}`); r.StatusCode != http.StatusOK {
		r.Body.Close()
		t.Fatalf("second put = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}

	res = doJSON(t, http.MethodGet, ts.URL+"/quickreplies", "")
	list := decodeBody(t, res)
	res.Body.Close()
	entries, _ := list["quick_replies"].([]any)
	if len(entries) != 2 {
		t.Fatalf("quick_replies = %v", list["quick_replies"])
	}
	if entries[0].(map[string]any)["name"] != "Greet" {
		t.Fatalf("order = %v", entries)
	}

	if r := doJSON(t, http.MethodGet, ts.URL+"/quickreplies/Greet", ""); r.StatusCode != http.StatusOK {
		r.Body.Close()
		t.Fatalf("get = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodGet, ts.URL+"/quickreplies/missing", ""); r.StatusCode != http.StatusNotFound {
		r.Body.Close()
		t.Fatalf("missing get = %d, want 404", r.StatusCode)
	} else {
		r.Body.Close()
	}

	// Validation: empty text, unknown field, reserved shortcut.
	for _, tc := range []struct{ body string }{
		{`{"text":"   "}`},
		{`{"text":"x","bogus":true}`},
		{`{"text":"x","shortcut":"image"}`},
	} {
		res := doJSON(t, http.MethodPut, ts.URL+"/quickreplies/bad", tc.body)
		if res.StatusCode != http.StatusBadRequest {
			res.Body.Close()
			t.Fatalf("bad body %s = %d, want 400", tc.body, res.StatusCode)
		}
		res.Body.Close()
	}
	// A duplicate shortcut is a conflict, not a validation error.
	if r := doJSON(t, http.MethodPut, ts.URL+"/quickreplies/bad",
		`{"text":"x","shortcut":"/hi"}`); r.StatusCode != http.StatusConflict {
		r.Body.Close()
		t.Fatalf("duplicate shortcut = %d, want 409", r.StatusCode)
	} else {
		r.Body.Close()
	}

	res = doJSON(t, http.MethodPost, ts.URL+"/quickreplies/reorder", `{"names":["OOC","Greet"]}`)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("reorder = %d", res.StatusCode)
	}
	reordered := decodeBody(t, res)["quick_replies"].([]any)
	res.Body.Close()
	if reordered[0].(map[string]any)["name"] != "OOC" {
		t.Fatalf("reordered = %v", reordered)
	}

	if r := doJSON(t, http.MethodDelete, ts.URL+"/quickreplies/Greet", ""); r.StatusCode != http.StatusNoContent {
		r.Body.Close()
		t.Fatalf("delete = %d, want 204", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodDelete, ts.URL+"/quickreplies/Greet", ""); r.StatusCode != http.StatusNotFound {
		r.Body.Close()
		t.Fatalf("second delete = %d, want 404", r.StatusCode)
	} else {
		r.Body.Close()
	}
}
