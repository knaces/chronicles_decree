package statichost

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

type fixture struct {
	root     string
	outside  string
	symlinks bool
}

func newFixture(t *testing.T) fixture {
	t.Helper()
	root := filepath.Join(t.TempDir(), "themes")
	files := map[string]string{
		"default/index.html":                     "<html>default-index</html>",
		"default/app.js":                         "console.log('app');",
		"default/mod.mjs":                        "export {};",
		"default/AbCd1234.js":                    "console.log('root-hash');",
		"default/logo.svg":                       "<svg>default</svg>",
		"default/data.json":                      `{"theme":"default"}`,
		"default/mod.wasm":                       "wasm-bytes",
		"default/font.woff2":                     "font-bytes",
		"default/assets/index-AbCd1234.js":       "console.log('hashed');",
		"default/assets/AbCd1234.js":             "console.log('hashed2');",
		"default/assets/app-12345678.css":        "body{}",
		"default/assets/plain.js":                "console.log('plain');",
		"default/assets/short-abc.js":            "console.log('short');",
		"default/assets/seven-1234567.js":        "console.log('seven');",
		"default/assets/nine-123456789.js":       "console.log('nine');",
		"default/assets/hash_12345678.js":        "console.log('underscore');",
		"default/assets/nested/deep-FeedC0de.js": "console.log('deep');",
		"default/assets/worker.js":               "self.onconnect = () => {};",
		"default/sub/index.html":                 "<html>sub-index</html>",
		"default/sub/page.js":                    "console.log('sub');",
		"default/listing/inside.txt":             "directory-listing-sentinel",
		"alt/index.html":                         "<html>alt-index</html>",
		"alt/app.js":                             "console.log('alt');",
		"alt/data.json":                          `{"theme":"alt"}`,
		"alt/assets/app-12345678.css":            "body{color:red}",
		"alt/assets/worker.js":                   "self.onconnect = () => {};",
	}
	for rel, content := range files {
		writeFile(t, filepath.Join(root, filepath.FromSlash(rel)), content)
	}
	writeFile(t, filepath.Join(root, "rootfile.txt"), "root-level")

	outside := filepath.Join(t.TempDir(), "outside")
	writeFile(t, filepath.Join(outside, "index.html"), "<html>outside-index</html>")
	writeFile(t, filepath.Join(outside, "secret.txt"), "TOP-SECRET")

	fx := fixture{root: root, outside: outside}
	links := []struct{ name, target string }{
		{"escape.txt", filepath.Join(outside, "secret.txt")},
		{"escape", filepath.Join(outside, "secret.txt")},
		{"escapedir", outside},
	}
	fx.symlinks = true
	for _, l := range links {
		if err := os.Symlink(l.target, filepath.Join(root, "default", l.name)); err != nil {
			fx.symlinks = false
			break
		}
	}
	return fx
}

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", filepath.Dir(path), err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func do(h http.Handler, method, target string, headers map[string]string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, target, nil)
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func expectStatus(t *testing.T, rec *httptest.ResponseRecorder, want int) {
	t.Helper()
	if rec.Code != want {
		t.Fatalf("status = %d, want %d; body = %q", rec.Code, want, rec.Body.String())
	}
}

func expectBody(t *testing.T, rec *httptest.ResponseRecorder, want string) {
	t.Helper()
	if got := rec.Body.String(); got != want {
		t.Fatalf("body = %q, want %q", got, want)
	}
}

func expectHeader(t *testing.T, rec *httptest.ResponseRecorder, key, want string) {
	t.Helper()
	if got := rec.Header().Get(key); got != want {
		t.Fatalf("%s = %q, want %q", key, got, want)
	}
}

