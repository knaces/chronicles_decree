package httpapi_test

import (
	"net/http"
	"strings"
	"testing"
)

type profileSnapshot struct {
	Values   map[string]any `json:"values"`
	Revision int64          `json:"revision"`
}

type defaultsView struct {
	Configs []struct {
		ID      string `json:"id"`
		Version string `json:"version"`
		Scope   string `json:"scope"`
		Source  string `json:"source"`
		Schema  any    `json:"schema"`
		Values  struct {
			Generation map[string]any `json:"generation"`
		} `json:"values"`
	} `json:"configs"`
	Defines []struct {
		Path   string `json:"path"`
		Format string `json:"format"`
	} `json:"defines"`
	CatalogHash string `json:"catalog_hash"`
	Skipped     bool   `json:"skipped"`
	Provenance  []struct {
		Unit          string `json:"unit"`
		Path          string `json:"path"`
		Status        string `json:"status"`
		SourceVersion string `json:"source_version"`
		LeafHash      string `json:"leaf_hash"`
		UpdatedAt     int64  `json:"updated_at"`
	} `json:"provenance"`
}

func intFromAny(t *testing.T, v any) int64 {
	t.Helper()
	switch n := v.(type) {
	case float64:
		return int64(n)
	case int64:
		return n
	case int:
		return int64(n)
	default:
		t.Fatalf("not a number: %#v", v)
		return 0
	}
}

func generationValue(t *testing.T, values map[string]any, key string) (any, bool) {
	t.Helper()
	gen, ok := values["generation"].(map[string]any)
	if !ok {
		t.Fatalf("generation missing from values: %v", values)
	}
	v, ok := gen[key]
	return v, ok
}

func getProfileConfig(t *testing.T, h *testHarness, client *http.Client) profileSnapshot {
	t.Helper()
	resp := h.jsonReq(t, client, http.MethodGet, "/profile/config", nil)
	resp.expect(t, http.StatusOK)
	var snap profileSnapshot
	resp.decode(t, &snap)
	return snap
}

func getDefaults(t *testing.T, h *testHarness, client *http.Client) defaultsView {
	t.Helper()
	resp := h.jsonReq(t, client, http.MethodGet, "/defaults", nil)
	resp.expect(t, http.StatusOK)
	var view defaultsView
	resp.decode(t, &view)
	return view
}

func TestProfileCompressionOwnershipBoundary(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)

	snap := getProfileConfig(t, h, client)

	// Server compression policy is application-owned: profile patches targeting
	// compression.server.* are rejected, not silently honored.
	resp := h.jsonReq(t, client, http.MethodPatch, "/profile/config", map[string]any{
		"expected_revision": snap.Revision,
		"patch": map[string]any{
			"compression.server": map[string]any{"enabled": false},
		},
	})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("compression.server profile patch code = %q, want validation", e.Code)
	}

	// Profile opt-in server compression options stay profile-owned within the
	// admin scope (configuration.md profile keys).
	resp = h.jsonReq(t, client, http.MethodPatch, "/profile/config", map[string]any{
		"expected_revision": snap.Revision,
		"patch": map[string]any{
			"compression.use_server":     false,
			"compression.server_profile": "strong",
		},
	})
	resp.expect(t, http.StatusOK)
	current := getProfileConfig(t, h, client)
	compression, ok := current.Values["compression"].(map[string]any)
	if !ok || compression["use_server"] != false || compression["server_profile"] != "strong" {
		t.Fatalf("profile compression opt-in values = %#v", current.Values["compression"])
	}
}

