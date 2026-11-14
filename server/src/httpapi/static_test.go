// HTTP route tests.
package httpapi_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"chronicles-decree/server/src/httpapi"
)

func TestHealthz(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	res := doJSON(t, http.MethodGet, ts.URL+"/healthz", "")
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", res.StatusCode)
	}
	if body := decodeBody(t, res); body["status"] != "ok" {
		t.Fatalf("body = %v", body)
	}
}

// TestStaticMount pins static serving without shadowing API routes.
func TestStaticMount(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("<html>ui</html>"), 0o644); err != nil {
		t.Fatalf("write index: %v", err)
	}
	mux := http.NewServeMux()
	httpapi.Mount(mux, newTestDeps(t, writeFixtureTree(t)))
	httpapi.MountStatic(mux, dir)
	ts := httptest.NewServer(mux)
	t.Cleanup(ts.Close)

	res := doJSON(t, http.MethodGet, ts.URL+"/", "")
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("static status = %d", res.StatusCode)
	}
	body, _ := io.ReadAll(res.Body)
	if !strings.Contains(string(body), "ui") {
		t.Fatalf("static body = %q", string(body))
	}

	// API route still wins over the catch-all.
	res2 := doJSON(t, http.MethodGet, ts.URL+"/healthz", "")
	defer res2.Body.Close()
	if res2.StatusCode != http.StatusOK {
		t.Fatalf("healthz status = %d", res2.StatusCode)
	}
}