func TestDefaultThemeRouting(t *testing.T) {
	fx := newFixture(t)
	h := New(Config{Root: fx.root, Default: "default", Fallback: false})

	rec := do(h, http.MethodGet, "/", nil)
	expectStatus(t, rec, http.StatusOK)
	expectBody(t, rec, "<html>default-index</html>")
	expectHeader(t, rec, "Content-Type", "text/html; charset=utf-8")
	expectHeader(t, rec, "Cache-Control", "no-cache")

	rec = do(h, http.MethodGet, "/index.html", nil)
	expectStatus(t, rec, http.StatusOK)
	expectBody(t, rec, "<html>default-index</html>")

	// Unmatched first segment maps into the default theme.
	rec = do(h, http.MethodGet, "/app.js", nil)
	expectStatus(t, rec, http.StatusOK)
	expectBody(t, rec, "console.log('app');")
	expectHeader(t, rec, "Content-Type", "text/javascript; charset=utf-8")
	expectHeader(t, rec, "Cache-Control", "no-cache")

	rec = do(h, http.MethodGet, "/sub/index.html", nil)
	expectStatus(t, rec, http.StatusOK)
	expectBody(t, rec, "<html>sub-index</html>")

	rec = do(h, http.MethodGet, "/data.json", nil)
	expectStatus(t, rec, http.StatusOK)
	expectBody(t, rec, `{"theme":"default"}`)
	expectHeader(t, rec, "Content-Type", "application/json")

	// A file directly under the themes root is never served as a theme.
	rec = do(h, http.MethodGet, "/rootfile.txt", nil)
	expectStatus(t, rec, http.StatusNotFound)
}

func TestNamedThemeRouting(t *testing.T) {
	fx := newFixture(t)
	h := New(Config{Root: fx.root, Default: "default", Fallback: true})

	for _, target := range []string{"/alt/", "/alt", "/alt/index.html"} {
		rec := do(h, http.MethodGet, target, nil)
		expectStatus(t, rec, http.StatusOK)
		expectBody(t, rec, "<html>alt-index</html>")
		expectHeader(t, rec, "Content-Type", "text/html; charset=utf-8")
		expectHeader(t, rec, "Cache-Control", "no-cache")
	}

	rec := do(h, http.MethodGet, "/alt/app.js", nil)
	expectStatus(t, rec, http.StatusOK)
	expectBody(t, rec, "console.log('alt');")
	expectHeader(t, rec, "Content-Type", "text/javascript; charset=utf-8")
	expectHeader(t, rec, "Cache-Control", "no-cache")

	rec = do(h, http.MethodGet, "/alt/assets/app-12345678.css", nil)
	expectStatus(t, rec, http.StatusOK)
	expectBody(t, rec, "body{color:red}")
	expectHeader(t, rec, "Content-Type", "text/css; charset=utf-8")
	expectHeader(t, rec, "Cache-Control", cacheImmutable)

	rec = do(h, http.MethodGet, "/alt/data.json", nil)
	expectStatus(t, rec, http.StatusOK)
	expectBody(t, rec, `{"theme":"alt"}`)
}

func TestStaticOnlyDisablesFallback(t *testing.T) {
	fx := newFixture(t)
	h := New(Config{Root: fx.root, Default: "default", Fallback: false})

	htmlAccept := map[string]string{"Accept": "text/html"}
	for _, target := range []string{"/some/route", "/alt/some/route", "/listing", "/listing/", "/alt/listing"} {
		rec := do(h, http.MethodGet, target, htmlAccept)
		expectStatus(t, rec, http.StatusNotFound)
		if strings.Contains(rec.Body.String(), "directory-listing-sentinel") || strings.Contains(rec.Body.String(), "Index of") {
			t.Fatalf("%s: unexpected directory listing in %q", target, rec.Body.String())
		}
	}

	// Index resolution still works without fallback.
	rec := do(h, http.MethodGet, "/sub/", htmlAccept)
	expectStatus(t, rec, http.StatusOK)
	expectBody(t, rec, "<html>sub-index</html>")
}

