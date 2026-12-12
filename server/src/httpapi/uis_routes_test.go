package httpapi_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"chronicles-decree/server/src/httpapi"
)

type uiListing struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Version     string `json:"version"`
	APIVersion  *int   `json:"apiVersion"`
	Entry       string `json:"entry"`
	HasMetadata bool   `json:"hasMetadata"`
}

func writeUIRoot(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	write := func(rel, body string) {
		t.Helper()
		p := filepath.Join(root, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatalf("mkdir %s: %v", rel, err)
		}
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatalf("write %s: %v", rel, err)
		}
	}
	write("default/index.html", "<html>default</html>")
	write("default/ui.json", `{"name":"Chronicles Decree","version":"0.9.3","apiVersion":1,"entry":"app.html"}`)
	write("plain/index.html", "<html>plain</html>")
	write("broken/index.html", "<html>broken</html>")
	write("broken/ui.json", "not json")
	write("typed/index.html", "<html>typed</html>")
	write("typed/ui.json", `{"name":7,"version":"1.0"}`)
	write("node_modules/index.html", "<html>reserved</html>")
	write("ui-state/index.html", "<html>reserved</html>")
	write("Bad/index.html", "<html>uppercase</html>")
	write("noindex/placeholder.txt", "x")
	return root
}

func listUIs(t *testing.T, staticRoot string) ([]uiListing, *http.Response) {
	t.Helper()
	deps := newTestDeps(t, writeFixtureTree(t))
	deps.StaticRoot = staticRoot
	mux := http.NewServeMux()
	httpapi.Mount(mux, deps)
	ts := httptest.NewServer(mux)
	t.Cleanup(ts.Close)

	res := doJSON(t, http.MethodGet, ts.URL+"/uis", "")
	var out []uiListing
	if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
		t.Fatalf("decode /uis: %v", err)
	}
	return out, res
}

// TestListUIs pins discovery: default first, metadata optional, invalid and
// reserved folders excluded, and noindex folders not listed.
func TestListUIs(t *testing.T) {
	t.Parallel()
	out, res := listUIs(t, writeUIRoot(t))
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", res.StatusCode)
	}
	if cc := res.Header.Get("Cache-Control"); cc != "no-cache" {
		t.Fatalf("Cache-Control = %q, want no-cache", cc)
	}
	var ids []string
	for _, ui := range out {
		ids = append(ids, ui.ID)
	}
	if strings.Join(ids, ",") != "default,broken,plain,typed" {
		t.Fatalf("ids = %v, want [default broken plain typed]", ids)
	}

	def := out[0]
	if def.Name != "Chronicles Decree" || def.Version != "0.9.3" || def.Entry != "app.html" || !def.HasMetadata {
		t.Fatalf("default listing = %+v", def)
	}
	if def.APIVersion == nil || *def.APIVersion != 1 {
		t.Fatalf("default apiVersion = %v, want 1", def.APIVersion)
	}

	plain := out[2]
	if plain.HasMetadata || plain.Entry != "index.html" || plain.APIVersion != nil {
		t.Fatalf("plain listing = %+v", plain)
	}

	broken := out[1]
	if broken.HasMetadata {
		t.Fatalf("broken metadata reported as parsed: %+v", broken)
	}

	// A wrong-typed known key is ignored without losing the other fields.
	typed := out[3]
	if !typed.HasMetadata || typed.Name != "" || typed.Version != "1.0" {
		t.Fatalf("typed listing = %+v", typed)
	}
}

// TestListUIsEmpty pins the no-root response as an empty array, not null.
func TestListUIsEmpty(t *testing.T) {
	t.Parallel()
	deps := newTestDeps(t, writeFixtureTree(t))
	mux := http.NewServeMux()
	httpapi.Mount(mux, deps)
	ts := httptest.NewServer(mux)
	t.Cleanup(ts.Close)

	res := doJSON(t, http.MethodGet, ts.URL+"/uis", "")
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", res.StatusCode)
	}
	body := make([]byte, 2)
	n, _ := res.Body.Read(body)
	if string(body[:n]) != "[]" {
		t.Fatalf("body = %q, want []", string(body[:n]))
	}
}
