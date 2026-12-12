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

// writeStaticRoot builds a build-only UI root: one served UI per folder, no
// source tree. Reserved build/source folder names carry index.html so a 404
// proves the id check rejected them, not a missing file.
func writeStaticRoot(t *testing.T) string {
	t.Helper()
	base := t.TempDir()
	root := filepath.Join(base, "webui")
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
	write("default/index.html", "<html>default ui</html>")
	write("default/ui.json", `{"name":"Chronicles Decree","version":"0.9.3","apiVersion":1}`)
	write("default/assets/index-abcdef12.js", "console.log(1)")
	write("default/assets/site.css", "body{}")
	write("default/sub/index.html", "<html>sub ui</html>")
	write("default/noindex/placeholder.txt", "x")
	write("plain/index.html", "<html>plain ui</html>")
	for _, reserved := range []string{"node_modules", "coverage", "scripts", "classic-dev", "ui-state", "admin"} {
		write(reserved+"/index.html", "<html>reserved</html>")
	}
	write("app/index.html", "<html>reserved</html>")
	write("app/src/router.ts", "export {}")
	write(strings.Repeat("a", 33)+"/index.html", "<html>too long</html>")
	write("Upper/index.html", "<html>uppercase</html>")
	// A file outside the served root proves traversal is never served.
	if err := os.WriteFile(filepath.Join(base, "secret.txt"), []byte("OUTSIDE"), 0o644); err != nil {
		t.Fatalf("write secret: %v", err)
	}
	return root
}

func newStaticServer(t *testing.T, root string) *httptest.Server {
	t.Helper()
	mux := http.NewServeMux()
	httpapi.MountGlobal(mux, httpapi.GlobalDeps{StaticRoot: root, UIDefault: "default"})
	ts := httptest.NewServer(mux)
	t.Cleanup(ts.Close)
	return ts
}

// doStatic sends a request without following redirects.
func doStatic(t *testing.T, ts *httptest.Server, method, path string) *http.Response {
	t.Helper()
	req, err := http.NewRequest(method, ts.URL+path, nil)
	if err != nil {
		t.Fatalf("%s %s: %v", method, path, err)
	}
	client := &http.Client{
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	res, err := client.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, path, err)
	}
	return res
}

