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
