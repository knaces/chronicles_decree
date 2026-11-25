package httpapi_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"chronicles-decree/server/src/httpapi"
	"chronicles-decree/server/src/user"
)

// TestPreviewCompressionUsesEffectiveLevel pins CO-07: an omitted preview rate
// comes from the profile's effective Scroll compression level, not a literal.
// The test hooks resolve before the compressor runs, so an unconfigured
// compressor still proves which rate was derived.
func TestPreviewCompressionUsesEffectiveLevel(t *testing.T) {
	t.Parallel()
	deps := newTestDeps(t, writeFixtureTree(t))
	if _, err := deps.Users.Update(context.Background(), user.Profile{Name: "User"}); err != nil {
		t.Fatalf("profile: %v", err)
	}
	mux := http.NewServeMux()
	httpapi.Mount(mux, deps)
	ts := httptest.NewServer(mux)
	defer ts.Close()

	preview := func() (int, map[string]any) {
		res := doJSON(t, http.MethodPost, ts.URL+"/lorebook/entry/compress/preview", `{"text":"a quiet harbor at dusk"}`)
		return res.StatusCode, decodeBody(t, res)
	}

	// Shipped level is middle (0.65): the derived rate passes the range check,
	// so the only failure left is the unwired compressor.
	status, body := preview()
	if status != http.StatusBadRequest || body["code"] != "not_configured" {
		t.Fatalf("shipped level = %d %#v", status, body)
	}

	// Off has no keep rate to preview.
	if res := doJSON(t, http.MethodPatch, ts.URL+"/user",
		`{"config":{"scroll":{"budget":{"compression":"off"}}}}`); res.StatusCode != http.StatusOK {
		t.Fatalf("patch off = %d", res.StatusCode)
	}
	status, body = preview()
	if status != http.StatusBadRequest || body["code"] != "validation" ||
		!strings.Contains(body["error"].(string), "compression is off") {
		t.Fatalf("off level = %d %#v", status, body)
	}

	// High derives 0.5, still a valid rate.
	if res := doJSON(t, http.MethodPatch, ts.URL+"/user",
		`{"config":{"scroll":{"budget":{"compression":"high"}}}}`); res.StatusCode != http.StatusOK {
		t.Fatalf("patch high = %d", res.StatusCode)
	}
	status, body = preview()
	if status != http.StatusBadRequest || body["code"] != "not_configured" {
		t.Fatalf("high level = %d %#v", status, body)
	}
}
