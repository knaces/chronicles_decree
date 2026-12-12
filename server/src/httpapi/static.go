package httpapi

import (
	"io"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path"
	"regexp"
	"strings"

	"chronicles-decree/server/src/themeid"
)

// hashedAsset matches a content-hashed build file name: a '-' separator, at
// least eight hash characters, then the extension. Only files directly under
// <ui>/assets/ are treated as immutable.
var hashedAsset = regexp.MustCompile(`-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$`)

// staticHandler serves the built web UI folders under a build-only root. It
// owns the root redirect, theme id validation, cache policy, and the generic
// index fallback; it never renders a directory listing.
type staticHandler struct {
	fsys      fs.FS
	uiDefault string
}

// newStaticHandler builds the static host over root. An empty, invalid, or
// reserved uiDefault falls back to "default" with one log line, so a bad flag
// cannot brick boot.
func newStaticHandler(root, uiDefault string) http.Handler {
	h := &staticHandler{uiDefault: normalizeUIDefault(uiDefault)}
	if root != "" {
		h.fsys = os.DirFS(root)
	}
	return h
}

func normalizeUIDefault(id string) string {
	if themeid.Valid(id) && !themeid.Reserved(id) {
		return id
	}
	log.Printf("httpapi: ui default %q is not a servable UI id; using %q", id, "default")
	return "default"
}

func (h *staticHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	trailing := strings.HasSuffix(r.URL.Path, "/")
	cleaned, ok := cleanStaticPath(r.URL.Path)
	if !ok {
		writeUINotFound(w)
		return
	}
	if cleaned == "/" || cleaned == "/index.html" {
		target := "/" + h.uiDefault + "/"
		if r.URL.RawQuery != "" {
			target += "?" + r.URL.RawQuery
		}
		w.Header().Set("Cache-Control", "no-store")
		http.Redirect(w, r, target, http.StatusFound)
		return
	}

	seg, rest := splitFirstSegment(cleaned)
	if !themeid.Valid(seg) || themeid.Reserved(seg) || !h.hasThemeIndex(seg) {
		writeUINotFound(w)
		return
	}
	if rest == "" {
		if !trailing {
			staticRedirect(w, r, "/"+seg+"/", http.StatusMovedPermanently)
			return
		}
		h.serveFile(w, r, seg+"/index.html")
		return
	}

	name := strings.TrimSuffix(seg+"/"+rest, "/")
	info, err := fs.Stat(h.fsys, name)
	switch {
	case err == nil && info.IsDir():
		if !trailing {
			staticRedirect(w, r, cleaned+"/", http.StatusMovedPermanently)
			return
		}
		index := name + "/index.html"
		if idx, err := fs.Stat(h.fsys, index); err == nil && !idx.IsDir() {
			h.serveFile(w, r, index)
			return
		}
		writeUINotFound(w)
	case err == nil:
		h.serveFile(w, r, name)
	case !strings.Contains(path.Base(cleaned), "."):
		// Extension-less navigation under a known theme is a client route:
		// serve that theme's entry document so deep links survive refresh.
		h.serveFile(w, r, seg+"/index.html")
	default:
		writeUINotFound(w)
	}
}

// hasThemeIndex reports whether seg is a directory that contains index.html.
// Both stats are required: a folder without an entry document is not a UI.
func (h *staticHandler) hasThemeIndex(seg string) bool {
	if h.fsys == nil {
		return false
	}
	info, err := fs.Stat(h.fsys, seg)
	if err != nil || !info.IsDir() {
		return false
	}
	index, err := fs.Stat(h.fsys, seg+"/index.html")
	return err == nil && !index.IsDir()
}

func (h *staticHandler) serveFile(w http.ResponseWriter, r *http.Request, name string) {
	applyStaticCache(w.Header(), name)
	http.ServeFileFS(w, r, h.fsys, name)
}

// cleanStaticPath rejects traversal instead of cleaning it: r.URL.Path is
// already percent-decoded, so encoded dots arrive as "."/".." segments. A
// backslash is a separator on Windows, so it is never a legal segment either.
func cleanStaticPath(raw string) (string, bool) {
	if raw == "" || !strings.HasPrefix(raw, "/") || strings.ContainsRune(raw, 0) {
		return "", false
	}
	for _, seg := range strings.Split(raw, "/") {
		if seg == "." || seg == ".." || strings.ContainsRune(seg, '\\') {
			return "", false
		}
	}
	return path.Clean(raw), true
}

func splitFirstSegment(p string) (string, string) {
	seg, rest, _ := strings.Cut(strings.TrimPrefix(p, "/"), "/")
	return seg, rest
}

func staticRedirect(w http.ResponseWriter, r *http.Request, target string, status int) {
	if r.URL.RawQuery != "" {
		target += "?" + r.URL.RawQuery
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Location", target)
	w.WriteHeader(status)
}

// applyStaticCache is the single cache policy for served files: entry
// documents revalidate, content-hashed assets are immutable, everything else
// revalidates. No ETag is generated; ServeFileFS supplies Last-Modified.
func applyStaticCache(h http.Header, name string) {
	parts := strings.Split(name, "/")
	switch {
	case len(parts) == 2 && (parts[1] == "index.html" || parts[1] == "ui.json"):
		h.Set("Cache-Control", "no-cache")
	case len(parts) == 3 && parts[1] == "assets" && hashedAsset.MatchString(parts[2]):
		h.Set("Cache-Control", "public, max-age=31536000, immutable")
	default:
		h.Set("Cache-Control", "no-cache")
	}
}

const uiNotFoundHTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>UI not found</title></head>
<body>
<h1>UI not found</h1>
<p>This server hosts one built web UI folder per id. Build the web UI and
serve the output directory (each UI in its own folder with an index.html).</p>
</body>
</html>
`

// writeUINotFound is the one static 404 page; its copy names the build step
// so an empty or mis-pointed root is self-explanatory.
func writeUINotFound(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNotFound)
	_, _ = io.WriteString(w, uiNotFoundHTML)
}
