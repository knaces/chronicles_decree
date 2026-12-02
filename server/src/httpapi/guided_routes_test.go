package httpapi_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"chronicles-decree/server/src/httpapi"
	"chronicles-decree/server/src/seed"
	"chronicles-decree/server/src/user"
)

const guidedUniverseJSON = `{"name":"7L7_Glass Harbor","note":"n","tags":["mystery"],
	"instructions":[{"name":"core","note":"n","instructions":"Keep the harbor moving.","required":true}],
	"post_instructions":[{"name":"guard","instructions":"End on a hook.","required":true}],
	"scenarios":[{"name":"low_tide","note":"n","instruction":"Fog.","first_messages":["The bell rings."]}]}`

const guidedCharacterJSON = `{"name":"7L7_Noor","note":"n","tags":["calm"],
	"description":{"content":"A patient harbor pilot."},"notes":{"content":"Checks the tide twice."}}`

const guidedScenarioJSON = `{"name":"fogbound_arrival","note":"n","instruction":"Fog crawls over the pier.","first_messages":["The bell rings."]}`

const guidedScenarioRequest = `{"kind":"scenario","input":"a fogbound arrival","connection_id":1,"scenario":{
	"universe":{"name":"7L7_Glass Harbor","instructions":[{"name":"core","instructions":"Keep the harbor moving."}],"post_instructions":[]},
	"lore":{"bell":{"description":"The bell rings before storms."}},
	"characters":[{"name":"Mira","description":{"content":"The harbor pilot."},"notes":{}}],
	"examples":[{"name":"low_tide","instruction":"Fog.","first_messages":["The bell rings."]}],
	"include_lore":true,"include_characters":true,
	"taken_names":["core","low_tide"]}}`

