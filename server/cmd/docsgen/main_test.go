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
	// A Windows checkout has CRLF; the blank-line terminator must still stop
	// the union before the next declaration.
	crlf := []byte("export type WindowKind =\r\n  | \"chat-history\"\r\n  | \"settings\"\r\n\r\nexport interface Route {}\r\n")
	if got := quotedUnion(crlf, "export type WindowKind ="); len(got) != 2 {
		t.Fatalf("crlf windows = %v", got)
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
	for _, want := range []string{"## App_Core.db (system)", "## profile.db", "## Chat_[ID].db", "### `users`", "### `character`", "### `chatlog`", "`schema_version`: **"} {
		if !strings.Contains(doc, want) {
			t.Fatalf("schema doc missing %q", want)
		}
	}
}

func TestBuildTypesDoc(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	writeFile(t, filepath.Join(root, "server", "src", "thing", "types.go"), `package thing

// Thing is a wire type.
type Thing struct {
	// Name is the label.
	Name string `+"`json:\"name\"`"+`
	Skip int    `+"`json:\"-\"`"+`
	Untagged int
	hidden   string
}
`)
	writeFile(t, filepath.Join(root, "server", "src", "httpapi", "routes.go"), `package httpapi

import (
	"context"
	"net/http"

	"example/thing"
)

func mount(mux *http.ServeMux, h *handlers) {
	mux.HandleFunc("POST /things", h.createThing)
	mux.HandleFunc("GET /things", h.listThings)
}

func (h *handlers) createThing(w http.ResponseWriter, r *http.Request) {
	route(w, r, 200, func(ctx context.Context, req thing.Thing) (any, error) {
		return nil, nil
	})
}

func (h *handlers) listThings(w http.ResponseWriter, r *http.Request) {}

func route[TReq any](w http.ResponseWriter, r *http.Request, status int, fn func(context.Context, TReq) (any, error)) {
}
`)
	doc, err := buildTypesDoc(root)
	if err != nil {
		t.Fatalf("types doc: %v", err)
	}
	for _, want := range []string{
		"# API request bodies",
		"| `thing.Thing` | POST /things |",
		"## `thing.Thing`",
		"Defined in `server/src/thing/types.go`.",
		"| `Name` | `name` | `string` | Name is the label. |",
		// An untagged exported field still serializes under its Go name.
		"| `Untagged` | — | `int` |  |",
	} {
		if !strings.Contains(doc, want) {
			t.Fatalf("types doc missing %q:\n%s", want, doc)
		}
	}
	if strings.Contains(doc, "GET /things") {
		t.Fatal("read-only routes have no request body")
	}
	if strings.Contains(doc, "`Skip`") || strings.Contains(doc, "hidden") {
		t.Fatalf("ignored/unexported fields leaked into the doc:\n%s", doc)
	}
}

// TestBuildTypesDocFollowsAliases documents a request type declared as an alias
// (`type Entry = shared.Entry`): the fields and the target source still render.
func TestBuildTypesDocFollowsAliases(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	writeFile(t, filepath.Join(root, "server", "src", "shared", "types.go"), `package shared

type Entry struct {
	Name string `+"`json:\"name\"`"+`
}
`)
	writeFile(t, filepath.Join(root, "server", "src", "chat", "state.go"), `package chat

import "example/shared"

type Entry = shared.Entry
`)
	writeFile(t, filepath.Join(root, "server", "src", "httpapi", "routes.go"), `package httpapi

import (
	"context"
	"net/http"

	"example/chat"
)

func mount(mux *http.ServeMux, h *handlers) {
	mux.HandleFunc("POST /state", h.putState)
}

func (h *handlers) putState(w http.ResponseWriter, r *http.Request) {
	route(w, r, 200, func(ctx context.Context, req chat.Entry) (any, error) {
		return nil, nil
	})
}
`)
	doc, err := buildTypesDoc(root)
	if err != nil {
		t.Fatalf("types doc: %v", err)
	}
	for _, want := range []string{
		"| `chat.Entry` | POST /state |",
		"Defined in `server/src/shared/types.go`.",
		"| `Name` | `name` | `string` |  |",
	} {
		if !strings.Contains(doc, want) {
			t.Fatalf("alias docs missing %q:\n%s", want, doc)
		}
	}
	if strings.Contains(doc, "No exported fields found") {
		t.Fatalf("alias request documented without fields:\n%s", doc)
	}
}

func TestFrontendRouteDocs(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	writeFile(t, filepath.Join(root, "webui", "app", "src", "components", "app-shell-windows.ts"), "switch (kind) {\n"+
		"  case \"party-manager\":\n    return html`<div class=\"single\"><party-manager></party-manager></div>`;\n"+
		"  case \"settings\":\n    return html`<div class=\"single\"><settings-screen></settings-screen></div>`;\n"+
		"  default:\n    return html`<div>nope</div>`;\n}\n")
	writeFile(t, filepath.Join(root, "webui", "app", "src", "components", "settings-tabs.ts"),
		"export const SETTINGS_TABS = [\n  { id: \"system\", label: \"System\", admin: true },\n  { id: \"profile\", label: \"Profile\" },\n];\n")
	writeFile(t, filepath.Join(root, "webui", "app", "src", "components", "chat-settings.ts"),
		"const TABS = [\n  { id: \"general\", label: \"General\" },\n];\n")

	windows := frontendWindows(root)
	if len(windows) != 2 || windows[0].Element != "party-manager" || windows[1].Element != "settings-screen" {
		t.Fatalf("windows = %+v", windows)
	}
	tabs := tabCatalog(root, "components/settings-tabs.ts")
	if len(tabs) != 2 || !tabs[0].Admin || tabs[1].Admin {
		t.Fatalf("settings tabs = %+v", tabs)
	}
	if got := tabCatalog(root, "components/chat-settings.ts"); len(got) != 1 || got[0].ID != "general" {
		t.Fatalf("chat tabs = %+v", got)
	}

	var b strings.Builder
	writeFrontendDocs(&b, root)
	for _, want := range []string{"## Frontend child windows", "| `party-manager` | `party-manager` |", "## Settings tabs", "`system` — System (admin)"} {
		if !strings.Contains(b.String(), want) {
			t.Fatalf("frontend docs missing %q:\n%s", want, b.String())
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
