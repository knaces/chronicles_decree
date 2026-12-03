package httpapi_test

import (
	"math"
	"net/http"
	"testing"
)

// TestConnectionScrollShares pins the narrow Simple-split read used by the
// connection editor. Compression is profile-owned, so only the draft context
// and preset are supplied.
func TestConnectionScrollShares(t *testing.T) {
	t.Parallel()
	server := newTestServer(t)

	res := doJSON(t, http.MethodPost, server.URL+"/connections/scroll-shares",
		`{"context_size":32768,"preset":"balanced","ramp_min":8192,"ramp_max":65536}`)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", res.StatusCode)
	}
	body := decodeBody(t, res)
	if body["preset"] != "balanced" || body["mcw"].(float64) != 32768 {
		t.Fatalf("body = %v", body)
	}
	reserved := body["reserved"].(float64)
	verbatim := body["verbatim"].(float64)
	compression := body["compression"].(float64)
	summary := body["summary"].(float64)
	if math.Abs(reserved+verbatim+compression+summary-1) > 0.0001 {
		t.Fatalf("split sum = %v", reserved+verbatim+compression+summary)
	}
	if compression <= 0 || summary <= 0 {
		t.Fatalf("balanced split = %v", body)
	}

	res = doJSON(t, http.MethodPost, server.URL+"/connections/scroll-shares",
		`{"context_size":32768,"preset":"traditional","ramp_min":8192,"ramp_max":65536}`)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("traditional status = %d", res.StatusCode)
	}
	body = decodeBody(t, res)
	if body["compression"].(float64) != 0 || body["summary"].(float64) != 0 {
		t.Fatalf("traditional split = %v", body)
	}
}

func TestConnectionScrollSharesValidation(t *testing.T) {
	t.Parallel()
	server := newTestServer(t)

	cases := map[string]string{
		"missing context": `{"preset":"balanced"}`,
		"zero context":    `{"context_size":0}`,
		"bad preset":      `{"context_size":32768,"preset":"weird"}`,
		"ramp order":      `{"context_size":32768,"ramp_min":9000,"ramp_max":8000}`,
	}
	for name, body := range cases {
		t.Run(name, func(t *testing.T) {
			res := doJSON(t, http.MethodPost, server.URL+"/connections/scroll-shares", body)
			if res.StatusCode != http.StatusBadRequest {
				t.Fatalf("status = %d, want 400", res.StatusCode)
			}
		})
	}
}
