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

// TestPreviewCompressionUsesEffectiveProfile pins CO-07: an omitted preview
// rate comes from the profile's compression profile, not a literal. The test
// hooks resolve before the compressor runs, so an unconfigured compressor
// still proves which rate was derived.
func TestPreviewCompressionUsesEffectiveProfile(t *testing.T) {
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

	// Shipped profile is Balanced (0.65): the derived rate passes the range
	// check, so the only failure left is the unwired compressor.
	status, body := preview()
	if status != http.StatusBadRequest || body["code"] != "not_configured" {
		t.Fatalf("shipped profile = %d %#v", status, body)
	}

	// Off has no keep rate to preview.
	if res := doJSON(t, http.MethodPatch, ts.URL+"/user",
		`{"config":{"compressor":{"profile":"off"}}}`); res.StatusCode != http.StatusOK {
		t.Fatalf("patch off = %d", res.StatusCode)
	}
	status, body = preview()
	if status != http.StatusBadRequest || body["code"] != "validation" ||
		!strings.Contains(body["error"].(string), "compression is off") {
		t.Fatalf("off profile = %d %#v", status, body)
	}

	// Strong derives 0.5, still a valid rate.
	if res := doJSON(t, http.MethodPatch, ts.URL+"/user",
		`{"config":{"compressor":{"profile":"strong"}}}`); res.StatusCode != http.StatusOK {
		t.Fatalf("patch strong = %d", res.StatusCode)
	}
	status, body = preview()
	if status != http.StatusBadRequest || body["code"] != "not_configured" {
		t.Fatalf("strong profile = %d %#v", status, body)
	}
}
