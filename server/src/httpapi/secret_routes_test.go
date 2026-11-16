// HTTP route tests.
package httpapi_test

import (
	"net/http"
	"testing"
)

// TestSecretsRoutes walks names-only list, upsert, delete, and the
// referenced-delete conflict.
func TestSecretsRoutes(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	if res := doJSON(t, http.MethodPut, ts.URL+"/secrets/openai", `{"value":"sk-123","account":"WorkEU"}`); res.StatusCode != http.StatusNoContent {
		res.Body.Close()
		t.Fatalf("put secret status = %d, want 204", res.StatusCode)
	} else {
		res.Body.Close()
	}

	res := doJSON(t, http.MethodGet, ts.URL+"/secrets", "")
	defer res.Body.Close()
	body := decodeBody(t, res)
	list, _ := body["secrets"].([]any)
	if len(list) != 1 {
		t.Fatalf("secret list wrong: %v", list)
	}
	entry, _ := list[0].(map[string]any)
	if entry["name"] != "openai" || entry["account"] != "workeu" {
		t.Fatalf("secret entry wrong: %v", entry)
	}

	// Referenced secret cannot be deleted (409).
	if res := doJSON(t, http.MethodPost, ts.URL+"/apis",
		`{"type":"chat","connection":"https://x/v1","protocol":"openai","config":{"secret_name":"openai"}}`); res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create api status = %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
	if res := doJSON(t, http.MethodDelete, ts.URL+"/secrets/openai", ""); res.StatusCode != http.StatusConflict {
		res.Body.Close()
		t.Fatalf("delete referenced secret status = %d, want 409", res.StatusCode)
	} else {
		res.Body.Close()
	}

	// Unknown secret reference in an api -> 400.
	if res := doJSON(t, http.MethodPost, ts.URL+"/apis",
		`{"type":"chat","connection":"https://y/v1","protocol":"openai","config":{"secret_name":"missing"}}`); res.StatusCode != http.StatusBadRequest {
		res.Body.Close()
		t.Fatalf("unknown secret status = %d, want 400", res.StatusCode)
	} else {
		res.Body.Close()
	}

	// Unlink the api, then delete the secret.
	if res := doJSON(t, http.MethodDelete, ts.URL+"/apis/1", ""); res.StatusCode != http.StatusNoContent {
		res.Body.Close()
		t.Fatalf("delete api status = %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
	if res := doJSON(t, http.MethodDelete, ts.URL+"/secrets/openai", ""); res.StatusCode != http.StatusNoContent {
		res.Body.Close()
		t.Fatalf("delete secret status = %d, want 204", res.StatusCode)
	} else {
		res.Body.Close()
	}
	if res := doJSON(t, http.MethodDelete, ts.URL+"/secrets/nope", ""); res.StatusCode != http.StatusNotFound {
		res.Body.Close()
		t.Fatalf("delete missing secret status = %d, want 404", res.StatusCode)
	} else {
		res.Body.Close()
	}
}
