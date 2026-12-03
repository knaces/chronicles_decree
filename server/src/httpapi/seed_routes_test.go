package httpapi_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/httpapi"
	"chronicles-decree/server/src/seed"
	"chronicles-decree/server/src/user"
)

func seedCatalog() defaults.Defaults {
	return defaults.Defaults{User: defaults.User{
		PartyGeneration: defaults.PartyGeneration{Single: "PARTY SINGLE"},
		DB:              "DB INSTRUCTION",
	}, Profile: defaults.ProfileSeeds{
		Party: defaults.PartySeed{
			Enabled: true, PartyResponse: "grouped", UniverseResponse: "user",
			Sort: "position", GroupConnection: "party", ChainLimit: 4, Display: "both",
		},
		Image: defaults.ImageSeed{
			Focus: "free", MaxTokens: 4000, MaxTurns: 8,
			Width: 1024, Height: 1024, Steps: 28, CFG: 6.5,
		},
		History: defaults.HistorySeed{
			MainTurns: 200, OlderTurns: 100, MainImages: 50, OlderImages: 50,
			DefaultFilter: "all",
		},
		Generation: defaults.GenerationSeed{
			GlobalQueueMax: 32, PerChatQueueMax: 32,
			Adaptive: defaults.AdaptiveSeed{
				Enabled: true, MinConcurrency: 1, PoolMax: 32,
				IncrementTimerSecs: 60, InitialCooldownSecs: 5,
				MaxCooldownSecs: 60, MaxRetryWaitSecs: 60, MaxAttempts: 5,
			},
		},
	}}
}

// TestProfileSeedRoutes pins the seed provenance view and the scoped reimport:
// the route resets only the selected unit, previews without writing, and maps
// validation failures to 400.
func TestProfileSeedRoutes(t *testing.T) {
	t.Parallel()
	deps := newTestDeps(t, writeFixtureTree(t))
	deps.Seeds = seed.New(seedCatalog(), deps.Store, deps.Users)
	ctx := context.Background()
	if _, err := deps.Users.Update(ctx, user.Profile{Name: "User"}); err != nil {
		t.Fatalf("profile: %v", err)
	}
	if err := deps.Seeds.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}

	mux := http.NewServeMux()
	httpapi.Mount(mux, deps)
	ts := httptest.NewServer(mux)
	defer ts.Close()

	res := doJSON(t, http.MethodGet, ts.URL+"/profile/seeds", "")
	if res.StatusCode != http.StatusOK {
		t.Fatalf("list seeds = %d", res.StatusCode)
	}
	body := decodeBody(t, res)
	list, _ := body["seeds"].([]any)
	if len(list) != 12 {
		t.Fatalf("seeds = %#v", body["seeds"])
	}

	// A partial domain write must keep the seeded siblings (deep merge) and
	// mark only the edited unit.
	if res := doJSON(t, http.MethodPatch, ts.URL+"/user", `{"config":{"image":{"image_steps":40}}}`); res.StatusCode != http.StatusOK {
		t.Fatalf("patch user = %d", res.StatusCode)
	}
	res = doJSON(t, http.MethodGet, ts.URL+"/profile/seeds", "")
	body = decodeBody(t, res)
	for _, raw := range body["seeds"].([]any) {
		entry := raw.(map[string]any)
		if entry["id"] != "image" {
			continue
		}
		if entry["status"] != "edited" {
			t.Fatalf("image status = %v", entry["status"])
		}
		fields, _ := entry["edited_fields"].([]any)
		if len(fields) != 1 || fields[0] != "image_steps" {
			t.Fatalf("edited fields = %#v", fields)
		}
	}

	// Preview does not write.
	res = doJSON(t, http.MethodPost, ts.URL+"/profile/seeds/reimport", `{"ids":["image"],"mode":"skip"}`)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("preview = %d", res.StatusCode)
	}
	body = decodeBody(t, res)
	if skipped, _ := body["report"].(map[string]any)["skipped"].([]any); len(skipped) != 1 {
		t.Fatalf("preview report = %#v", body["report"])
	}

	// Accept resets only the selected unit.
	res = doJSON(t, http.MethodPost, ts.URL+"/profile/seeds/reimport", `{"ids":["image"],"mode":"accept"}`)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("reimport = %d", res.StatusCode)
	}
	res = doJSON(t, http.MethodGet, ts.URL+"/user", "")
	profile := decodeBody(t, res)
	image := profile["config"].(map[string]any)["image"].(map[string]any)
	if image["image_steps"] != float64(28) {
		t.Fatalf("image_steps = %#v", image["image_steps"])
	}
	if image["image_width"] != float64(1024) {
		t.Fatalf("sibling lost: %#v", image)
	}

	if res := doJSON(t, http.MethodPost, ts.URL+"/profile/seeds/reimport", `{"ids":["nope"],"mode":"accept"}`); res.StatusCode != http.StatusBadRequest {
		t.Fatalf("unknown id = %d", res.StatusCode)
	}
	if res := doJSON(t, http.MethodPost, ts.URL+"/profile/seeds/reimport", `{"ids":[],"mode":"bogus"}`); res.StatusCode != http.StatusBadRequest {
		t.Fatalf("bad mode = %d", res.StatusCode)
	}
}

