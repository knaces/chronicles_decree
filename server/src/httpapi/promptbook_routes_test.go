// HTTP route tests.
package httpapi_test

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"chronicles-decree/server/src/defaults"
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

// shippedPreset returns one shipped promptbook preset by display name.
func shippedPreset(t *testing.T, name string) defaults.PromptbookPreset {
	t.Helper()
	for _, preset := range testDefaults(t).User.Promptbook {
		if preset.Name == name {
			return preset
		}
	}
	t.Fatalf("shipped promptbook preset %q not found", name)
	return defaults.PromptbookPreset{}
}

// promptbookBody encodes one preset's shipped content for PUT.
func promptbookBody(t *testing.T, preset defaults.PromptbookPreset, text string) string {
	t.Helper()
	raw, err := json.Marshal(map[string]any{
		"text": text, "note": preset.Note, "placement": preset.Placement,
		"scope": preset.Scope, "created_by": preset.CreatedBy, "version": preset.Version,
	})
	if err != nil {
		t.Fatalf("encode promptbook: %v", err)
	}
	return string(raw)
}

// TestPromptbookShippedPresetViewAndReset pins the canonical-name provenance,
// the edited comparison, in-place reset, and deletion permanence.
func TestPromptbookShippedPresetViewAndReset(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	preset := shippedPreset(t, "User agency")
	res := doJSON(t, http.MethodPut, ts.URL+"/promptbook/"+url.PathEscape(preset.Name),
		promptbookBody(t, preset, preset.Text))
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("put preset = %d", res.StatusCode)
	}
	canonical := decodeBody(t, res)["name"].(string)
	res.Body.Close()

	// The space records this map at seed time; the route must not infer it.
	profile, _ := json.Marshal(map[string]any{
		"name": "Knace",
		"config": map[string]any{
			"defaults_promptbook_names": map[string]string{preset.Name: canonical},
		},
	})
	if r := doJSON(t, http.MethodPut, ts.URL+"/user", string(profile)); r.StatusCode != http.StatusOK {
		r.Body.Close()
		t.Fatalf("put user = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}

	view := func(path string) map[string]any {
		t.Helper()
		res := doJSON(t, http.MethodGet, ts.URL+path, "")
		defer res.Body.Close()
		if res.StatusCode != http.StatusOK {
			t.Fatalf("get %s = %d", path, res.StatusCode)
		}
		return decodeBody(t, res)
	}
	assertView := func(body map[string]any, shipped, edited bool) {
		t.Helper()
		if body["shipped"] != shipped || body["edited"] != edited {
			t.Fatalf("view = shipped:%v edited:%v, want %v/%v (%v)",
				body["shipped"], body["edited"], shipped, edited, body)
		}
	}

	body := view("/promptbook/" + url.PathEscape(canonical))
	assertView(body, true, false)
	if body["name"] != canonical {
		t.Fatalf("view name = %v", body["name"])
	}

	list := view("/promptbook")
	entries, _ := list["entries"].([]any)
	found := false
	for _, raw := range entries {
		entry, _ := raw.(map[string]any)
		if entry["name"] == canonical {
			found = true
			assertView(entry, true, false)
		}
	}
	if !found {
		t.Fatalf("seeded preset missing from list: %v", list)
	}

	// An edited preset stays shipped and is reset in place under the same name.
	if r := doJSON(t, http.MethodPut, ts.URL+"/promptbook/"+url.PathEscape(canonical),
		promptbookBody(t, preset, preset.Text+" edited")); r.StatusCode != http.StatusOK {
		r.Body.Close()
		t.Fatalf("edit preset = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}
	assertView(view("/promptbook/"+url.PathEscape(canonical)), true, true)

	res = doJSON(t, http.MethodPost, ts.URL+"/promptbook/"+url.PathEscape(canonical)+"/reset", "")
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("reset preset = %d", res.StatusCode)
	}
	reset := decodeBody(t, res)
	res.Body.Close()
	assertView(reset, true, false)
	if reset["name"] != canonical || reset["text"] != preset.Text {
		t.Fatalf("reset body = %v", reset)
	}

	// An entry with no server mapping is not a shipped preset.
	if r := doJSON(t, http.MethodPut, ts.URL+"/promptbook/custom", `{"text":"mine"}`); r.StatusCode != http.StatusOK {
		r.Body.Close()
		t.Fatalf("put custom = %d", r.StatusCode)
	} else {
		custom := decodeBody(t, r)
		r.Body.Close()
		if r := doJSON(t, http.MethodPost,
			ts.URL+"/promptbook/"+url.PathEscape(custom["name"].(string))+"/reset", ""); r.StatusCode != http.StatusBadRequest {
			r.Body.Close()
			t.Fatalf("reset custom = %d, want 400", r.StatusCode)
		} else {
			r.Body.Close()
		}
	}

	// Deleting removes the mapping; a re-created same-display entry is not the
	// shipped preset and cannot be reset.
	if r := doJSON(t, http.MethodDelete, ts.URL+"/promptbook/"+url.PathEscape(canonical), ""); r.StatusCode != http.StatusNoContent {
		r.Body.Close()
		t.Fatalf("delete preset = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodGet, ts.URL+"/promptbook/"+url.PathEscape(canonical), ""); r.StatusCode != http.StatusNotFound {
		r.Body.Close()
		t.Fatalf("deleted get = %d, want 404", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodPost, ts.URL+"/promptbook/"+url.PathEscape(canonical)+"/reset", ""); r.StatusCode != http.StatusNotFound {
		r.Body.Close()
		t.Fatalf("reset deleted = %d, want 404", r.StatusCode)
	} else {
		r.Body.Close()
	}
	userBody := view("/user")
	config, _ := userBody["config"].(map[string]any)
	names, _ := config["defaults_promptbook_names"].(map[string]any)
	if _, ok := names[preset.Name]; ok {
		t.Fatalf("deleted preset kept its mapping: %v", names)
	}

	recreated := doJSON(t, http.MethodPut, ts.URL+"/promptbook/"+url.PathEscape(preset.Name),
		promptbookBody(t, preset, preset.Text))
	if recreated.StatusCode != http.StatusOK {
		recreated.Body.Close()
		t.Fatalf("recreate preset = %d", recreated.StatusCode)
	}
	recreatedName := decodeBody(t, recreated)["name"].(string)
	recreated.Body.Close()
	assertView(view("/promptbook/"+url.PathEscape(recreatedName)), false, false)
	if r := doJSON(t, http.MethodPost, ts.URL+"/promptbook/"+url.PathEscape(recreatedName)+"/reset", ""); r.StatusCode != http.StatusBadRequest {
		r.Body.Close()
		t.Fatalf("reset re-created entry = %d, want 400", r.StatusCode)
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
