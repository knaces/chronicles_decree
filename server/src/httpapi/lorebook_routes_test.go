// HTTP route tests.
package httpapi_test

import (
	"net/http"
	"testing"
)

// TestLorebookRoutes walks the split route surface: /lorebooks lists,
// /lorebook manages whole books, /lorebook/entry manages single entries.
func TestLorebookRoutes(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)
	if res := doJSON(t, http.MethodPost, ts.URL+"/chats", `{"universe":"CYOA"}`); res.StatusCode != http.StatusCreated {
		t.Fatalf("create session: %d", res.StatusCode)
	} else {
		res.Body.Close()
	}

	spec := `{"description":"The gate is sealed.","match":{"keyword":{"list":["gate"]}}}`
	for _, tc := range []struct {
		query string
		name  string
	}{
		{"scope=chat&chat=1", "tavern"},
		{"scope=universe&lorebook=CYOA", "realm"},
		{"scope=user&lorebook=User", "notebook"},
	} {
		res := doJSON(t, http.MethodPost,
			ts.URL+"/lorebook/entry?"+tc.query+"&entry="+tc.name, spec)
		if res.StatusCode != http.StatusCreated {
			res.Body.Close()
			t.Fatalf("create %s entry status = %d, want 201", tc.query, res.StatusCode)
		}
		res.Body.Close()
	}

	// Duplicate create -> 409; update missing -> 404.
	if res := doJSON(t, http.MethodPost, ts.URL+"/lorebook/entry?scope=chat&chat=1&entry=tavern", spec); res.StatusCode != http.StatusConflict {
		res.Body.Close()
		t.Fatalf("duplicate create = %d, want 409", res.StatusCode)
	} else {
		res.Body.Close()
	}
	if res := doJSON(t, http.MethodPut, ts.URL+"/lorebook/entry?scope=chat&chat=1&entry=missing", spec); res.StatusCode != http.StatusNotFound {
		res.Body.Close()
		t.Fatalf("update missing = %d, want 404", res.StatusCode)
	} else {
		res.Body.Close()
	}
	if res := doJSON(t, http.MethodPost, ts.URL+"/lorebook/entry?scope=bogus&lorebook=1&entry=x", spec); res.StatusCode != http.StatusBadRequest {
		res.Body.Close()
		t.Fatalf("bad scope = %d, want 400", res.StatusCode)
	} else {
		res.Body.Close()
	}

	// Each route does one job: misplaced/missing args are 400s.
	for _, tc := range []struct{ method, path string }{
		{http.MethodGet, "/lorebooks?scope=chat&chat=1&entry=x"},
		{http.MethodGet, "/lorebook?scope=chat&chat=1&entry=x"},
		{http.MethodPost, "/lorebook?scope=chat&chat=1&entry=x"},
		{http.MethodGet, "/lorebook/entry?scope=chat&chat=1"},
		{http.MethodPut, "/lorebook/entry?scope=chat&chat=1"},
	} {
		res := doJSON(t, tc.method, ts.URL+tc.path, "{}")
		if res.StatusCode != http.StatusBadRequest {
			res.Body.Close()
			t.Fatalf("%s %s = %d, want 400", tc.method, tc.path, res.StatusCode)
		}
		res.Body.Close()
	}

	// Book list defaults to summaries; entries/complete add data.
	res := doJSON(t, http.MethodGet, ts.URL+"/lorebooks", "")
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("list books = %d", res.StatusCode)
	}
	list := decodeBody(t, res)
	books, _ := list["books"].([]any)
	if len(books) != 3 {
		t.Fatalf("books = %d, want 3 (%+v)", len(books), books)
	}
	for i, want := range []string{"user", "universe", "chat"} {
		book := books[i].(map[string]any)
		if book["type"] != want || book["count"].(float64) != 1 {
			t.Fatalf("book %d = %+v", i, book)
		}
		if _, ok := book["entries"]; ok {
			t.Fatalf("default books should omit entries: %+v", book)
		}
	}

	resNames := doJSON(t, http.MethodGet, ts.URL+"/lorebooks?return=entries", "")
	namesBody := decodeBody(t, resNames)
	resNames.Body.Close()
	namedBooks, _ := namesBody["books"].([]any)
	if entries, _ := namedBooks[0].(map[string]any)["entries"].([]any); len(entries) != 1 {
		t.Fatalf("return=entries = %+v", namedBooks[0])
	}

	resComplete := doJSON(t, http.MethodGet, ts.URL+"/lorebooks?return=complete&scope=chat&chat=1", "")
	completeBody := decodeBody(t, resComplete)
	resComplete.Body.Close()
	completeBooks, _ := completeBody["books"].([]any)
	completeEntries, _ := completeBooks[0].(map[string]any)["entries"].(map[string]any)
	if len(completeEntries) != 1 || completeEntries["tavern"] == nil {
		t.Fatalf("return=complete = %+v", completeBooks[0])
	}
	if spec, _ := completeEntries["tavern"].(map[string]any); spec["description"] != "The gate is sealed." {
		t.Fatalf("complete entry spec = %+v", completeEntries["tavern"])
	}
	if r := doJSON(t, http.MethodGet, ts.URL+"/lorebooks?return=bogus", ""); r.StatusCode != http.StatusBadRequest {
		r.Body.Close()
		t.Fatalf("invalid return = %d, want 400", r.StatusCode)
	} else {
		r.Body.Close()
	}

	// Chat attachments: chat + universe only until a user book is attached.
	chatBooks := doJSON(t, http.MethodGet, ts.URL+"/lorebooks?chat=1&return=entries", "")
	chatBody := decodeBody(t, chatBooks)
	chatBooks.Body.Close()
	if got, _ := chatBody["books"].([]any); len(got) != 2 {
		t.Fatalf("chat books without attachments = %+v", chatBody["books"])
	}
	if r := doJSON(t, http.MethodPatch, ts.URL+"/chats/1", `{"lorebook_refs":["User"]}`); r.StatusCode != http.StatusOK {
		r.Body.Close()
		t.Fatalf("attach user book = %d, want 200", r.StatusCode)
	} else {
		info := decodeBody(t, r)
		r.Body.Close()
		refs, _ := info["lorebook_refs"].([]any)
		if len(refs) != 1 || refs[0] != "User" {
			t.Fatalf("lorebook_refs = %+v", info["lorebook_refs"])
		}
	}
	attached := doJSON(t, http.MethodGet, ts.URL+"/lorebooks?chat=1&return=entries", "")
	attachedBody := decodeBody(t, attached)
	attached.Body.Close()
	if got, _ := attachedBody["books"].([]any); len(got) != 3 {
		t.Fatalf("chat books with attachment = %+v", attachedBody["books"])
	}
	if r := doJSON(t, http.MethodPatch, ts.URL+"/chats/1", `{"lorebook_refs":[]}`); r.StatusCode != http.StatusOK {
		r.Body.Close()
		t.Fatalf("clear attachments = %d, want 200", r.StatusCode)
	} else {
		r.Body.Close()
	}

	// Whole-book detail returns the entry map.
	resBook := doJSON(t, http.MethodGet, ts.URL+"/lorebook?scope=chat&chat=1", "")
	defer resBook.Body.Close()
	book := decodeBody(t, resBook)
	entries, _ := book["entries"].(map[string]any)
	if len(entries) != 1 || entries["tavern"] == nil {
		t.Fatalf("chat book = %+v", book)
	}

	// Bulk create conflicts while the book has entries.
	if r := doJSON(t, http.MethodPost, ts.URL+"/lorebook?scope=chat&chat=1", `{"entries":{}}`); r.StatusCode != http.StatusConflict {
		r.Body.Close()
		t.Fatalf("bulk create existing = %d, want 409", r.StatusCode)
	} else {
		r.Body.Close()
	}
	// Bulk replace.
	if r := doJSON(t, http.MethodPut, ts.URL+"/lorebook?scope=chat&chat=1",
		`{"entries":{"only":{"description":"Only.","match":{"keyword":{"list":[]}}}}}`); r.StatusCode != http.StatusOK {
		r.Body.Close()
		t.Fatalf("bulk put = %d, want 200", r.StatusCode)
	} else {
		r.Body.Close()
	}
	resAfter := doJSON(t, http.MethodGet, ts.URL+"/lorebook?scope=chat&chat=1", "")
	after := decodeBody(t, resAfter)
	resAfter.Body.Close()
	afterEntries, _ := after["entries"].(map[string]any)
	if len(afterEntries) != 1 || afterEntries["only"] == nil {
		t.Fatalf("bulk replacement = %+v", after)
	}
	// Bulk delete clears the book.
	if r := doJSON(t, http.MethodDelete, ts.URL+"/lorebook?scope=chat&chat=1", ""); r.StatusCode != http.StatusNoContent {
		r.Body.Close()
		t.Fatalf("bulk delete = %d, want 204", r.StatusCode)
	} else {
		r.Body.Close()
	}
	resEmpty := doJSON(t, http.MethodGet, ts.URL+"/lorebook?scope=chat&chat=1", "")
	empty := decodeBody(t, resEmpty)
	resEmpty.Body.Close()
	if entries, _ := empty["entries"].(map[string]any); len(entries) != 0 {
		t.Fatalf("book after delete = %+v", empty)
	}

	// Entry get/delete.
	resEntry := doJSON(t, http.MethodGet, ts.URL+"/lorebook/entry?scope=user&lorebook=User&entry=notebook", "")
	if resEntry.StatusCode != http.StatusOK {
		resEntry.Body.Close()
		t.Fatalf("get entry = %d", resEntry.StatusCode)
	}
	resEntry.Body.Close()
	if r := doJSON(t, http.MethodDelete, ts.URL+"/lorebook/entry?scope=user&lorebook=User&entry=notebook", ""); r.StatusCode != http.StatusNoContent {
		r.Body.Close()
		t.Fatalf("delete entry = %d, want 204", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodGet, ts.URL+"/lorebook/entry?scope=user&lorebook=User&entry=notebook", ""); r.StatusCode != http.StatusNotFound {
		r.Body.Close()
		t.Fatalf("get deleted entry = %d, want 404", r.StatusCode)
	} else {
		r.Body.Close()
	}
}