// TestProfileSeedFieldReimportRoute pins the per-field reset over HTTP: one
// leaf returns to the catalog, an edited sibling survives, and the list keeps
// reporting the survivor with its shipped baseline.
func TestProfileSeedFieldReimportRoute(t *testing.T) {
	t.Parallel()
	deps := newTestDeps(t, writeFixtureTree(t))
	deps.Seeds = seed.New(seedCatalog(), deps.Store, deps.Users)
	ctx := context.Background()
	if _, err := deps.Users.Update(ctx, user.Profile{Name: "User"}); err != nil {
		t.Fatalf("profile: %v", err)
	}
	if err := deps.Seeds.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}
	mux := http.NewServeMux()
	httpapi.Mount(mux, deps)
	ts := httptest.NewServer(mux)
	defer ts.Close()

	if res := doJSON(t, http.MethodPatch, ts.URL+"/user",
		`{"config":{"image":{"image_steps":40,"image_width":768}}}`); res.StatusCode != http.StatusOK {
		t.Fatalf("patch user = %d", res.StatusCode)
	}
	res := doJSON(t, http.MethodPost, ts.URL+"/profile/seeds/reimport",
		`{"ids":["image"],"fields":{"image":["image_steps"]},"mode":"accept"}`)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("field reimport = %d", res.StatusCode)
	}
	body := decodeBody(t, res)
	updated, _ := body["report"].(map[string]any)["updated"].([]any)
	if len(updated) != 1 || updated[0] != "image" {
		t.Fatalf("report = %#v", body["report"])
	}

	res = doJSON(t, http.MethodGet, ts.URL+"/user", "")
	profile := decodeBody(t, res)
	image := profile["config"].(map[string]any)["image"].(map[string]any)
	if image["image_steps"] != float64(28) || image["image_width"] != float64(768) {
		t.Fatalf("image after reset = %#v", image)
	}

	res = doJSON(t, http.MethodGet, ts.URL+"/profile/seeds", "")
	body = decodeBody(t, res)
	for _, raw := range body["seeds"].([]any) {
		entry := raw.(map[string]any)
		if entry["id"] != "image" {
			continue
		}
		fields, _ := entry["edited_fields"].([]any)
		if len(fields) != 1 || fields[0] != "image_width" {
			t.Fatalf("edited fields = %#v", entry["edited_fields"])
		}
		diff, _ := entry["diff"].([]any)
		if len(diff) != 1 {
			t.Fatalf("edited diff = %#v", entry["diff"])
		}
		field := diff[0].(map[string]any)
		if field["field"] != "image_width" || field["shipped"] != float64(1024) || field["current"] != float64(768) {
			t.Fatalf("edited diff field = %#v", field)
		}
	}

	if res := doJSON(t, http.MethodPost, ts.URL+"/profile/seeds/reimport",
		`{"ids":["image"],"fields":{"image":["nope"]},"mode":"accept"}`); res.StatusCode != http.StatusBadRequest {
		t.Fatalf("unknown field = %d", res.StatusCode)
	}
	if res := doJSON(t, http.MethodPost, ts.URL+"/profile/seeds/reimport",
		`{"ids":["image"],"fields":{"party":["enabled"]},"mode":"accept"}`); res.StatusCode != http.StatusBadRequest {
		t.Fatalf("unselected fields = %d", res.StatusCode)
	}
}