// TestGuidedCardGeneration pins the prompt hand-off (design purpose +
// structure + user brief), the validated draft response, and the 422 path for
// unusable model output.
func TestGuidedCardGeneration(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	var mu sync.Mutex
	var lastRequest string
	calls := 0
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		mu.Lock()
		calls++
		lastRequest = string(raw)
		if strings.Contains(string(raw), "provider fail") {
			mu.Unlock()
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		payload := guidedUniverseJSON
		if strings.Contains(string(raw), "glass character") {
			payload = guidedCharacterJSON
		}
		if strings.Contains(string(raw), "fogbound arrival") {
			payload = guidedScenarioJSON
		}
		if strings.Contains(string(raw), "greeting test") {
			payload = `{"first_messages":["The bell rings.","The lamp is out."]}`
		}
		if strings.Contains(string(raw), "give me nonsense") {
			payload = "I cannot do that."
		}
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []any{map[string]any{
				"message": map[string]any{"role": "assistant", "content": payload},
			}},
		})
	}))
	t.Cleanup(provider.Close)

	if r := doJSON(t, http.MethodPost, ts.URL+"/apis",
		`{"connection":"`+provider.URL+`","protocol":"openai","config":{"auth_scheme":"none"}}`); r.StatusCode != http.StatusCreated {
		r.Body.Close()
		t.Fatalf("create api = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodPost, ts.URL+"/connections",
		`{"name":"guided","api_id":1,"config":{"model":"mock","params":{"chat":{"context_size":32000,"temperature":0.31,"max_tokens":1536,"stream":false}}}}`); r.StatusCode != http.StatusCreated {
		r.Body.Close()
		t.Fatalf("create connection = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}

	// Universe draft.
	res := doJSON(t, http.MethodPost, ts.URL+"/guided/card",
		`{"kind":"universe","input":"a fog-bound glass harbor with a missing lighthouse keeper","connection_id":1}`)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("guided universe = %d", res.StatusCode)
	}
	body := decodeBody(t, res)
	res.Body.Close()
	if body["kind"] != "universe" || body["name"] != "Glass Harbor" {
		t.Fatalf("guided result = %v", body)
	}
	if body["universe"] == nil {
		t.Fatal("guided result has no universe")
	}
	mu.Lock()
	request := lastRequest
	mu.Unlock()
	for _, want := range []string{
		"chronicles decree universe", "target output format", "glass harbor",
	} {
		if !strings.Contains(strings.ToLower(request), strings.ToLower(want)) {
			t.Fatalf("provider request missing %q: %s", want, request)
		}
	}
	// Guided generation inherits the connection's chat options instead of
	// inventing a cap or sampling override.
	var sent map[string]any
	if err := json.Unmarshal([]byte(request), &sent); err != nil {
		t.Fatalf("decode provider request: %v", err)
	}
	if sent["max_tokens"] != float64(1536) {
		t.Fatalf("provider max_tokens = %v, want 1536", sent["max_tokens"])
	}
	if sent["temperature"] != 0.31 {
		t.Fatalf("provider temperature = %v, want 0.31", sent["temperature"])
	}
	if sent["stream"] != false {
		t.Fatalf("provider stream = %v, want false", sent["stream"])
	}

	// A connection with no configured output cap sends no cap at all; guided
	// must not inject a fixed reserve of its own.
	if r := doJSON(t, http.MethodPost, ts.URL+"/connections",
		`{"name":"guided-default","api_id":1,"config":{"model":"mock","params":{"chat":{"context_size":32000,"stream":false}}}}`); r.StatusCode != http.StatusCreated {
		r.Body.Close()
		t.Fatalf("create default connection = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}
	res = doJSON(t, http.MethodPost, ts.URL+"/guided/card",
		`{"kind":"greeting","input":"greeting test","connection_id":2,"greeting":{"universe":{"name":"7L7_Glass Harbor"},"scenario":{"name":"low_tide","instruction":"Fog."}}}`)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("guided greeting without cap = %d", res.StatusCode)
	}
	res.Body.Close()
	mu.Lock()
	request = lastRequest
	mu.Unlock()
	var bare map[string]any
	if err := json.Unmarshal([]byte(request), &bare); err != nil {
		t.Fatalf("decode default provider request: %v", err)
	}
	if _, ok := bare["max_tokens"]; ok {
		t.Fatalf("guided injected max_tokens without a connection cap: %v", bare["max_tokens"])
	}
	if _, ok := bare["max_completion_tokens"]; ok {
		t.Fatalf("guided injected max_completion_tokens without a connection cap: %v", bare["max_completion_tokens"])
	}

	// Character draft.
	res = doJSON(t, http.MethodPost, ts.URL+"/guided/card",
		`{"kind":"character","input":"a glass character, a patient harbor pilot","connection_id":1}`)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("guided character = %d", res.StatusCode)
	}
	body = decodeBody(t, res)
	res.Body.Close()
	if body["kind"] != "character" || body["name"] != "Noor" || body["character"] == nil {
		t.Fatalf("guided character result = %v", body)
	}

	// Scenario draft: the request carries the references, schematic, brief,
	// and closing purpose in order; the result is a validated scenario.
	res = doJSON(t, http.MethodPost, ts.URL+"/guided/card", guidedScenarioRequest)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("guided scenario = %d", res.StatusCode)
	}
	body = decodeBody(t, res)
	res.Body.Close()
	if body["kind"] != "scenario" || body["name"] != "fogbound_arrival" || body["scenario"] == nil {
		t.Fatalf("guided scenario result = %v", body)
	}
	mu.Lock()
	request = lastRequest
	mu.Unlock()
	order := []string{
		"# TASK: GENERATE ONE SCENARIO",
		"## 3. TARGET OUTPUT FORMAT",
		"### Universe Name",
		"### Lorebook Context",
		"### Character Context",
		"## 5. EXAMPLES",
		"### User Request",
	}
	last := -1
	for _, want := range order {
		index := strings.Index(request, want)
		if index < 0 {
			t.Fatalf("scenario request missing %q: %s", want, request)
		}
		if index <= last {
			t.Fatalf("scenario request out of order at %q: %s", want, request)
		}
		last = index
	}
	for _, want := range []string{"Keep the harbor moving.", "The bell rings before storms.", "The harbor pilot.", "a fogbound arrival"} {
		if !strings.Contains(request, want) {
			t.Fatalf("scenario request missing %q: %s", want, request)
		}
	}

	// Preview counts the same payload without calling the provider.
	mu.Lock()
	before := calls
	mu.Unlock()
	res = doJSON(t, http.MethodPost, ts.URL+"/guided/preview", guidedScenarioRequest)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("guided preview = %d", res.StatusCode)
	}
	preview := decodeBody(t, res)
	res.Body.Close()
	if tokens, _ := preview["tokens"].(float64); tokens <= 0 {
		t.Fatalf("preview tokens = %v", preview["tokens"])
	}
	if size, _ := preview["context_size"].(float64); size != 32000 {
		t.Fatalf("preview context_size = %v", preview["context_size"])
	}
	if cap, _ := preview["output_cap"].(float64); cap != 1536 {
		t.Fatalf("preview output_cap = %v, want 1536", preview["output_cap"])
	}
	if sections, _ := preview["sections"].([]any); len(sections) != 2 {
		t.Fatalf("preview sections = %v", preview["sections"])
	}
	mu.Lock()
	after := calls
	mu.Unlock()
	if after != before {
		t.Fatalf("preview called the provider (%d -> %d)", before, after)
	}

	// Greeting scope: one compact artifact, no scenario parse.
	res = doJSON(t, http.MethodPost, ts.URL+"/guided/card",
		`{"kind":"greeting","input":"greeting test","connection_id":1,"greeting":{"universe":{"name":"7L7_Glass Harbor"},"scenario":{"name":"low_tide","instruction":"Fog."},"existing":["The bell rings."]}}`)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("guided greeting = %d", res.StatusCode)
	}
	body = decodeBody(t, res)
	res.Body.Close()
	if body["kind"] != "greeting" {
		t.Fatalf("greeting result = %v", body)
	}
	if greetings, _ := body["greetings"].([]any); len(greetings) != 2 {
		t.Fatalf("greeting list = %v", body["greetings"])
	}

	// Guides are profile-editable: the shipped seed is the base, a PUT saves
	// one scope, and a DELETE restores the seed.
	res = doJSON(t, http.MethodGet, ts.URL+"/guided", "")
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("get guided = %d", res.StatusCode)
	}
	guideBody := decodeBody(t, res)
	res.Body.Close()
	if guideBody["catalog"] == nil {
		t.Fatalf("guided catalog missing: %v", guideBody)
	}
	scopes, _ := guideBody["scopes"].([]any)
	if len(scopes) != 3 {
		t.Fatalf("guided scopes = %v", scopes)
	}
	for _, raw := range scopes {
		scope, _ := raw.(map[string]any)
		if scope["custom"] == true {
			t.Fatalf("fresh guide should read as seeded: %v", scope)
		}
	}
	res = doJSON(t, http.MethodPut, ts.URL+"/guided/scenario",
		`{"template":"CUSTOM\n{{scenario_schema}}\n{{IF UR:## Ask}}","schema":"{\"name\":\"x\"}"}`)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("put guided = %d", res.StatusCode)
	}
	putBody := decodeBody(t, res)
	res.Body.Close()
	if putBody["custom"] != true || !strings.Contains(putBody["template"].(string), "CUSTOM") {
		t.Fatalf("saved guide = %v", putBody)
	}
	res = doJSON(t, http.MethodDelete, ts.URL+"/guided/scenario", "")
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("delete guided = %d", res.StatusCode)
	}
	resetBody := decodeBody(t, res)
	res.Body.Close()
	if resetBody["custom"] == true {
		t.Fatalf("reset guide still custom: %v", resetBody)
	}

	// Unusable output is a 422 with the raw text, never a half-valid draft.
	res = doJSON(t, http.MethodPost, ts.URL+"/guided/card",
		`{"kind":"universe","input":"give me nonsense","connection_id":1}`)
	if res.StatusCode != http.StatusUnprocessableEntity {
		res.Body.Close()
		t.Fatalf("invalid output = %d, want 422", res.StatusCode)
	}
	body = decodeBody(t, res)
	res.Body.Close()
	if body["code"] != "guided_invalid" || body["raw"] == "" {
		t.Fatalf("invalid output body = %v", body)
	}

	// A provider failure is the standard upstream code, not a feature-local one.
	res = doJSON(t, http.MethodPost, ts.URL+"/guided/card",
		`{"kind":"universe","input":"provider fail","connection_id":1}`)
	if res.StatusCode != http.StatusBadGateway {
		res.Body.Close()
		t.Fatalf("provider failure = %d, want 502", res.StatusCode)
	}
	body = decodeBody(t, res)
	res.Body.Close()
	if body["code"] != "upstream" {
		t.Fatalf("provider failure code = %v, want upstream", body["code"])
	}
}