func TestHTMLFallback(t *testing.T) {
	fx := newFixture(t)
	h := New(Config{Root: fx.root, Default: "default", Fallback: true})

	cases := []struct {
		name    string
		target  string
		headers map[string]string
		status  int
		body    string
	}{
		{"browser accept", "/some/route", map[string]string{"Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"}, http.StatusOK, "<html>default-index</html>"},
		{"qualified html", "/some/route", map[string]string{"Accept": "text/html;q=0.5"}, http.StatusOK, "<html>default-index</html>"},
		{"dotted route id", "/popout/chat.context", map[string]string{"Accept": "text/html"}, http.StatusOK, "<html>default-index</html>"},
		{"theme scoped nav", "/alt/some/route", map[string]string{"Accept": "text/html"}, http.StatusOK, "<html>alt-index</html>"},
		{"theme scoped dotted route id", "/alt/popout/chat.party", map[string]string{"Accept": "text/html"}, http.StatusOK, "<html>alt-index</html>"},
		{"directory without index", "/listing", map[string]string{"Accept": "text/html"}, http.StatusOK, "<html>default-index</html>"},
		{"json accept", "/some/route", map[string]string{"Accept": "application/json"}, http.StatusNotFound, ""},
		{"no accept", "/some/route", nil, http.StatusNotFound, ""},
		{"wildcard only", "/some/route", map[string]string{"Accept": "*/*"}, http.StatusNotFound, ""},
		{"html rejected q=0", "/some/route", map[string]string{"Accept": "text/html;q=0"}, http.StatusNotFound, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := do(h, http.MethodGet, tc.target, tc.headers)
			expectStatus(t, rec, tc.status)
			if tc.status == http.StatusOK {
				expectBody(t, rec, tc.body)
				expectHeader(t, rec, "Cache-Control", "no-cache")
			}
		})
	}
}

func TestAcceptsHTML(t *testing.T) {
	cases := []struct {
		accept string
		want   bool
	}{
		{"text/html", true},
		{"text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", true},
		{"TEXT/HTML;Q=0.1", true},
		{"application/json", false},
		{"*/*", false},
		{"", false},
		{"text/html;q=0", false},
		{"text/html;q=0.0, application/json", false},
		{"application/json, text/html; q=0.5", true},
	}
	for _, tc := range cases {
		if got := AcceptsHTML(tc.accept); got != tc.want {
			t.Errorf("AcceptsHTML(%q) = %v, want %v", tc.accept, got, tc.want)
		}
	}
}

func TestAssetsNeverFallbackToIndex(t *testing.T) {
	fx := newFixture(t)
	h := New(Config{Root: fx.root, Default: "default", Fallback: true})
	htmlAccept := map[string]string{"Accept": "text/html"}

	targets := []string{
		"/missing.js",
		"/missing.css",
		"/missing.json",
		"/missing.html",
		"/missing.woff2",
		"/favicon.ico",
		"/assets/missing",
		"/assets/sub/missing",
		"/alt/missing.js",
		"/alt/missing.css",
		"/alt/missing.json",
	}
	for _, target := range targets {
		rec := do(h, http.MethodGet, target, htmlAccept)
		expectStatus(t, rec, http.StatusNotFound)
		body := rec.Body.String()
		for _, marker := range []string{"default-index", "alt-index"} {
			if strings.Contains(body, marker) {
				t.Fatalf("%s: missing asset returned %q", target, body)
			}
		}
	}
}

