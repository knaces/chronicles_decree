// HTTP route tests.
package httpapi_test

import (
	"net/http"
	"strconv"
	"testing"
)

// TestCharacterRoutes pins character CRUD + universe card import.
func TestCharacterRoutes(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	res := doJSON(t, http.MethodPost, ts.URL+"/characters",
		`{"name":"Mira","description":{"content":"A wandering scout."},"tags":["npc"]}`)
	if res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create = %d, want 201", res.StatusCode)
	}
	created := decodeBody(t, res)
	res.Body.Close()
	id := int64(created["id"].(float64))

	res = doJSON(t, http.MethodGet, ts.URL+"/characters", "")
	list := decodeBody(t, res)
	res.Body.Close()
	chars, _ := list["characters"].([]any)
	if len(chars) != 1 {
		t.Fatalf("characters = %v", list["characters"])
	}

	if r := doJSON(t, http.MethodGet, ts.URL+"/characters/"+strconv.FormatInt(id, 10), ""); r.StatusCode != http.StatusOK {
		r.Body.Close()
		t.Fatalf("get = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}

	// Duplicate name -> 409.
	if r := doJSON(t, http.MethodPost, ts.URL+"/characters", `{"name":"Mira"}`); r.StatusCode != http.StatusConflict {
		r.Body.Close()
		t.Fatalf("duplicate name = %d, want 409", r.StatusCode)
	} else {
		r.Body.Close()
	}
	// Missing name -> 400; strict decode -> 400.
	if r := doJSON(t, http.MethodPost, ts.URL+"/characters", `{"description":{"content":"x"}}`); r.StatusCode != http.StatusBadRequest {
		r.Body.Close()
		t.Fatalf("missing name = %d, want 400", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodPost, ts.URL+"/characters", `{"name":"X","bogus":true}`); r.StatusCode != http.StatusBadRequest {
		r.Body.Close()
		t.Fatalf("unknown field = %d, want 400", r.StatusCode)
	} else {
		r.Body.Close()
	}

	// Rename via PATCH.
	res = doJSON(t, http.MethodPatch, ts.URL+"/characters/"+strconv.FormatInt(id, 10),
		`{"name":"Mira Two","description":{"content":"Edited."}}`)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("patch = %d", res.StatusCode)
	}
	patched := decodeBody(t, res)
	res.Body.Close()
	if patched["name"] != testCode+"_Mira Two" {
		t.Fatalf("patched = %v", patched)
	}

	// Import a universe card (idempotent), then missing card -> 404.
	res = doJSON(t, http.MethodPost, ts.URL+"/characters/import",
		`{"universe":"CYOA","key":"knight"}`)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("import = %d", res.StatusCode)
	}
	imported := decodeBody(t, res)
	res.Body.Close()
	if imported["name"] != testCode+"_Knight" || imported["source"] != "universe:CYOA" {
		t.Fatalf("imported = %v", imported)
	}
	importID := int64(imported["id"].(float64))
	res = doJSON(t, http.MethodPost, ts.URL+"/characters/import",
		`{"universe":"CYOA","key":"knight"}`)
	reimported := decodeBody(t, res)
	res.Body.Close()
	if int64(reimported["id"].(float64)) != importID {
		t.Fatalf("re-import id = %v, want %d", reimported["id"], importID)
	}
	if r := doJSON(t, http.MethodPost, ts.URL+"/characters/import",
		`{"universe":"CYOA","key":"missing"}`); r.StatusCode != http.StatusNotFound {
		r.Body.Close()
		t.Fatalf("missing card = %d, want 404", r.StatusCode)
	} else {
		r.Body.Close()
	}

	// Delete.
	if r := doJSON(t, http.MethodDelete, ts.URL+"/characters/"+strconv.FormatInt(id, 10), ""); r.StatusCode != http.StatusNoContent {
		r.Body.Close()
		t.Fatalf("delete = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodGet, ts.URL+"/characters/"+strconv.FormatInt(id, 10), ""); r.StatusCode != http.StatusNotFound {
		r.Body.Close()
		t.Fatalf("get after delete = %d, want 404", r.StatusCode)
	} else {
		r.Body.Close()
	}
}
