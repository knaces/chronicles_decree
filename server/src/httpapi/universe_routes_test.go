// HTTP route tests.
package httpapi_test

import (
	"encoding/json"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
)

// TestPutUniverse pins create/overwrite behavior over HTTP.
func TestPutUniverse(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	body := `{"name":"NewWorld","note":"meta","instructions":[{"name":"rules","instructions":"Be kind."}]}`
	res := doJSON(t, http.MethodPut, ts.URL+"/universes/NewWorld", body)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("create universe = %d, want 200", res.StatusCode)
	}
	created := decodeBody(t, res)
	res.Body.Close()
	name := testCode + "_NewWorld"
	if created["name"] != name {
		t.Fatalf("created name = %v, want %s", created["name"], name)
	}
	if r := doJSON(t, http.MethodGet, ts.URL+"/universes/"+name, ""); r.StatusCode != http.StatusOK {
		r.Body.Close()
		t.Fatalf("get new universe = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodPut, ts.URL+"/universes/"+name, body); r.StatusCode != http.StatusConflict {
		r.Body.Close()
		t.Fatalf("duplicate without overwrite = %d, want 409", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodPut, ts.URL+"/universes/"+name+"?overwrite=true", body); r.StatusCode != http.StatusOK {
		r.Body.Close()
		t.Fatalf("overwrite = %d, want 200", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodPut, ts.URL+"/universes/bad%5Cname", `{"name":"bad"}`); r.StatusCode != http.StatusBadRequest {
		r.Body.Close()
		t.Fatalf("invalid universe name = %d, want 400", r.StatusCode)
	} else {
		r.Body.Close()
	}
	// Characters belong to their own routes; the card body is rejected.
	withChars := `{"name":"WithChars","characters":[{"key":"k","name":"K"}]}`
	if r := doJSON(t, http.MethodPut, ts.URL+"/universes/WithChars", withChars); r.StatusCode != http.StatusBadRequest {
		r.Body.Close()
		t.Fatalf("card with characters = %d, want 400", r.StatusCode)
	} else {
		r.Body.Close()
	}
}

// TestUniverseCopyEmptyBody pins that the copy body is optional.
func TestUniverseCopyEmptyBody(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)
	res := doJSON(t, http.MethodPost, ts.URL+"/universes/CYOA/copy", "")
	defer res.Body.Close()
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("empty-body copy = %d, want 201", res.StatusCode)
	}
}

