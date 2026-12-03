package httpapi_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/httpapi"
	"chronicles-decree/server/src/universe"
)

// TestDefaultsStaysShippedAfterProfileEdit pins the production routing: GET
// /defaults is a global route owned by MountGlobal, so it answers before a
// profile space opens and never reflects profile overrides. Normal reads
// resolve through /profile/effective.
func TestDefaultsStaysShippedAfterProfileEdit(t *testing.T) {
	t.Parallel()
	stack := newAuthStackWithDefaults(t, testDefaults(t))

	// Global route: no session and no open space.
	res, body := authJSON(t, newJarClient(t), http.MethodGet, stack.server.URL+"/defaults", "")
	if res.StatusCode != http.StatusOK {
		t.Fatalf("defaults = %d", res.StatusCode)
	}
	scroll, _ := body["user"].(map[string]any)["scroll"].(map[string]any)
	if _, ok := scroll["budget"]; ok {
		t.Fatalf("profile scroll still ships a budget: %#v", scroll)
	}
	connection, _ := body["connection"].(map[string]any)["scroll"].(map[string]any)
	connectionBudget, _ := connection["budget"].(map[string]any)
	if connectionBudget["mode"] != "simple" {
		t.Fatalf("connection scroll budget not shipped: %#v", connection)
	}
	appCompression, _ := body["app"].(map[string]any)["compression"].(map[string]any)
	if appCompression["profile"] != "balanced" {
		t.Fatalf("shipped compression profile = %#v", appCompression["profile"])
	}

	// Override it in the profile; the seed view must not follow.
	client := newJarClient(t)
	res, _ = authJSON(t, client, http.MethodPost, stack.server.URL+"/auth/setup",
		`{"username":"local","password":"","mode":"single"}`)
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("setup = %d", res.StatusCode)
	}
	res, _ = authJSON(t, client, http.MethodPatch, stack.server.URL+"/user",
		`{"config":{"compressor":{"profile":"strong"}}}`)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("patch = %d", res.StatusCode)
	}

	res, body = authJSON(t, client, http.MethodGet, stack.server.URL+"/defaults", "")
	if res.StatusCode != http.StatusOK {
		t.Fatalf("defaults after patch = %d", res.StatusCode)
	}
	appCompression, _ = body["app"].(map[string]any)["compression"].(map[string]any)
	if appCompression["profile"] != "balanced" {
		t.Fatalf("defaults served profile value: %#v", appCompression["profile"])
	}

	res, body = authJSON(t, client, http.MethodGet, stack.server.URL+"/profile/effective", "")
	if res.StatusCode != http.StatusOK {
		t.Fatalf("effective = %d", res.StatusCode)
	}
	compression, _ := body["compression"].(map[string]any)
	if compression["profile"] != "strong" || compression["keep_rate"] != float64(0.5) {
		t.Fatalf("effective compression = %#v", compression)
	}
	connectionScroll, _ := body["connection_scroll"].(map[string]any)
	if connectionScroll == nil || connectionScroll["budget"] == nil ||
		connectionScroll["cache"] == nil {
		t.Fatalf("effective connection_scroll = %#v", body["connection_scroll"])
	}
}

// TestDefaultsCatalogAndImport pins the shared starter/reload API: the catalog
// lists shipped universes/characters, and the selection payload imports only
// what was chosen.
func TestDefaultsCatalogAndImport(t *testing.T) {
	t.Parallel()
	universeRoot := writeFixtureTree(t)
	charRoot := filepath.Join(t.TempDir(), "templates", "character")
	heroDir := filepath.Join(charRoot, "Hero")
	if err := os.MkdirAll(heroDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(heroDir, "hero.json"),
		[]byte(`{"name":"Hero","created_by":"knace","version":"1.0","description":{"content":"Brave."}}`), 0o644); err != nil {
		t.Fatal(err)
	}

	deps := newTestDeps(t, universeRoot)
	deps.Characters.SetTemplateRoot(charRoot)
	universeMgr := universe.New(deps.Store, universeRoot)
	universeMgr.SetClock(fixedClock())
	deps.Universes = universeMgr
	// The shipped starter policy is application config; the fixture only ships
	// CYOA, so the catalog must flag it and leave the character out. Matching
	// is case-insensitive against the display name.
	deps.Defaults.App.Starter = defaults.Starter{Universes: []string{"cyoa"}}
	mux := http.NewServeMux()
	httpapi.Mount(mux, deps)
	ts := httptest.NewServer(mux)
	defer ts.Close()

	res := doJSON(t, http.MethodGet, ts.URL+"/profile/defaults/catalog", "")
	if res.StatusCode != http.StatusOK {
		t.Fatalf("catalog = %d", res.StatusCode)
	}
	body := decodeBody(t, res)
	universes, _ := body["universes"].([]any)
	characters, _ := body["characters"].([]any)
	if len(universes) != 1 || len(characters) != 1 {
		t.Fatalf("catalog = %+v", body)
	}
	if universes[0].(map[string]any)["name"] != "CYOA" {
		t.Fatalf("universe = %+v", universes[0])
	}
	if characters[0].(map[string]any)["key"] != "Hero" {
		t.Fatalf("character = %+v", characters[0])
	}
	if universes[0].(map[string]any)["starter"] != true {
		t.Fatalf("starter universe not flagged: %+v", universes[0])
	}
	if characters[0].(map[string]any)["starter"] != false {
		t.Fatalf("character should not be a starter: %+v", characters[0])
	}

	res = doJSON(t, http.MethodPost, ts.URL+"/profile/defaults/import",
		`{"universes":["CYOA"],"characters":["Hero"],"mode":"skip"}`)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("import = %d", res.StatusCode)
	}
	body = decodeBody(t, res)
	imported := body["universes"].(map[string]any)
	if imported["added"] != float64(1) {
		t.Fatalf("universe import = %+v", imported)
	}
	charReport := body["characters"].(map[string]any)
	if charReport["added"] != float64(1) {
		t.Fatalf("character import = %+v", charReport)
	}
	profile, err := deps.Users.Get(context.Background())
	if err != nil {
		t.Fatalf("profile: %v", err)
	}
	if profile.Config["defaults_imported"] != true {
		t.Fatalf("defaults marker = %#v", profile.Config["defaults_imported"])
	}

	res = doJSON(t, http.MethodGet, ts.URL+"/profile/defaults/catalog", "")
	body = decodeBody(t, res)
	universes = body["universes"].([]any)
	characters = body["characters"].([]any)
	if universes[0].(map[string]any)["imported"] != true {
		t.Fatalf("universe not marked imported: %+v", universes[0])
	}
	if characters[0].(map[string]any)["imported"] != true {
		t.Fatalf("character not marked imported: %+v", characters[0])
	}

	// A second skip import must not add duplicates.
	res = doJSON(t, http.MethodPost, ts.URL+"/profile/defaults/import",
		`{"universes":["CYOA"],"characters":["Hero"],"mode":"skip"}`)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("second import = %d", res.StatusCode)
	}
	body = decodeBody(t, res)
	if body["universes"].(map[string]any)["duplicate"] == nil &&
		body["universes"].(map[string]any)["skipped"] == nil {
		t.Fatalf("second import = %+v", body)
	}
}
