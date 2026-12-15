// JSON bundle import/export tests: the primary sharing path (no assets).
package httpapi_test

import (
	"encoding/json"
	"io"
	"net/http"
	"testing"
	"time"
)

func importJSONBundle(t *testing.T, url string, body []byte) (int, map[string]any) {
	t.Helper()
	res := doRaw(t, http.MethodPost, url, "application/json", body)
	defer res.Body.Close()
	var out map[string]any
	if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
		t.Fatalf("decode import response: %v", err)
	}
	return res.StatusCode, out
}

// TestJSONImportCopySuffix pins copy semantics: an identical re-import is
// a duplicate, different content gets the next slot, and names stay clean.
func TestJSONImportCopySuffix(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	// Character: create returns the canonical name.
	res := doJSON(t, http.MethodPost, ts.URL+"/characters", `{"name":"Mira","description":{"content":"Scout."}}`)
	if res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create character = %d", res.StatusCode)
	}
	created := decodeBody(t, res)
	res.Body.Close()
	miraName := created["name"].(string)
	if miraName != testCode+"_Mira" {
		t.Fatalf("created name = %q", miraName)
	}

	exportRes := doJSON(t, http.MethodGet, ts.URL+"/export?kind=character&name="+miraName, "")
	body, err := io.ReadAll(exportRes.Body)
	exportRes.Body.Close()
	if err != nil {
		t.Fatalf("read export: %v", err)
	}

	// Identical file, imported again: duplicate, no copy and no rename.
	status, out := importJSONBundle(t, ts.URL+"/import?mode=copy", body)
	if status != http.StatusOK || out["duplicates"] != float64(1) {
		t.Fatalf("duplicate import = %d: %+v", status, out)
	}

	// Different content: copy mode allocates the next slot.
	changed := mutateFirstItem(t, body, func(m map[string]any) {
		m["description"] = map[string]any{"content": "Veteran."}
	})
	status, out = importJSONBundle(t, ts.URL+"/import?mode=copy", changed)
	if status != http.StatusOK || out["renamed"] != float64(1) {
		t.Fatalf("character copy import = %d: %+v", status, out)
	}
	list := doJSON(t, http.MethodGet, ts.URL+"/characters", "")
	var chars struct {
		Characters []struct {
			Name string `json:"name"`
		} `json:"characters"`
	}
	if err := json.NewDecoder(list.Body).Decode(&chars); err != nil {
		t.Fatalf("decode characters: %v", err)
	}
	list.Body.Close()
	names := map[string]bool{}
	for _, c := range chars.Characters {
		names[c.Name] = true
	}
	if !names[miraName] || !names[testCode+"0_Mira"] {
		t.Fatalf("characters = %+v", names)
	}

	// Universe card (JSON export is the card only; no assets). The
	// template is unprefixed, so the import stamps the day code.
	uniRes := doJSON(t, http.MethodGet, ts.URL+"/export?kind=universe&name=CYOA", "")
	uniBody, err := io.ReadAll(uniRes.Body)
	uniRes.Body.Close()
	if err != nil {
		t.Fatalf("read universe export: %v", err)
	}
	status, out = importJSONBundle(t, ts.URL+"/import?mode=copy", uniBody)
	if status != http.StatusOK || out["imported"] != float64(1) {
		t.Fatalf("universe import = %d: %+v", status, out)
	}
	status, out = importJSONBundle(t, ts.URL+"/import?mode=copy", uniBody)
	if status != http.StatusOK || out["duplicates"] != float64(1) {
		t.Fatalf("universe duplicate = %d: %+v", status, out)
	}
	uniChanged := mutateFirstItem(t, uniBody, func(m map[string]any) { m["note"] = "edited copy" })
	status, out = importJSONBundle(t, ts.URL+"/import?mode=copy", uniChanged)
	if status != http.StatusOK || out["renamed"] != float64(1) {
		t.Fatalf("universe copy import = %d: %+v", status, out)
	}
	universes := doJSON(t, http.MethodGet, ts.URL+"/universes", "")
	var listBody struct {
		Universes []struct {
			Name string `json:"name"`
		} `json:"universes"`
	}
	if err := json.NewDecoder(universes.Body).Decode(&listBody); err != nil {
		t.Fatalf("decode universes: %v", err)
	}
	universes.Body.Close()
	found := map[string]bool{}
	for _, u := range listBody.Universes {
		found[u.Name] = true
	}
	for _, want := range []string{"CYOA", testCode + "_CYOA", testCode + "0_CYOA"} {
		if !found[want] {
			t.Fatalf("universes = %+v, missing %s", found, want)
		}
	}
}

