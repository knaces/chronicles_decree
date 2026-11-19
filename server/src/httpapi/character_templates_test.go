package httpapi_test

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"chronicles-decree/server/src/httpapi"
)

// TestCharacterReloadRoute pins the template reload surface: first reload
// seeds, the second reports duplicates, and rows carry source "template".
func TestCharacterReloadRoute(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	dir := filepath.Join(root, "Hero")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "hero.json"),
		[]byte(`{"name":"Hero","created_by":"knace","version":"1.0","description":{"content":"Brave."}}`), 0o644); err != nil {
		t.Fatalf("write: %v", err)
	}

	deps := newTestDeps(t, writeFixtureTree(t))
	deps.Characters.SetTemplateRoot(root)
	mux := http.NewServeMux()
	httpapi.Mount(mux, deps)
	ts := httptest.NewServer(mux)
	t.Cleanup(ts.Close)

	res := doJSON(t, http.MethodPost, ts.URL+"/characters/reload", "")
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("reload = %d", res.StatusCode)
	}
	body := decodeBody(t, res)
	res.Body.Close()
	if body["added"] != float64(1) {
		t.Fatalf("first reload = %v", body)
	}
	res = doJSON(t, http.MethodPost, ts.URL+"/characters/reload", "")
	body = decodeBody(t, res)
	res.Body.Close()
	if body["duplicates"] != float64(1) {
		t.Fatalf("second reload = %v", body)
	}

	res = doJSON(t, http.MethodGet, ts.URL+"/characters", "")
	list := decodeBody(t, res)["characters"].([]any)
	res.Body.Close()
	found := false
	for _, item := range list {
		sheet := item.(map[string]any)
		if sheet["source"] == "template" {
			found = true
		}
	}
	if !found {
		t.Fatalf("template character missing from library: %v", list)
	}
}