func TestTraversalRejected(t *testing.T) {
	fx := newFixture(t)
	h := New(Config{Root: fx.root, Default: "default", Fallback: true})
	htmlAccept := map[string]string{"Accept": "text/html"}

	targets := []string{
		"/../default/index.html",
		"/..",
		"/./index.html",
		"/sub/../index.html",
		"/%2e%2e/default/index.html",
		"/%2E%2E/default/index.html",
		"/%2e/index.html",
		"/alt/..%2f..%2fdefault/index.html",
		"/alt/..%5cdefault%5cindex.html",
		`/alt/..\default\index.html`,
		"/index.html%00.js",
		"/alt/%00",
		"/assets/%2e%2e/%2e%2e/secret.txt",
	}
	for _, target := range targets {
		rec := do(h, http.MethodGet, target, htmlAccept)
		if rec.Code != http.StatusBadRequest && rec.Code != http.StatusNotFound {
			t.Errorf("%s: status = %d, want 400 or 404", target, rec.Code)
		}
		body := rec.Body.String()
		for _, marker := range []string{"TOP-SECRET", "default-index", "alt-index", "outside-index"} {
			if strings.Contains(body, marker) {
				t.Errorf("%s: leaked %q in %q", target, marker, body)
			}
		}
	}

	if !fx.symlinks {
		t.Log("symlink escape assertions skipped: symlinks unavailable")
		return
	}
	for _, target := range []string{
		"/escape.txt",
		"/escape",
		"/escapedir/secret.txt",
		"/escapedir/",
		"/escapedir/index.html",
	} {
		rec := do(h, http.MethodGet, target, htmlAccept)
		if rec.Code != http.StatusNotFound && rec.Code != http.StatusBadRequest {
			t.Errorf("symlink %s: status = %d, want 400 or 404; body = %q", target, rec.Code, rec.Body.String())
		}
		body := rec.Body.String()
		for _, marker := range []string{"TOP-SECRET", "outside-index"} {
			if strings.Contains(body, marker) {
				t.Errorf("symlink %s: leaked %q in %q", target, marker, body)
			}
		}
	}
}

func TestMethodNotAllowed(t *testing.T) {
	fx := newFixture(t)
	h := New(Config{Root: fx.root, Default: "default", Fallback: true})

	for _, method := range []string{
		http.MethodPost,
		http.MethodPut,
		http.MethodPatch,
		http.MethodDelete,
		http.MethodOptions,
	} {
		rec := do(h, method, "/", nil)
		expectStatus(t, rec, http.StatusMethodNotAllowed)
		expectHeader(t, rec, "Allow", "GET, HEAD")
		expectHeader(t, rec, "Content-Type", "text/plain; charset=utf-8")
		if !strings.Contains(rec.Body.String(), "method not allowed") {
			t.Fatalf("%s body = %q, want plain text method not allowed", method, rec.Body.String())
		}
	}
}

func TestMissingRootAndDefault(t *testing.T) {
	t.Run("missing root", func(t *testing.T) {
		root := filepath.Join(t.TempDir(), "no-such-root")
		h := New(Config{Root: root, Default: "default", Fallback: true})
		for _, target := range []string{"/", "/app.js", "/alt/"} {
			rec := do(h, http.MethodGet, target, nil)
			expectStatus(t, rec, http.StatusServiceUnavailable)
			if !strings.Contains(rec.Body.String(), root) {
				t.Fatalf("body = %q, want it to name %q", rec.Body.String(), root)
			}
			if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/plain") {
				t.Fatalf("Content-Type = %q, want text/plain", ct)
			}
		}
	})

	t.Run("root is a file", func(t *testing.T) {
		root := filepath.Join(t.TempDir(), "rootfile")
		writeFile(t, root, "not a directory")
		h := New(Config{Root: root, Default: "default"})
		rec := do(h, http.MethodGet, "/", nil)
		expectStatus(t, rec, http.StatusServiceUnavailable)
		if !strings.Contains(rec.Body.String(), root) {
			t.Fatalf("body = %q, want it to name %q", rec.Body.String(), root)
		}
	})

	t.Run("missing default theme", func(t *testing.T) {
		root := filepath.Join(t.TempDir(), "themes")
		writeFile(t, filepath.Join(root, "alt", "index.html"), "<html>alt-index</html>")
		h := New(Config{Root: root, Default: "default", Fallback: true})
		wantPath := filepath.Join(root, "default")
		for _, target := range []string{"/", "/alt/"} {
			rec := do(h, http.MethodGet, target, nil)
			expectStatus(t, rec, http.StatusServiceUnavailable)
			if !strings.Contains(rec.Body.String(), wantPath) {
				t.Fatalf("body = %q, want it to name %q", rec.Body.String(), wantPath)
			}
		}
	})

	t.Run("empty default id", func(t *testing.T) {
		root := filepath.Join(t.TempDir(), "themes")
		writeFile(t, filepath.Join(root, "default", "index.html"), "<html>default-index</html>")
		h := New(Config{Root: root, Default: ""})
		rec := do(h, http.MethodGet, "/", nil)
		expectStatus(t, rec, http.StatusServiceUnavailable)
		if body := rec.Body.String(); body == "" || !strings.Contains(body, root) {
			t.Fatalf("body = %q, want explanatory text naming %q", body, root)
		}
	})

	t.Run("empty root", func(t *testing.T) {
		h := New(Config{Default: "default"})
		rec := do(h, http.MethodGet, "/", nil)
		expectStatus(t, rec, http.StatusServiceUnavailable)
		if rec.Body.Len() == 0 {
			t.Fatal("expected explanatory body for unconfigured root")
		}
	})

	t.Run("head missing root has no body", func(t *testing.T) {
		root := filepath.Join(t.TempDir(), "no-such-root")
		h := New(Config{Root: root, Default: "default"})
		rec := do(h, http.MethodHead, "/", nil)
		expectStatus(t, rec, http.StatusServiceUnavailable)
		if rec.Body.Len() != 0 {
			t.Fatalf("HEAD body length = %d, want 0", rec.Body.Len())
		}
	})
}