// TestJSONImportValidatesBeforeApplying pins the two-phase import: a malformed
// later item rejects the whole bundle before the valid earlier item is written.
func TestJSONImportValidatesBeforeApplying(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	body := []byte(`{"format":"chronicles-decree","version":1,"kind":"character","items":[` +
		`{"name":"ImportGuard","description":{"content":"valid"}},` +
		`{"name":123}` +
		`]}`)
	status, out := importJSONBundle(t, ts.URL+"/import?mode=copy", body)
	if status != http.StatusBadRequest {
		t.Fatalf("malformed item = %d: %+v", status, out)
	}
	list := doJSON(t, http.MethodGet, ts.URL+"/characters", "")
	defer list.Body.Close()
	var chars struct {
		Characters []struct {
			Name string `json:"name"`
		} `json:"characters"`
	}
	if err := json.NewDecoder(list.Body).Decode(&chars); err != nil {
		t.Fatalf("decode characters: %v", err)
	}
	for _, c := range chars.Characters {
		if c.Name == testCode+"_ImportGuard" {
			t.Fatalf("valid item was written before validation: %+v", chars.Characters)
		}
	}
}

// TestJSONExportCarriesUpdatedAtToken pins the envelope token on the export
// path: exported character and promptbook items carry a fresh RFC3339Nano token
// even though the row stores none.
func TestJSONExportCarriesUpdatedAtToken(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	res := doJSON(t, http.MethodPost, ts.URL+"/characters", `{"name":"Token","description":{"content":"Scout."}}`)
	if res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create character = %d", res.StatusCode)
	}
	created := decodeBody(t, res)
	res.Body.Close()
	characterName := created["name"].(string)

	if r := doJSON(t, http.MethodPut, ts.URL+"/promptbook/token-export", `{"text":"Token text."}`); r.StatusCode != http.StatusOK {
		r.Body.Close()
		t.Fatalf("create promptbook = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}

	for _, target := range []string{
		"/export?kind=character&name=" + characterName,
		"/export?kind=promptbook",
	} {
		res := doJSON(t, http.MethodGet, ts.URL+target, "")
		body := decodeBody(t, res)
		res.Body.Close()
		items, _ := body["items"].([]any)
		if len(items) == 0 {
			t.Fatalf("%s: items = %v", target, body["items"])
		}
		item, _ := items[0].(map[string]any)
		token, _ := item["updated_at_token"].(string)
		if _, err := time.Parse(time.RFC3339Nano, token); err != nil {
			t.Fatalf("%s: token %q: %v", target, token, err)
		}
	}
}

// mutateFirstItem rewrites the first item of a JSON bundle.
func mutateFirstItem(t *testing.T, body []byte, mutate func(map[string]any)) []byte {
	t.Helper()
	var bundle map[string]any
	if err := json.Unmarshal(body, &bundle); err != nil {
		t.Fatalf("decode bundle: %v", err)
	}
	items, ok := bundle["items"].([]any)
	if !ok || len(items) == 0 {
		t.Fatalf("bundle items = %v", bundle["items"])
	}
	item, ok := items[0].(map[string]any)
	if !ok {
		t.Fatalf("bundle item = %T", items[0])
	}
	mutate(item)
	out, err := json.Marshal(bundle)
	if err != nil {
		t.Fatalf("encode bundle: %v", err)
	}
	return out
}
