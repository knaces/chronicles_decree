// HTTP route tests.
package httpapi_test

import (
	"net/http"
	"testing"
)

// TestUserRoutes walks profile get/put.
func TestUserRoutes(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	res := doJSON(t, http.MethodGet, ts.URL+"/user", "")
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("get user status = %d", res.StatusCode)
	}
	if body := decodeBody(t, res); body["name"] != "" {
		t.Fatalf("fresh profile should be empty: %v", body)
	}

	res2 := doJSON(t, http.MethodPut, ts.URL+"/user",
		`{"name":"Knace","note":"meta","config":{"promptbook":["style"]}}`)
	res2.Body.Close()
	if res2.StatusCode != http.StatusOK {
		t.Fatalf("put user status = %d", res2.StatusCode)
	}

	res3 := doJSON(t, http.MethodGet, ts.URL+"/user", "")
	defer res3.Body.Close()
	body3 := decodeBody(t, res3)
	if body3["name"] != "Knace" {
		t.Fatalf("user name = %v", body3["name"])
	}

	if r := doJSON(t, http.MethodPut, ts.URL+"/user", `{"note":"no name"}`); r.StatusCode != http.StatusBadRequest {
		r.Body.Close()
		t.Fatalf("empty name status = %d, want 400", r.StatusCode)
	} else {
		r.Body.Close()
	}
}

// TestProfileResetRoute pins the reset request shape and report.
func TestProfileResetRoute(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	res := doJSON(t, http.MethodPost, ts.URL+"/profile/reset", `{"clear_connections":true}`)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("reset = %d", res.StatusCode)
	}
	body := decodeBody(t, res)
	if body["connections_cleared"] != true {
		t.Fatalf("reset report = %+v", body)
	}
	if res := doJSON(t, http.MethodPost, ts.URL+"/profile/reset", `{"unknown":true}`); res.StatusCode != http.StatusBadRequest {
		res.Body.Close()
		t.Fatalf("strict decode = %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
}

// TestPatchUserMergesConfig pins the sparse write path: two domains saved by
// different windows must both survive, and clear removes only its key.
func TestPatchUserMergesConfig(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	if r := doJSON(t, http.MethodPut, ts.URL+"/user",
		`{"name":"Knace","config":{"compressor":{"enabled":true}}}`); r.StatusCode != http.StatusOK {
		r.Body.Close()
		t.Fatalf("seed profile status = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodPatch, ts.URL+"/user",
		`{"config":{"party":{"enabled":true}}}`); r.StatusCode != http.StatusOK {
		r.Body.Close()
		t.Fatalf("patch status = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}

	res := doJSON(t, http.MethodGet, ts.URL+"/user", "")
	defer res.Body.Close()
	body := decodeBody(t, res)
	config, _ := body["config"].(map[string]any)
	if config["compressor"] == nil || config["party"] == nil {
		t.Fatalf("patch dropped an existing config domain: %v", config)
	}
	if body["name"] != "Knace" {
		t.Fatalf("patch changed the name: %v", body["name"])
	}

	if r := doJSON(t, http.MethodPatch, ts.URL+"/user",
		`{"config":{"history":{"main":10}},"clear":["party"]}`); r.StatusCode != http.StatusOK {
		r.Body.Close()
		t.Fatalf("clear patch status = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}
	res2 := doJSON(t, http.MethodGet, ts.URL+"/user", "")
	defer res2.Body.Close()
	config2, _ := decodeBody(t, res2)["config"].(map[string]any)
	if _, ok := config2["party"]; ok {
		t.Fatalf("clear did not remove the key: %v", config2)
	}
	if config2["history"] == nil || config2["compressor"] == nil {
		t.Fatalf("clear dropped unrelated keys: %v", config2)
	}
}