// TestGuidedScopeSeedReset pins the value-based custom flag and the seeded
// reset path: a fresh seeded profile reads as seeded, an edit reads as custom,
// and DELETE reimports only that scope's template/schema leaves.
func TestGuidedScopeSeedReset(t *testing.T) {
	t.Parallel()
	deps := newTestDeps(t, writeFixtureTree(t))
	deps.Seeds = seed.New(deps.Defaults, deps.Store, deps.Users)
	ctx := context.Background()
	if _, err := deps.Users.Update(ctx, user.Profile{Name: "Tester"}); err != nil {
		t.Fatalf("profile: %v", err)
	}
	if err := deps.Seeds.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}
	mux := http.NewServeMux()
	httpapi.Mount(mux, deps)
	ts := httptest.NewServer(mux)
	t.Cleanup(ts.Close)

	readScope := func(kind string) map[string]any {
		t.Helper()
		res := doJSON(t, http.MethodGet, ts.URL+"/guided", "")
		if res.StatusCode != http.StatusOK {
			res.Body.Close()
			t.Fatalf("get guided = %d", res.StatusCode)
		}
		body := decodeBody(t, res)
		res.Body.Close()
		scopes, _ := body["scopes"].([]any)
		for _, raw := range scopes {
			scope, _ := raw.(map[string]any)
			if scope["kind"] == kind {
				return scope
			}
		}
		t.Fatalf("scope %q missing: %v", kind, body)
		return nil
	}
	putGuide := func(kind, template, schema string) map[string]any {
		t.Helper()
		payload, _ := json.Marshal(map[string]string{"template": template, "schema": schema})
		res := doJSON(t, http.MethodPut, ts.URL+"/guided/"+kind, string(payload))
		if res.StatusCode != http.StatusOK {
			res.Body.Close()
			t.Fatalf("put %s = %d", kind, res.StatusCode)
		}
		body := decodeBody(t, res)
		res.Body.Close()
		return body
	}

	if scope := readScope("scenario"); scope["custom"] == true {
		t.Fatalf("fresh seeded guide reported custom: %v", scope)
	}

	putGuide("universe", "UNIVERSE EDIT\n{{universe_schema}}", `{"name":"u"}`)
	if scope := putGuide("scenario", "SCENARIO EDIT\n{{scenario_schema}}", `{"name":"s"}`); scope["custom"] != true {
		t.Fatalf("edited guide should report custom: %v", scope)
	}

	// Reset only the scenario leaves; the universe edit must survive.
	res := doJSON(t, http.MethodDelete, ts.URL+"/guided/scenario", "")
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("delete guided = %d", res.StatusCode)
	}
	reset := decodeBody(t, res)
	res.Body.Close()
	if reset["custom"] == true {
		t.Fatalf("reset guide still custom: %v", reset)
	}
	if got := reset["template"].(string); got != deps.Seeds.GuidedDefaults().Scenario.Template {
		t.Fatalf("reset template = %q, want shipped", got)
	}
	universe := readScope("universe")
	if universe["custom"] != true || !strings.Contains(universe["template"].(string), "UNIVERSE EDIT") {
		t.Fatalf("scoped reset touched another guide: %v", universe)
	}

	list, err := deps.Seeds.List(ctx)
	if err != nil {
		t.Fatalf("list seeds: %v", err)
	}
	guidedStatus := seed.Status{}
	for _, status := range list {
		if status.ID == "guided" {
			guidedStatus = status
		}
	}
	for _, field := range guidedStatus.EditedFields {
		if strings.HasPrefix(field, "scenario.") {
			t.Fatalf("scenario leaves still edited after reset: %v", guidedStatus.EditedFields)
		}
	}
	if !strings.Contains(strings.Join(guidedStatus.EditedFields, ","), "universe.template") {
		t.Fatalf("universe edit should remain in provenance: %v", guidedStatus.EditedFields)
	}

	if scope := putGuide("universe", deps.Seeds.GuidedDefaults().Universe.Template, deps.Seeds.GuidedDefaults().Universe.Schema); scope["custom"] == true {
		t.Fatalf("restored universe still custom: %v", scope)
	}
	list, err = deps.Seeds.List(ctx)
	if err != nil {
		t.Fatalf("list seeds after restore: %v", err)
	}
	for _, status := range list {
		if status.ID == "guided" && (status.Status != "seeded" || len(status.EditedFields) != 0) {
			t.Fatalf("guided provenance after restore = %+v", status)
		}
	}
}
