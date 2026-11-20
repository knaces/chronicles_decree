// Universe character-card authoring routes.
package httpapi_test

import (
	"encoding/json"
	"net/http"
	"testing"
)

// TestUniverseCharacterCardRoutes pins the card CRUD surface: create,
// edit (rename + version bump), duplicate, delete, and error mapping.
func TestUniverseCharacterCardRoutes(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	base := ts.URL + "/universes/CYOA/characters"
	res := doJSON(t, http.MethodPost, base,
		`{"name":"Mira","note":"scout","description":{"content":"A scout."}}`)
	if res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create card = %d, want 201", res.StatusCode)
	}
	created := decodeBody(t, res)
	res.Body.Close()
	card, _ := created["character"].(map[string]any)
	if card == nil || card["key"] != "Mira" {
		t.Fatalf("created card = %v", created["character"])
	}
	if want := testCode + "_Mira"; card["name"] != want {
		t.Fatalf("created name = %v, want %s", card["name"], want)
	}
	if updated, _ := created["universe"].(map[string]any); updated == nil {
		t.Fatalf("create response missing the universe card: %v", created)
	}

	// A manual duplicate display name is a conflict.
	if r := doJSON(t, http.MethodPost, base, `{"name":"Mira"}`); r.StatusCode != http.StatusConflict {
		r.Body.Close()
		t.Fatalf("duplicate card = %d, want 409", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodPost, base, `{"name":"Mira","bogus":true}`); r.StatusCode != http.StatusBadRequest {
		r.Body.Close()
		t.Fatalf("unknown field = %d, want 400", r.StatusCode)
	} else {
		r.Body.Close()
	}

	// Edit: rename keeps the key and bumps a dotted version.
	res = doJSON(t, http.MethodPut, base+"/Mira",
		`{"name":"Mira Vance","version":"1.2","description":{"content":"Renamed."}}`)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("put card = %d, want 200", res.StatusCode)
	}
	edited := decodeBody(t, res)
	res.Body.Close()
	editedCard, _ := edited["character"].(map[string]any)
	if editedCard["key"] != "Mira" {
		t.Fatalf("edited key = %v", editedCard["key"])
	}
	if want := testCode + "_Mira Vance"; editedCard["name"] != want {
		t.Fatalf("edited name = %v, want %s", editedCard["name"], want)
	}

	// Duplicate allocates a fresh identity and key.
	res = doJSON(t, http.MethodPost, base+"/Mira/copy", `{}`)
	if res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("copy card = %d, want 201", res.StatusCode)
	}
	copied := decodeBody(t, res)
	res.Body.Close()
	copiedCard, _ := copied["character"].(map[string]any)
	if copiedCard == nil || copiedCard["key"] != "Mira-Vance" {
		t.Fatalf("copied card = %v", copied["character"])
	}
	if r := doJSON(t, http.MethodPost, base+"/missing/copy", `{}`); r.StatusCode != http.StatusNotFound {
		r.Body.Close()
		t.Fatalf("copy missing card = %d, want 404", r.StatusCode)
	} else {
		r.Body.Close()
	}

	// Unknown and traversal keys are 404/400, never file paths.
	if r := doJSON(t, http.MethodPut, base+"/missing", `{"name":"X"}`); r.StatusCode != http.StatusNotFound {
		r.Body.Close()
		t.Fatalf("put missing card = %d, want 404", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodPut, base+"/..%2Fevil", `{"name":"X"}`); r.StatusCode != http.StatusBadRequest {
		r.Body.Close()
		t.Fatalf("traversal key = %d, want 400", r.StatusCode)
	} else {
		r.Body.Close()
	}

	if r := doJSON(t, http.MethodDelete, base+"/Mira-Vance", ""); r.StatusCode != http.StatusNoContent {
		r.Body.Close()
		t.Fatalf("delete card = %d, want 204", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodDelete, base+"/Mira-Vance", ""); r.StatusCode != http.StatusNotFound {
		r.Body.Close()
		t.Fatalf("second delete = %d, want 404", r.StatusCode)
	} else {
		r.Body.Close()
	}

	// The surviving card is still part of the universe card payload.
	res = doJSON(t, http.MethodGet, ts.URL+"/universes/CYOA", "")
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("get universe = %d", res.StatusCode)
	}
	var cardDoc map[string]any
	if err := json.NewDecoder(res.Body).Decode(&cardDoc); err != nil {
		res.Body.Close()
		t.Fatalf("decode universe: %v", err)
	}
	res.Body.Close()
	chars, _ := cardDoc["characters"].([]any)
	if len(chars) != 2 { // seeded Knight + Mira Vance
		t.Fatalf("characters = %v, want Knight + Mira Vance", cardDoc["characters"])
	}
}