func TestProfileConfigDefaultsAndSeedsFlow(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)

	// Shipped defaults read: 4 catalogs + defines + hash + skipped + provenance.
	resp := h.jsonReq(t, client, http.MethodGet, "/defaults", nil)
	resp.expect(t, http.StatusOK)
	var defaults defaultsView
	resp.decode(t, &defaults)
	if len(defaults.Configs) != 4 {
		t.Fatalf("configs = %d, want 4", len(defaults.Configs))
	}
	wantIDs := []string{"app", "profile", "scroll", "cache"}
	for i, id := range wantIDs {
		if defaults.Configs[i].ID != id {
			t.Fatalf("config[%d].id = %q, want %q", i, defaults.Configs[i].ID, id)
		}
		if defaults.Configs[i].Version == "" || defaults.Configs[i].Scope == "" || defaults.Configs[i].Source == "" {
			t.Fatalf("config[%d] metadata incomplete: %+v", i, defaults.Configs[i])
		}
		if defaults.Configs[i].Schema == nil {
			t.Fatalf("config[%d] schema missing", i)
		}
	}
	if defaults.Configs[1].Version != "28" {
		t.Fatalf("profile catalog version = %q, want 23", defaults.Configs[1].Version)
	}
	if len(defaults.Defines) != 10 {
		t.Fatalf("defines = %d, want 10", len(defaults.Defines))
	}
	if defaults.CatalogHash == "" || len(defaults.CatalogHash) != 64 {
		t.Fatalf("catalog_hash = %q", defaults.CatalogHash)
	}
	if defaults.Skipped {
		t.Fatal("fresh profile should not be skipped")
	}
	if len(defaults.Provenance) == 0 {
		t.Fatal("provenance is empty")
	}
	seededCount := 0
	promptbookSeeds := map[string]bool{}
	for _, p := range defaults.Provenance {
		if p.Status != "seeded" {
			t.Fatalf("provenance %s/%s status = %q, want seeded", p.Unit, p.Path, p.Status)
		}
		if p.LeafHash == "" || p.SourceVersion == "" {
			t.Fatalf("provenance missing metadata: %+v", p)
		}
		if p.Unit == "promptbook" {
			promptbookSeeds[p.Path] = true
		}
		seededCount++
	}
	if seededCount == 0 || seededCount != len(defaults.Provenance) {
		t.Fatalf("seeded leaves = %d of %d", seededCount, len(defaults.Provenance))
	}
	for _, path := range []string{"promptbook.user_agency", "promptbook.image_trigger"} {
		if !promptbookSeeds[path] {
			t.Fatalf("promptbook provenance seed %q missing: %+v", path, defaults.Provenance)
		}
	}
	profileCatValues := defaults.Configs[1].Values.Generation
	if intFromAny(t, profileCatValues["api_slots"]) != 0 {
		t.Fatalf("shipped profile api_slots = %v", profileCatValues["api_slots"])
	}

	// Profile config is seeded on first space use.
	snap := getProfileConfig(t, h, client)
	if snap.Revision < 1 {
		t.Fatalf("profile revision = %d", snap.Revision)
	}
	if v, ok := generationValue(t, snap.Values, "api_slots"); !ok || intFromAny(t, v) != 0 {
		t.Fatalf("profile api_slots = %v", snap.Values)
	}

	// Effective profile config overlays user config on shipped defaults.
	resp = h.jsonReq(t, client, http.MethodGet, "/profile/effective", nil)
	resp.expect(t, http.StatusOK)
	var effective profileSnapshot
	resp.decode(t, &effective)
	if v, _ := generationValue(t, effective.Values, "api_slots"); intFromAny(t, v) != 0 {
		t.Fatalf("effective api_slots = %v", effective.Values)
	}
	if _, ok := effective.Values["scroll"]; !ok {
		t.Fatalf("effective missing scroll defaults: %v", effective.Values)
	}

	// PATCH with CAS succeeds and updates config + effective.
	resp = h.jsonReq(t, client, http.MethodPatch, "/profile/config", map[string]any{
		"expected_revision": snap.Revision,
		"patch":             map[string]any{"generation": map[string]any{"api_slots": 5}},
	})
	resp.expect(t, http.StatusOK)
	var patched profileSnapshot
	resp.decode(t, &patched)
	if patched.Revision != snap.Revision+1 {
		t.Fatalf("patched revision = %d, want %d", patched.Revision, snap.Revision+1)
	}
	if v, _ := generationValue(t, patched.Values, "api_slots"); intFromAny(t, v) != 5 {
		t.Fatalf("patched api_slots = %v", patched.Values)
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/profile/effective", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &effective)
	if v, _ := generationValue(t, effective.Values, "api_slots"); intFromAny(t, v) != 5 {
		t.Fatalf("effective api_slots after patch = %v", effective.Values)
	}

	// Defaults read never shows profile overrides.
	defaults = getDefaults(t, h, client)
	if v := defaults.Configs[1].Values.Generation["api_slots"]; intFromAny(t, v) != 0 {
		t.Fatalf("defaults read leaked profile override: %v", v)
	}
	if defaults.CatalogHash == "" {
		t.Fatal("defaults hash missing")
	}

	// Stale expected_revision -> 409 conflict with current.
	resp = h.jsonReq(t, client, http.MethodPatch, "/profile/config", map[string]any{
		"expected_revision": snap.Revision,
		"patch":             map[string]any{"generation.api_slots": 6},
	})
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); e.Code != "conflict" || len(e.Current) == 0 {
		t.Fatalf("profile conflict = %+v", e)
	}
	assertCurrentKeys(t, resp, "values", "revision", "updated_at")

	// Validation errors -> 400 and no mutation.
	for _, payload := range []map[string]any{
		{"expected_revision": patched.Revision, "patch": map[string]any{"generation": map[string]any{"api_slots": -1}}},
		{"expected_revision": patched.Revision, "patch": map[string]any{"generation": map[string]any{"bogus": 1}}},
		{"expected_revision": patched.Revision, "clear": []string{"generation.bogus"}},
	} {
		resp = h.jsonReq(t, client, http.MethodPatch, "/profile/config", payload)
		resp.expect(t, http.StatusBadRequest)
		if e := resp.errorBody(t); e.Code != "validation" {
			t.Fatalf("validation code = %q", e.Code)
		}
	}
	afterInvalid := getProfileConfig(t, h, client)
	if afterInvalid.Revision != patched.Revision {
		t.Fatalf("validation error mutated revision: %d != %d", afterInvalid.Revision, patched.Revision)
	}

	// Skip marker for current catalog hash.
	resp = h.request(t, client, http.MethodPost, "/profile/seeds/skip", nil, "", nil)
	resp.expect(t, http.StatusOK)
	var skipResp struct {
		Skipped     bool   `json:"skipped"`
		CatalogHash string `json:"catalog_hash"`
	}
	resp.decode(t, &skipResp)
	if !skipResp.Skipped || skipResp.CatalogHash != defaults.CatalogHash {
		t.Fatalf("skip response = %+v", skipResp)
	}
	if !getDefaults(t, h, client).Skipped {
		t.Fatal("defaults skipped = false after skip")
	}

	// Reimport a leaf resets it to the shipped value.
	resp = h.jsonReq(t, client, http.MethodPost, "/profile/seeds/reimport", map[string]any{
		"leaves": []string{"generation.api_slots"},
	})
	resp.expect(t, http.StatusOK)
	var reimportResp struct {
		Applied     []string       `json:"applied"`
		Values      map[string]any `json:"values"`
		Revision    int64          `json:"revision"`
		CatalogHash string         `json:"catalog_hash"`
	}
	resp.decode(t, &reimportResp)
	if len(reimportResp.Applied) != 1 || reimportResp.Applied[0] != "generation.api_slots" {
		t.Fatalf("reimport applied = %v", reimportResp.Applied)
	}
	if v, _ := generationValue(t, reimportResp.Values, "api_slots"); intFromAny(t, v) != 0 {
		t.Fatalf("reimport api_slots = %v", reimportResp.Values)
	}
	if reimportResp.CatalogHash != defaults.CatalogHash || reimportResp.Revision <= patched.Revision {
		t.Fatalf("reimport metadata = %+v", reimportResp)
	}

	// Unknown reimport leaf -> 400 with nothing changed.
	resp = h.jsonReq(t, client, http.MethodPost, "/profile/seeds/reimport", map[string]any{
		"leaves": []string{"generation.nope"},
	})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("unknown reimport code = %q", e.Code)
	}

	// Reimport a whole unit.
	resp = h.jsonReq(t, client, http.MethodPost, "/profile/seeds/reimport", map[string]any{
		"units": []string{"generation"},
	})
	resp.expect(t, http.StatusOK)
	resp.decode(t, &reimportResp)
	wantGenerationLeaves := map[string]bool{
		"generation.api_slots":                      true,
		"generation.connection_slots":               true,
		"generation.max_global_jobs":                true,
		"generation.max_chat_jobs":                  true,
		"generation.adaptive.enabled":               true,
		"generation.adaptive.min_concurrency":       true,
		"generation.adaptive.pool_max":              true,
		"generation.adaptive.increment_timer_secs":  true,
		"generation.adaptive.initial_cooldown_secs": true,
		"generation.adaptive.max_cooldown_secs":     true,
		"generation.adaptive.max_retry_wait_secs":   true,
		"generation.adaptive.max_attempts":          true,
	}
	if len(reimportResp.Applied) != len(wantGenerationLeaves) {
		t.Fatalf("unit reimport applied = %v", reimportResp.Applied)
	}
	for _, path := range reimportResp.Applied {
		if !wantGenerationLeaves[path] {
			t.Fatalf("unit reimport unexpected leaf %q", path)
		}
	}

	// Clear a leaf -> missing, then ApplyMissing restores only missing leaves.
	current := getProfileConfig(t, h, client)
	resp = h.jsonReq(t, client, http.MethodPatch, "/profile/config", map[string]any{
		"expected_revision": current.Revision,
		"clear":             []string{"generation.max_chat_jobs"},
	})
	resp.expect(t, http.StatusOK)
	resp.decode(t, &patched)
	if _, ok := generationValue(t, patched.Values, "max_chat_jobs"); ok {
		t.Fatalf("clear did not remove max_chat_jobs: %v", patched.Values)
	}

	resp = h.request(t, client, http.MethodPost, "/profile/seeds/apply", nil, "", nil)
	resp.expect(t, http.StatusOK)
	var applyResp struct {
		Applied     []string `json:"applied"`
		CatalogHash string   `json:"catalog_hash"`
	}
	resp.decode(t, &applyResp)
	if len(applyResp.Applied) != 1 || applyResp.Applied[0] != "generation.max_chat_jobs" {
		t.Fatalf("apply response = %+v", applyResp)
	}
	current = getProfileConfig(t, h, client)
	if v, ok := generationValue(t, current.Values, "max_chat_jobs"); !ok || intFromAny(t, v) != 32 {
		t.Fatalf("apply did not restore max_chat_jobs: %v", current.Values)
	}
	// Second apply is idempotent and returns an empty array.
	resp = h.request(t, client, http.MethodPost, "/profile/seeds/apply", nil, "", nil)
	resp.expect(t, http.StatusOK)
	if !strings.Contains(string(resp.Body), `"applied":[]`) {
		t.Fatalf("idempotent apply body = %s", string(resp.Body))
	}

	// Reset clears config + provenance + skip marker and re-applies seeds.
	current = getProfileConfig(t, h, client)
	resp = h.jsonReq(t, client, http.MethodPatch, "/profile/config", map[string]any{
		"expected_revision": current.Revision,
		"patch":             map[string]any{"generation.api_slots": 9},
	})
	resp.expect(t, http.StatusOK)
	resp = h.request(t, client, http.MethodPost, "/profile/seeds/skip", nil, "", nil)
	resp.expect(t, http.StatusOK)
	if !getDefaults(t, h, client).Skipped {
		t.Fatal("pre-reset skip marker missing")
	}

	resp = h.jsonReq(t, client, http.MethodPost, "/profile/reset", map[string]any{})
	resp.expect(t, http.StatusOK)
	var resetResp struct {
		Values      map[string]any `json:"values"`
		Revision    int64          `json:"revision"`
		CatalogHash string         `json:"catalog_hash"`
	}
	resp.decode(t, &resetResp)
	if v, _ := generationValue(t, resetResp.Values, "api_slots"); intFromAny(t, v) != 0 {
		t.Fatalf("reset api_slots = %v", resetResp.Values)
	}
	if resetResp.Revision < 1 || resetResp.CatalogHash != defaults.CatalogHash {
		t.Fatalf("reset metadata = %+v", resetResp)
	}
	resetDefaults := getDefaults(t, h, client)
	if resetDefaults.Skipped {
		t.Fatal("reset did not clear skip marker")
	}
	for _, p := range resetDefaults.Provenance {
		if p.Status != "seeded" {
			t.Fatalf("post-reset provenance %s/%s = %q", p.Unit, p.Path, p.Status)
		}
	}

	// Unauthenticated profile routes are rejected.
	resp = h.jsonReq(t, newRawClient(), http.MethodGet, "/profile/config", nil)
	resp.expect(t, http.StatusUnauthorized)
}