func TestCacheHeaders(t *testing.T) {
	fx := newFixture(t)
	h := New(Config{Root: fx.root, Default: "default", Fallback: true})

	cases := []struct {
		target string
		want   string
	}{
		{"/", cacheNoCache},
		{"/index.html", cacheNoCache},
		{"/alt/", cacheNoCache},
		{"/alt/index.html", cacheNoCache},
		{"/app.js", cacheNoCache},
		{"/alt/app.js", cacheNoCache},
		{"/AbCd1234.js", cacheNoCache},
		{"/assets/plain.js", cacheNoCache},
		{"/assets/short-abc.js", cacheNoCache},
		{"/assets/seven-1234567.js", cacheNoCache},
		{"/assets/hash_12345678.js", cacheNoCache},
		{"/assets/index-AbCd1234.js", cacheImmutable},
		{"/assets/AbCd1234.js", cacheImmutable},
		{"/assets/app-12345678.css", cacheImmutable},
		{"/assets/nine-123456789.js", cacheImmutable},
		{"/assets/nested/deep-FeedC0de.js", cacheImmutable},
		{"/alt/assets/app-12345678.css", cacheImmutable},
		{"/assets/worker.js", cacheNoCache},
		{"/alt/assets/worker.js", cacheNoCache},
		{"/default/assets/worker.js", cacheNoCache},
	}
	for _, tc := range cases {
		t.Run(tc.target, func(t *testing.T) {
			rec := do(h, http.MethodGet, tc.target, nil)
			expectStatus(t, rec, http.StatusOK)
			expectHeader(t, rec, "Cache-Control", tc.want)
		})
	}
	if cacheImmutable != "public, max-age=31536000, immutable" {
		t.Fatalf("cacheImmutable = %q", cacheImmutable)
	}
}

func TestHeadMirrorsGet(t *testing.T) {
	fx := newFixture(t)
	h := New(Config{Root: fx.root, Default: "default", Fallback: true})

	cases := []struct {
		target  string
		headers map[string]string
	}{
		{"/", nil},
		{"/app.js", nil},
		{"/assets/worker.js", nil},
		{"/alt/assets/worker.js", nil},
		{"/assets/index-AbCd1234.js", nil},
		{"/alt/", nil},
		{"/missing/route", map[string]string{"Accept": "text/html"}},
		{"/popout/chat.context", map[string]string{"Accept": "text/html"}},
		{"/missing.js", nil},
	}
	for _, tc := range cases {
		t.Run(tc.target, func(t *testing.T) {
			get := do(h, http.MethodGet, tc.target, tc.headers)
			head := do(h, http.MethodHead, tc.target, tc.headers)
			if head.Code != get.Code {
				t.Fatalf("HEAD status = %d, GET status = %d", head.Code, get.Code)
			}
			if head.Body.Len() != 0 {
				t.Fatalf("HEAD body length = %d, want 0", head.Body.Len())
			}
			for _, key := range []string{"Content-Type", "Cache-Control", "Content-Length"} {
				if got, want := head.Header().Get(key), get.Header().Get(key); got != want {
					t.Fatalf("HEAD %s = %q, GET %s = %q", key, got, key, want)
				}
			}
			if get.Code == http.StatusOK || get.Code == http.StatusNotFound {
				if got, want := head.Header().Get("Content-Length"), strconv.Itoa(get.Body.Len()); got != want {
					t.Fatalf("Content-Length = %q, want GET body length %s", got, want)
				}
			}
		})
	}
}