// TestProfileSeedUpdateRoutes pins the proactive update prompt over HTTP: the
// list reports the catalog version and diff, Skip persists the decision in
// user.config, and a later prompt is suppressed for the same version.
func TestProfileSeedUpdateRoutes(t *testing.T) {
	t.Parallel()
	deps := newTestDeps(t, writeFixtureTree(t))
	ctx := context.Background()
	if _, err := deps.Users.Update(ctx, user.Profile{Name: "User"}); err != nil {
		t.Fatalf("profile: %v", err)
	}
	base := seed.New(seedCatalog(), deps.Store, deps.Users)
	if err := base.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}
	newer := seedCatalog()
	newer.Profile.Image.Steps = 30
	deps.Seeds = seed.New(newer, deps.Store, deps.Users)

	mux := http.NewServeMux()
	httpapi.Mount(mux, deps)
	ts := httptest.NewServer(mux)
	defer ts.Close()

	res := doJSON(t, http.MethodGet, ts.URL+"/profile/seeds", "")
	if res.StatusCode != http.StatusOK {
		t.Fatalf("list seeds = %d", res.StatusCode)
	}
	body := decodeBody(t, res)
	update := body["update"].(map[string]any)
	if update["prompt"] != true {
		t.Fatalf("update = %#v", update)
	}
	outdated, _ := update["outdated"].([]any)
	if len(outdated) != 1 || outdated[0] != "image" {
		t.Fatalf("outdated = %#v", update["outdated"])
	}
	var image map[string]any
	for _, raw := range body["seeds"].([]any) {
		entry := raw.(map[string]any)
		if entry["id"] == "image" {
			image = entry
		}
	}
	if image == nil {
		t.Fatal("image seed missing")
	}
	diff, _ := image["diff"].([]any)
	if len(diff) != 1 {
		t.Fatalf("image diff = %#v", image["diff"])
	}
	field := diff[0].(map[string]any)
	if field["field"] != "image_steps" || field["shipped"] != float64(30) || field["current"] != float64(28) {
		t.Fatalf("image diff field = %#v", field)
	}

	res = doJSON(t, http.MethodPost, ts.URL+"/profile/seeds/skip", "")
	if res.StatusCode != http.StatusOK {
		t.Fatalf("skip = %d", res.StatusCode)
	}
	body = decodeBody(t, res)
	update = body["update"].(map[string]any)
	if update["prompt"] != false || update["skipped_version"] != update["catalog_version"] {
		t.Fatalf("skip update = %#v", update)
	}
	res = doJSON(t, http.MethodGet, ts.URL+"/user", "")
	profile := decodeBody(t, res)
	config := profile["config"].(map[string]any)
	if config["seed_update_skipped"] != update["catalog_version"] {
		t.Fatalf("skip marker = %#v", config["seed_update_skipped"])
	}

	res = doJSON(t, http.MethodGet, ts.URL+"/profile/seeds", "")
	body = decodeBody(t, res)
	if body["update"].(map[string]any)["prompt"] != false {
		t.Fatalf("prompt repeated after skip: %#v", body["update"])
	}
}