// TestUniverseRenameAndDefaultCopy pins the rename route and the default copy
// naming (empty request name -> COPY, COPY 2).
func TestUniverseRenameAndDefaultCopy(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	res := doJSON(t, http.MethodPut, ts.URL+"/universes/Old", `{"name":"Old","note":"meta"}`)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("create = %d", res.StatusCode)
	}
	created := decodeBody(t, res)
	res.Body.Close()
	oldName := created["name"].(string)

	res = doJSON(t, http.MethodPost, ts.URL+"/universes/"+oldName+"/rename", `{"name":"New"}`)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("rename = %d", res.StatusCode)
	}
	renamed := decodeBody(t, res)
	res.Body.Close()
	card := renamed["universe"].(map[string]any)
	newName := card["name"].(string)
	if newName != testCode+"_New" {
		t.Fatalf("renamed card = %v", card)
	}
	if r := doJSON(t, http.MethodGet, ts.URL+"/universes/"+oldName, ""); r.StatusCode != http.StatusNotFound {
		r.Body.Close()
		t.Fatalf("old universe = %d, want 404", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodGet, ts.URL+"/universes/"+newName, ""); r.StatusCode != http.StatusOK {
		r.Body.Close()
		t.Fatalf("new universe = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}

	// Default copy names advance with COPY / COPY 2.
	res = doJSON(t, http.MethodPost, ts.URL+"/universes/"+newName+"/copy", `{}`)
	if res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("default copy = %d", res.StatusCode)
	}
	first := decodeBody(t, res)
	res.Body.Close()
	if displaySuffix(t, first["name"].(string)) != "New COPY" {
		t.Fatalf("first copy = %v", first["name"])
	}
	res = doJSON(t, http.MethodPost, ts.URL+"/universes/"+newName+"/copy", `{}`)
	if res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("second copy = %d", res.StatusCode)
	}
	second := decodeBody(t, res)
	res.Body.Close()
	if displaySuffix(t, second["name"].(string)) != "New COPY 2" {
		t.Fatalf("second copy = %v", second["name"])
	}

	// Renaming onto an existing display conflicts.
	if res := doJSON(t, http.MethodPut, ts.URL+"/universes/Other", `{"name":"Other"}`); res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("create other = %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
	if r := doJSON(t, http.MethodPost, ts.URL+"/universes/"+newName+"/rename", `{"name":"Other"}`); r.StatusCode != http.StatusConflict {
		r.Body.Close()
		t.Fatalf("conflict rename = %d, want 409", r.StatusCode)
	} else {
		r.Body.Close()
	}
}

// displaySuffix strips the date-code prefix for assertions.
func displaySuffix(t *testing.T, name string) string {
	t.Helper()
	if i := strings.Index(name, "_"); i >= 0 && i < len(name)-1 {
		return name[i+1:]
	}
	return name
}

func TestUniverseCopyDelete(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	res := doJSON(t, http.MethodPost, ts.URL+"/universes/CYOA/copy", `{"name":"CYOACopy"}`)
	if res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("copy status = %d, want 201", res.StatusCode)
	}
	body := decodeBody(t, res)
	res.Body.Close()
	copyName := testCode + "_CYOACopy"
	if body["name"] != copyName {
		t.Fatalf("copied card = %v, want %s", body["name"], copyName)
	}
	if r := doJSON(t, http.MethodGet, ts.URL+"/universes/"+copyName, ""); r.StatusCode != http.StatusOK {
		r.Body.Close()
		t.Fatalf("get copy status = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodPost, ts.URL+"/universes/CYOA/copy", `{"name":"CYOACopy"}`); r.StatusCode != http.StatusConflict {
		r.Body.Close()
		t.Fatalf("duplicate copy status = %d, want 409", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodPost, ts.URL+"/universes/CYOA/copy", `{"name":"../evil"}`); r.StatusCode != http.StatusBadRequest {
		r.Body.Close()
		t.Fatalf("traversal copy status = %d, want 400", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodDelete, ts.URL+"/universes/"+copyName, ""); r.StatusCode != http.StatusNoContent {
		r.Body.Close()
		t.Fatalf("delete status = %d, want 204", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodGet, ts.URL+"/universes/"+copyName, ""); r.StatusCode != http.StatusNotFound {
		r.Body.Close()
		t.Fatalf("get deleted copy status = %d, want 404", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodDelete, ts.URL+"/universes/"+copyName, ""); r.StatusCode != http.StatusNotFound {
		r.Body.Close()
		t.Fatalf("second delete status = %d, want 404", r.StatusCode)
	} else {
		r.Body.Close()
	}
}

// TestUniversesRoutes pins the universe read routes.
func TestUniversesRoutes(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	res := doJSON(t, http.MethodGet, ts.URL+"/universes", "")
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("list status = %d", res.StatusCode)
	}
	var listed struct {
		Universes []map[string]any `json:"universes"`
	}
	if err := json.NewDecoder(res.Body).Decode(&listed); err != nil {
		t.Fatalf("decode list: %v", err)
	}
	if len(listed.Universes) != 1 || listed.Universes[0]["name"] != "CYOA" {
		t.Fatalf("list wrong: %v", listed.Universes)
	}

	res2 := doJSON(t, http.MethodGet, ts.URL+"/universes/CYOA", "")
	defer res2.Body.Close()
	if res2.StatusCode != http.StatusOK {
		t.Fatalf("detail status = %d", res2.StatusCode)
	}
	card := decodeBody(t, res2)
	if card["name"] != "CYOA" {
		t.Fatalf("detail name = %v", card["name"])
	}

	// Reload re-scans the template root.
	rr := doJSON(t, http.MethodPost, ts.URL+"/universes/reload", "")
	if rr.StatusCode != http.StatusOK {
		rr.Body.Close()
		t.Fatalf("reload status = %d", rr.StatusCode)
	}
	reloaded := decodeBody(t, rr)
	rr.Body.Close()
	if reloaded["count"].(float64) != 1 {
		t.Fatalf("reload count = %v", reloaded["count"])
	}

	if r := doJSON(t, http.MethodGet, ts.URL+"/universes/nope", ""); r.StatusCode != http.StatusNotFound {
		r.Body.Close()
		t.Fatalf("missing universe status = %d, want 404", r.StatusCode)
	} else {
		r.Body.Close()
	}

	ts2 := newTestServerUniverse(t, filepath.Join(t.TempDir(), "nowhere"))
	t.Cleanup(ts2.Close)
	res4 := doJSON(t, http.MethodGet, ts2.URL+"/universes", "")
	defer res4.Body.Close()
	var empty struct {
		Universes []map[string]any `json:"universes"`
	}
	if err := json.NewDecoder(res4.Body).Decode(&empty); err != nil {
		t.Fatalf("decode empty: %v", err)
	}
	if len(empty.Universes) != 0 {
		t.Fatalf("empty list = %d", len(empty.Universes))
	}
}
