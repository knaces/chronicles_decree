// Editor token counting route tests.
package httpapi_test

import (
	"net/http"
	"testing"
)

// TestTokenCounts walks the default encoding, a batch, and an unknown
// connection. Counts are BPE tokens, so "hello world" is two tokens.
func TestTokenCounts(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	res := doJSON(t, http.MethodPost, ts.URL+"/tokens", `{"text":"hello world"}`)
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("count tokens status = %d", res.StatusCode)
	}
	body := decodeBody(t, res)
	if body["tokens"] != float64(2) {
		t.Fatalf("tokens = %v, want 2", body["tokens"])
	}
	if body["encoding"] != "cl100k_base" {
		t.Fatalf("encoding = %v", body["encoding"])
	}

	res2 := doJSON(t, http.MethodPost, ts.URL+"/tokens", `{"texts":["hello","world","!"]}`)
	defer res2.Body.Close()
	body2 := decodeBody(t, res2)
	if body2["tokens"] != float64(3) {
		t.Fatalf("batch tokens = %v, want 3", body2["tokens"])
	}
	counts, ok := body2["counts"].([]any)
	if !ok || len(counts) != 3 {
		t.Fatalf("counts = %v", body2["counts"])
	}

	res3 := doJSON(t, http.MethodPost, ts.URL+"/tokens", `{"text":"x","connection_id":99999}`)
	res3.Body.Close()
	if res3.StatusCode != http.StatusNotFound {
		t.Fatalf("unknown connection status = %d, want 404", res3.StatusCode)
	}
}