// TestEffectiveConfig pins the server-owned editor defaults: the profile value
// is returned from the same resolver the request path uses, an edit is visible,
// and a seeded value is reported with provenance.
func TestEffectiveConfig(t *testing.T) {
	t.Parallel()
	deps := newTestDeps(t, writeFixtureTree(t))
	deps.Seeds = seed.New(seedCatalog(), deps.Store, deps.Users)
	ctx := context.Background()
	if _, err := deps.Users.Update(ctx, user.Profile{Name: "User"}); err != nil {
		t.Fatalf("profile: %v", err)
	}
	if err := deps.Seeds.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}
	mux := http.NewServeMux()
	httpapi.Mount(mux, deps)
	ts := httptest.NewServer(mux)
	defer ts.Close()

	res := doJSON(t, http.MethodGet, ts.URL+"/profile/effective", "")
	if res.StatusCode != http.StatusOK {
		t.Fatalf("effective = %d", res.StatusCode)
	}
	body := decodeBody(t, res)
	image := body["image"].(map[string]any)
	if image["image_width"] != float64(1024) || image["image_steps"] != float64(28) {
		t.Fatalf("image = %#v", image)
	}
	history := body["history"].(map[string]any)
	if history["main_turns"] != float64(200) {
		t.Fatalf("history = %#v", history)
	}
	party := body["party"].(map[string]any)
	if party["party_response"] != "grouped" {
		t.Fatalf("party = %#v", party["party_response"])
	}
	shipped := body["defaults"].(map[string]any)["party"].(map[string]any)
	if shipped["display"] != "both" || shipped["chain_limit"] != float64(4) {
		t.Fatalf("shipped party defaults = %#v", shipped)
	}
	imageDefault := body["defaults"].(map[string]any)["image"].(map[string]any)
	if imageDefault["image_width"] != float64(1024) || imageDefault["image_steps"] != float64(28) {
		t.Fatalf("image default block = %#v", imageDefault)
	}
	scroll := body["scroll"].(map[string]any)
	if scroll["turn_grouping"] != "full_round" {
		t.Fatalf("scroll = %#v", scroll["turn_grouping"])
	}
	compression := body["compression"].(map[string]any)
	if compression["profile"] != "balanced" || compression["keep_rate"] != float64(0.65) {
		t.Fatalf("compression = %#v", compression)
	}
	if seeds, _ := body["seeds"].([]any); len(seeds) != 12 {
		t.Fatalf("seeds = %d", len(seeds))
	}

	// Inheritance: an edit is returned; clearing it returns to the default.
	if res := doJSON(t, http.MethodPatch, ts.URL+"/user", `{"config":{"image":{"image_steps":40}}}`); res.StatusCode != http.StatusOK {
		t.Fatalf("patch = %d", res.StatusCode)
	}
	res = doJSON(t, http.MethodGet, ts.URL+"/profile/effective", "")
	body = decodeBody(t, res)
	if got := body["image"].(map[string]any)["image_steps"]; got != float64(40) {
		t.Fatalf("edited image_steps = %v", got)
	}
	if got := body["defaults"].(map[string]any)["image"].(map[string]any)["image_steps"]; got != float64(40) {
		t.Fatalf("image default block did not follow the profile edit = %v", got)
	}
	if res := doJSON(t, http.MethodPatch, ts.URL+"/user", `{"clear":["image.image_steps"]}`); res.StatusCode != http.StatusOK {
		t.Fatalf("clear = %d", res.StatusCode)
	}
	res = doJSON(t, http.MethodGet, ts.URL+"/profile/effective", "")
	body = decodeBody(t, res)
	if got := body["image"].(map[string]any)["image_steps"]; got != float64(28) {
		t.Fatalf("inherited image_steps = %v", got)
	}

	// Each family resolves through its own layer: a profile edit is visible in
	// the effective payload immediately.
	families := `{"config":{"party":{"chain_limit":7},"history":{"main_turns":60},"scroll":{"turn_grouping":"party_rows"},"compressor":{"profile":"strong"}}}`
	if res := doJSON(t, http.MethodPatch, ts.URL+"/user", families); res.StatusCode != http.StatusOK {
		t.Fatalf("patch families = %d", res.StatusCode)
	}
	res = doJSON(t, http.MethodGet, ts.URL+"/profile/effective", "")
	body = decodeBody(t, res)
	if got := body["party"].(map[string]any)["chain_limit"]; got != float64(7) {
		t.Fatalf("party chain_limit = %v", got)
	}
	if got := body["defaults"].(map[string]any)["party"].(map[string]any)["chain_limit"]; got != float64(4) {
		t.Fatalf("shipped chain_limit drifted with the profile = %v", got)
	}
	if got := body["history"].(map[string]any)["main_turns"]; got != float64(60) {
		t.Fatalf("history main_turns = %v", got)
	}
	if got := body["scroll"].(map[string]any)["turn_grouping"]; got != "party_rows" {
		t.Fatalf("scroll turn_grouping = %v", got)
	}
	compression = body["compression"].(map[string]any)
	if compression["profile"] != "strong" || compression["keep_rate"] != float64(0.5) {
		t.Fatalf("compression = %#v", compression)
	}
}
