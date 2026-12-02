// HTTP route tests.
package httpapi_test

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

// TestAPIConnectionRoutes walks api + connection CRUD and conflicts.
func TestAPIConnectionRoutes(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	res := doJSON(t, http.MethodPost, ts.URL+"/apis",
		`{"connection":"https://api.openai.com/v1","protocol":"openai"}`)
	defer res.Body.Close()
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("create api status = %d", res.StatusCode)
	}
	createdAPI := decodeBody(t, res)

	res2 := doJSON(t, http.MethodPost, ts.URL+"/connections",
		`{"name":"gpt-4o","api_id":1,"config":{"model":"gpt-4o"}}`)
	res2.Body.Close()
	if res2.StatusCode != http.StatusCreated {
		t.Fatalf("create connection status = %d", res2.StatusCode)
	}

	// Delete api with connections -> 409.
	if r := doJSON(t, http.MethodDelete, ts.URL+"/apis/1", ""); r.StatusCode != http.StatusConflict {
		r.Body.Close()
		t.Fatalf("delete referenced api status = %d, want 409", r.StatusCode)
	} else {
		r.Body.Close()
	}

	// Get + list.
	res3 := doJSON(t, http.MethodGet, ts.URL+"/apis", "")
	defer res3.Body.Close()
	body3 := decodeBody(t, res3)
	apis, _ := body3["apis"].([]any)
	if len(apis) != 1 {
		t.Fatalf("apis = %d, want 1", len(apis))
	}
	id := int64(createdAPI["id"].(float64))

	res4 := doJSON(t, http.MethodGet, ts.URL+"/apis/"+itoa(id)+"/connections", "")
	defer res4.Body.Close()
	body4 := decodeBody(t, res4)
	conns, _ := body4["connections"].([]any)
	if len(conns) != 1 {
		t.Fatalf("api connections = %d, want 1", len(conns))
	}

	// Filter by api_id on the global list.
	res5 := doJSON(t, http.MethodGet, ts.URL+"/connections?api_id=1", "")
	defer res5.Body.Close()
	body5 := decodeBody(t, res5)
	if filtered, _ := body5["connections"].([]any); len(filtered) != 1 {
		t.Fatalf("filtered connections = %d", len(filtered))
	}

	// Patch api + connection.
	res6 := doJSON(t, http.MethodPatch, ts.URL+"/apis/1", `{"connection":"https://relay/v1"}`)
	res6.Body.Close()
	if res6.StatusCode != http.StatusOK {
		t.Fatalf("patch api status = %d", res6.StatusCode)
	}
	res7 := doJSON(t, http.MethodPatch, ts.URL+"/connections/1", `{"name":"gpt-4o-mini"}`)
	res7.Body.Close()
	if res7.StatusCode != http.StatusOK {
		t.Fatalf("patch connection status = %d", res7.StatusCode)
	}

	// Delete connection, then api.
	if r := doJSON(t, http.MethodDelete, ts.URL+"/connections/1", ""); r.StatusCode != http.StatusNoContent {
		r.Body.Close()
		t.Fatalf("delete connection status = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodDelete, ts.URL+"/apis/1", ""); r.StatusCode != http.StatusNoContent {
		r.Body.Close()
		t.Fatalf("delete api status = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodGet, ts.URL+"/apis/1", ""); r.StatusCode != http.StatusNotFound {
		r.Body.Close()
		t.Fatalf("get deleted api status = %d, want 404", r.StatusCode)
	} else {
		r.Body.Close()
	}
}

// TestAPIUpstreamProviders pins the cached aggregate-router provider list.
func TestAPIUpstreamProviders(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	fetches := 0
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/providers" {
			http.NotFound(w, r)
			return
		}
		fetches++
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[{"slug":"openai","name":"OpenAI"},{"slug":"anthropic","name":"Anthropic"}]}`))
	}))
	t.Cleanup(provider.Close)

	create := `{"connection":"` + provider.URL + `","protocol":"openrouter","config":{"auth_scheme":"none"}}`
	if r := doJSON(t, http.MethodPost, ts.URL+"/apis", create); r.StatusCode != http.StatusCreated {
		r.Body.Close()
		t.Fatalf("create api = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}

	for attempt := 0; attempt < 2; attempt++ {
		res := doJSON(t, http.MethodGet, ts.URL+"/apis/1/providers", "")
		if res.StatusCode != http.StatusOK {
			res.Body.Close()
			t.Fatalf("providers status = %d", res.StatusCode)
		}
		body := decodeBody(t, res)
		res.Body.Close()
		providers, _ := body["providers"].([]any)
		if len(providers) != 2 {
			t.Fatalf("providers = %v, want 2", body["providers"])
		}
		first, _ := providers[0].(map[string]any)
		if first["id"] != "anthropic" {
			t.Fatalf("first provider = %v, want sorted anthropic", providers[0])
		}
	}
	if fetches != 1 {
		t.Fatalf("provider fetches = %d, want cached second read", fetches)
	}

	// Direct OpenAI rows have no selector; the route answers an empty list.
	if r := doJSON(t, http.MethodPost, ts.URL+"/apis",
		`{"connection":"https://api.openai.com/v1","protocol":"openai"}`); r.StatusCode != http.StatusCreated {
		r.Body.Close()
		t.Fatalf("create openai api = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}
	res := doJSON(t, http.MethodGet, ts.URL+"/apis/2/providers", "")
	body := decodeBody(t, res)
	res.Body.Close()
	if providers, _ := body["providers"].([]any); len(providers) != 0 {
		t.Fatalf("direct protocol providers = %v", body["providers"])
	}

	// An aggregate router that cannot enumerate still answers 200 with a
	// warning, so the editor remains usable.
	broken := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	t.Cleanup(broken.Close)
	if r := doJSON(t, http.MethodPost, ts.URL+"/apis",
		`{"connection":"`+broken.URL+`","protocol":"openrouter","config":{"auth_scheme":"none"}}`); r.StatusCode != http.StatusCreated {
		r.Body.Close()
		t.Fatalf("create broken api = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}
	res = doJSON(t, http.MethodGet, ts.URL+"/apis/3/providers", "")
	body = decodeBody(t, res)
	res.Body.Close()
	if providers, _ := body["providers"].([]any); len(providers) != 0 || body["error"] == "" {
		t.Fatalf("failed provider list = %v", body)
	}
}

// TestAPIModelsAndConnectionTest pins provider discovery + the tiny
// connection test against an OpenAI-compatible mock provider.
func TestAPIModelsAndConnectionTest(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/models":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"data":[{"id":"mock-b"},{"id":"mock-a","owned_by":"mock"}]}`))
		case "/chat/completions":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":"pong"}}]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(provider.Close)

	create := `{"connection":"` + provider.URL + `","protocol":"openai","config":{"auth_scheme":"none"}}`
	if r := doJSON(t, http.MethodPost, ts.URL+"/apis", create); r.StatusCode != http.StatusCreated {
		r.Body.Close()
		t.Fatalf("create api = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}

	res := doJSON(t, http.MethodGet, ts.URL+"/apis/1/models", "")
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("models status = %d", res.StatusCode)
	}
	body := decodeBody(t, res)
	res.Body.Close()
	models, _ := body["models"].([]any)
	if len(models) != 2 {
		t.Fatalf("models = %v, want 2", body["models"])
	}
	first, _ := models[0].(map[string]any)
	if first["id"] != "mock-a" {
		t.Fatalf("first model = %v, want sorted mock-a", models[0])
	}

	if r := doJSON(t, http.MethodPost, ts.URL+"/connections",
		`{"name":"mock","api_id":1,"config":{"model":"mock-a"}}`); r.StatusCode != http.StatusCreated {
		r.Body.Close()
		t.Fatalf("create connection = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}

	res2 := doJSON(t, http.MethodPost, ts.URL+"/connections/1/test", "")
	if res2.StatusCode != http.StatusOK {
		res2.Body.Close()
		t.Fatalf("test status = %d", res2.StatusCode)
	}
	testBody := decodeBody(t, res2)
	res2.Body.Close()
	if testBody["ok"] != true || testBody["model"] != "mock-a" || testBody["reply"] != "pong" {
		t.Fatalf("test result = %v", testBody)
	}
}