func TestMIMETypes(t *testing.T) {
	fx := newFixture(t)
	h := New(Config{Root: fx.root, Default: "default"})

	cases := []struct {
		target string
		want   string
	}{
		{"/", "text/html; charset=utf-8"},
		{"/app.js", "text/javascript; charset=utf-8"},
		{"/mod.mjs", "text/javascript; charset=utf-8"},
		{"/sub/page.js", "text/javascript; charset=utf-8"},
		{"/assets/app-12345678.css", "text/css; charset=utf-8"},
		{"/data.json", "application/json"},
		{"/logo.svg", "image/svg+xml"},
		{"/mod.wasm", "application/wasm"},
		{"/font.woff2", "font/woff2"},
	}
	for _, tc := range cases {
		t.Run(tc.target, func(t *testing.T) {
			rec := do(h, http.MethodGet, tc.target, nil)
			expectStatus(t, rec, http.StatusOK)
			expectHeader(t, rec, "Content-Type", tc.want)
		})
	}
}

func TestMissingAssets404(t *testing.T) {
	fx := newFixture(t)
	h := New(Config{Root: fx.root, Default: "default", Fallback: true})
	htmlAccept := map[string]string{"Accept": "text/html"}

	for _, target := range []string{"/missing.js", "/missing.css", "/missing.json", "/alt/missing.js", "/alt/missing.css"} {
		rec := do(h, http.MethodGet, target, htmlAccept)
		expectStatus(t, rec, http.StatusNotFound)
		expectHeader(t, rec, "Content-Type", "text/plain; charset=utf-8")
	}
}

func TestRevalidationComparesContent(t *testing.T) {
	fx := newFixture(t)
	h := New(Config{Root: fx.root, Default: "default"})
	get := func(path string, header map[string]string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		for k, v := range header {
			req.Header.Set(k, v)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}
	for _, path := range []string{"/", "/assets/worker.js"} {
		first := get(path, nil)
		tag := first.Header().Get("ETag")
		if tag == "" || first.Header().Get("Last-Modified") != "" {
			t.Fatalf("%s: ETag = %q, Last-Modified = %q", path, tag, first.Header().Get("Last-Modified"))
		}
		if rec := get(path, map[string]string{"If-None-Match": tag}); rec.Code != http.StatusNotModified {
			t.Fatalf("%s: unchanged status = %d", path, rec.Code)
		}
	}

	// A rollback: different content, same size, older file date.
	index := filepath.Join(fx.root, "default", "index.html")
	tag := get("/", nil).Header().Get("ETag")
	writeFile(t, index, "<html>DEFAULT-INDEX</html>")
	old := time.Date(2000, 1, 1, 0, 0, 0, 0, time.UTC)
	if err := os.Chtimes(index, old, old); err != nil {
		t.Fatal(err)
	}
	for _, header := range []map[string]string{
		{"If-None-Match": tag},
		{"If-Modified-Since": time.Now().UTC().Format(http.TimeFormat)},
	} {
		rec := get("/", header)
		if rec.Code != http.StatusOK || rec.Body.String() != "<html>DEFAULT-INDEX</html>" {
			t.Fatalf("%v: status = %d body = %q", header, rec.Code, rec.Body.String())
		}
	}
}