func TestStaticHost(t *testing.T) {
	t.Parallel()
	ts := newStaticServer(t, writeStaticRoot(t))

	const immutable = "public, max-age=31536000, immutable"
	cases := []struct {
		name         string
		method       string
		path         string
		wantStatus   int
		wantLocation string
		wantCache    string
		wantAllow    string
		wantBody     string
	}{
		{name: "root redirect", method: http.MethodGet, path: "/?ui=react",
			wantStatus: http.StatusFound, wantLocation: "/default/?ui=react", wantCache: "no-store"},
		{name: "root index redirect", method: http.MethodGet, path: "/index.html",
			wantStatus: http.StatusFound, wantLocation: "/default/", wantCache: "no-store"},
		{name: "theme root", method: http.MethodGet, path: "/default/",
			wantStatus: http.StatusOK, wantCache: "no-cache", wantBody: "default ui"},
		{name: "theme slash", method: http.MethodGet, path: "/default",
			wantStatus: http.StatusMovedPermanently, wantLocation: "/default/"},
		{name: "theme index", method: http.MethodGet, path: "/default/index.html",
			wantStatus: http.StatusMovedPermanently, wantLocation: "./"},
		{name: "theme metadata no-cache", method: http.MethodGet, path: "/default/ui.json",
			wantStatus: http.StatusOK, wantCache: "no-cache"},
		{name: "deep link fallback", method: http.MethodGet, path: "/default/chat/7",
			wantStatus: http.StatusOK, wantCache: "no-cache", wantBody: "default ui"},
		{name: "sub index", method: http.MethodGet, path: "/default/sub/",
			wantStatus: http.StatusOK, wantBody: "sub ui"},
		{name: "sub slash", method: http.MethodGet, path: "/default/sub",
			wantStatus: http.StatusMovedPermanently, wantLocation: "/default/sub/"},
		{name: "dir without index", method: http.MethodGet, path: "/default/noindex/",
			wantStatus: http.StatusNotFound},
		{name: "hashed asset", method: http.MethodGet, path: "/default/assets/index-abcdef12.js",
			wantStatus: http.StatusOK, wantCache: immutable},
		{name: "plain asset", method: http.MethodGet, path: "/default/assets/site.css",
			wantStatus: http.StatusOK, wantCache: "no-cache"},
		{name: "missing asset", method: http.MethodGet, path: "/default/assets/missing.js",
			wantStatus: http.StatusNotFound},
		{name: "reserved node_modules", method: http.MethodGet, path: "/node_modules/index.html",
			wantStatus: http.StatusNotFound},
		{name: "reserved source", method: http.MethodGet, path: "/app/src/router.ts",
			wantStatus: http.StatusNotFound},
		{name: "reserved coverage", method: http.MethodGet, path: "/coverage/index.html",
			wantStatus: http.StatusNotFound},
		{name: "reserved scripts", method: http.MethodGet, path: "/scripts/index.html",
			wantStatus: http.StatusNotFound},
		{name: "reserved classic-dev", method: http.MethodGet, path: "/classic-dev/index.html",
			wantStatus: http.StatusNotFound},
		{name: "reserved route id", method: http.MethodGet, path: "/ui-state/",
			wantStatus: http.StatusNotFound},
		{name: "too long id", method: http.MethodGet, path: "/" + strings.Repeat("a", 33) + "/",
			wantStatus: http.StatusNotFound},
		{name: "uppercase id", method: http.MethodGet, path: "/Upper/",
			wantStatus: http.StatusNotFound},
		{name: "unknown id", method: http.MethodGet, path: "/ghost/",
			wantStatus: http.StatusNotFound},
		{name: "head", method: http.MethodHead, path: "/default/",
			wantStatus: http.StatusOK, wantBody: ""},
		{name: "post", method: http.MethodPost, path: "/default/",
			wantStatus: http.StatusMethodNotAllowed, wantAllow: "GET, HEAD"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			res := doStatic(t, ts, tc.method, tc.path)
			defer res.Body.Close()
			if res.StatusCode != tc.wantStatus {
				t.Fatalf("%s %s status = %d, want %d", tc.method, tc.path, res.StatusCode, tc.wantStatus)
			}
			if tc.wantLocation != "" && res.Header.Get("Location") != tc.wantLocation {
				t.Fatalf("%s Location = %q, want %q", tc.path, res.Header.Get("Location"), tc.wantLocation)
			}
			if tc.wantCache != "" && res.Header.Get("Cache-Control") != tc.wantCache {
				t.Fatalf("%s Cache-Control = %q, want %q", tc.path, res.Header.Get("Cache-Control"), tc.wantCache)
			}
			if tc.wantAllow != "" && res.Header.Get("Allow") != tc.wantAllow {
				t.Fatalf("%s Allow = %q, want %q", tc.path, res.Header.Get("Allow"), tc.wantAllow)
			}
			body, err := io.ReadAll(res.Body)
			if err != nil {
				t.Fatalf("%s read body: %v", tc.path, err)
			}
			if tc.method == http.MethodHead && len(body) != 0 {
				t.Fatalf("HEAD %s body = %q, want empty", tc.path, string(body))
			}
			if tc.wantBody != "" && !strings.Contains(string(body), tc.wantBody) {
				t.Fatalf("%s body = %q, want %q", tc.path, string(body), tc.wantBody)
			}
		})
	}
}

// TestStaticTraversal pins that dot segments never resolve to a file outside
// the served root. ServeMux may 301 to a cleaned path; the result must stay a
// redirect or a 404 and never include the outside file's content.
func TestStaticTraversal(t *testing.T) {
	t.Parallel()
	ts := newStaticServer(t, writeStaticRoot(t))
	paths := []string{
		"/default/%2e%2e/secret.txt",
		"/default/..%2fsecret.txt",
		"/%2e%2e/secret.txt",
		"/default/../../secret.txt",
	}
	for _, path := range paths {
		t.Run(path, func(t *testing.T) {
			res := doStatic(t, ts, http.MethodGet, path)
			defer res.Body.Close()
			// ServeMux may redirect a dot-segment path to its cleaned form
			// (301/307/308); anything but a file is acceptable here.
			switch res.StatusCode {
			case http.StatusMovedPermanently, http.StatusTemporaryRedirect, http.StatusPermanentRedirect, http.StatusNotFound:
			default:
				t.Fatalf("%s status = %d, want a redirect or 404", path, res.StatusCode)
			}
			body, _ := io.ReadAll(res.Body)
			if strings.Contains(string(body), "OUTSIDE") {
				t.Fatalf("%s served the file outside the root", path)
			}
		})
	}
}

// TestStaticMissingRoot pins the build-step 404 page instead of a panic.
func TestStaticMissingRoot(t *testing.T) {
	t.Parallel()
	ts := newStaticServer(t, filepath.Join(t.TempDir(), "absent"))
	res := doStatic(t, ts, http.MethodGet, "/default/")
	defer res.Body.Close()
	if res.StatusCode != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", res.StatusCode)
	}
	if ct := res.Header.Get("Content-Type"); !strings.HasPrefix(ct, "text/html") {
		t.Fatalf("Content-Type = %q, want text/html", ct)
	}
	body, _ := io.ReadAll(res.Body)
	if !strings.Contains(string(body), "Build the web UI") {
		t.Fatalf("body = %q, want the build-step copy", string(body))
	}
}
