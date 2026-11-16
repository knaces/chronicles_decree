package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestScanHTTPRoutes(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	writeFile(t, filepath.Join(root, "server", "src", "httpapi", "routes.go"), `package httpapi

import "net/http"

func mount(mux *http.ServeMux, h *handlers) {
	mux.HandleFunc("GET /x", h.getX)
	mux.Handle("POST /y", http.HandlerFunc(h.postY))
}
`)
	routes, err := scanHTTPRoutes(filepath.Join(root, "server", "src", "httpapi"), root)
	if err != nil {
		t.Fatalf("scan: %v", err)
	}
	if len(routes) != 2 {
		t.Fatalf("routes = %d, want 2", len(routes))
	}
	if routes[0].Path != "/x" || routes[0].Method != "GET" || routes[0].Handler != "h.getX" {
		t.Fatalf("route[0] = %+v", routes[0])
	}
	if routes[1].Path != "/y" || routes[1].Method != "POST" || routes[1].Handler != "http.HandlerFunc(h.postY)" {
		t.Fatalf("route[1] = %+v", routes[1])
	}
	if !strings.HasPrefix(routes[0].File, "server/src/httpapi/") {
		t.Fatalf("source = %q", routes[0].File)
	}
}

func TestScanHTTPRoutesEmptyFails(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	dir := filepath.Join(root, "server", "src", "httpapi")
	writeFile(t, filepath.Join(dir, "empty.go"), "package httpapi\n")
	if _, err := scanHTTPRoutes(dir, root); err == nil {
		t.Fatal("expected an error when no routes are found")
	}
}

func TestScanMarkers(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	writeFile(t, filepath.Join(root, "server", "src", "a.go"), "package a\n// TODO: remove when X lands\nvar x = 1\n")
	writeFile(t, filepath.Join(root, "webui", "app", "src", "b.ts"), "// FIXME: handle Y\nexport const b = 1;\n")
	writeFile(t, filepath.Join(root, "server", "node_modules", "bad.go"), "// TODO: ignored\n")
	writeFile(t, filepath.Join(root, "server", "cmd", "docsgen", "main.go"), "// TODO: ignored self\n")
	markers, err := scanMarkers(root, []string{
		filepath.Join(root, "server"),
		filepath.Join(root, "webui", "app", "src"),
		filepath.Join(root, "scripts"),
	})
	if err != nil {
		t.Fatalf("scan: %v", err)
	}
	if len(markers) != 2 {
		t.Fatalf("markers = %+v", markers)
	}
	if markers[0].File != "server/src/a.go" || markers[1].File != "webui/app/src/b.ts" {
		t.Fatalf("markers = %+v", markers)
	}
}

func TestUnionExtraction(t *testing.T) {
	t.Parallel()
	router := []byte(`export type WindowKind =
  | "chat-history"
  | "settings";

export interface Route {}`)
	if got := quotedUnion(router, "export type WindowKind ="); len(got) != 2 {
		t.Fatalf("windows = %v", got)
	}
	overlays := []byte(`export type Overlay =
  | { kind: "settings" }
  | { kind: "library"; library: string }
  | { kind: "preview"; payload: string; text: string };`)
	got := kindUnion(overlays, "export type Overlay =")
	want := []string{"library", "preview", "settings"}
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("overlays = %v, want %v", got, want)
	}
}

func TestBuildSchemaDoc(t *testing.T) {
	doc, err := buildSchemaDoc()
	if err != nil {
		t.Fatalf("schema: %v", err)
	}
	for _, want := range []string{"## App_Core.db (system)", "## profile.db", "## Chat_[ID].db", "### `users`", "### `character`", "### `chatlog`", "`schema_version`: **1**"} {
		if !strings.Contains(doc, want) {
			t.Fatalf("schema doc missing %q", want)
		}
	}
}

func TestCheckDocs(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	docs := map[string]string{"x.md": "wanted\n"}
	var out strings.Builder
	if err := checkDocs(dir, docs, &out); err == nil {
		t.Fatal("expected missing file error")
	}
	writeFile(t, filepath.Join(dir, "x.md"), "stale\n")
	if err := checkDocs(dir, docs, &out); err == nil {
		t.Fatal("expected stale file error")
	}
	writeFile(t, filepath.Join(dir, "x.md"), "wanted\n")
	if err := checkDocs(dir, docs, &out); err != nil {
		t.Fatalf("up-to-date check: %v", err)
	}
}
