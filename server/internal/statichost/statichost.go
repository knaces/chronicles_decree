// Package statichost serves built UI theme folders as static files.
//
// It maps "/" and unmatched paths to the configured default theme,
// "/<theme>/..." to a theme folder directly under the configured root,
// resolves directory paths to their index.html, rejects traversal, and sets
// cache headers. Security headers and API routing precedence are owned by the
// HTTP edge, not this package.
//
// Non-file responses are plain text: non-GET/HEAD requests receive 405 with
// "Allow: GET, HEAD"; traversal or malformed paths receive 400; a missing
// themes root or default theme directory receives 503 naming the unavailable
// path; missing themes and assets receive 404. HEAD mirrors GET (headers and
// status, no body).
package statichost

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// Config configures a static theme host.
type Config struct {
	// Root is the directory containing theme folders.
	Root string
	// Default is the theme folder served at "/" and for unmatched paths.
	Default string
	// Fallback enables serving the selected theme's root index.html for
	// non-asset HTML navigation requests (paths whose final segment has no
	// static asset extension and are not under assets/) that do not match a file.
	Fallback bool
}

// Host serves theme folders from Config.Root as an http.Handler.
type Host struct {
	cfg Config
}

// New returns a static theme host for cfg.
func New(cfg Config) *Host { return &Host{cfg: cfg} }

const (
	cacheNoCache   = "no-cache"
	cacheImmutable = "public, max-age=31536000, immutable"
	// workerEntry is the deterministic, unhashed worker entry basename emitted
	// under assets/ by a UI build. Browsers must always revalidate it so they
	// never keep running an old cached worker script across builds.
	workerEntry = "worker.js"
)

var (
	errEscapes = errors.New("statichost: path escapes theme root")
	errNotFile = errors.New("statichost: not a regular file")
)

// ServeHTTP serves GET and HEAD requests from the configured theme root.
// Other methods receive 405 plain text with Allow: GET, HEAD.
func (h *Host) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		writeText(w, r, http.StatusMethodNotAllowed, "method not allowed\n")
		return
	}

	root := h.cfg.Root
	if root == "" {
		writeText(w, r, http.StatusServiceUnavailable, "static host: themes root is not configured\n")
		return
	}
	absRoot, err := filepath.Abs(root)
	if err != nil {
		writeText(w, r, http.StatusServiceUnavailable, fmt.Sprintf("static host: themes root is unavailable: %s\n", root))
		return
	}
	rootInfo, err := os.Stat(absRoot)
	if err != nil || !rootInfo.IsDir() {
		writeText(w, r, http.StatusServiceUnavailable, fmt.Sprintf("static host: themes root is unavailable: %s\n", root))
		return
	}
	resolvedRoot, err := filepath.EvalSymlinks(absRoot)
	if err != nil {
		writeText(w, r, http.StatusServiceUnavailable, fmt.Sprintf("static host: themes root is unavailable: %s\n", root))
		return
	}

	defaultID := h.cfg.Default
	defaultDir := filepath.Join(absRoot, defaultID)
	defaultDisplay := filepath.Join(root, defaultID)
	if defaultID == "" {
		writeText(w, r, http.StatusServiceUnavailable, fmt.Sprintf("static host: default theme is not configured (themes root: %s)\n", root))
		return
	}
	if !validSegment(defaultID) {
		writeText(w, r, http.StatusServiceUnavailable, fmt.Sprintf("static host: default theme directory is unavailable: %s\n", defaultDisplay))
		return
	}
	defaultResolved, ok := resolveDirWithin(defaultDir, resolvedRoot)
	if !ok {
		writeText(w, r, http.StatusServiceUnavailable, fmt.Sprintf("static host: default theme directory is unavailable: %s\n", defaultDisplay))
		return
	}

	segs, ok := parseSegments(r.URL)
	if !ok {
		writeText(w, r, http.StatusBadRequest, "bad request\n")
		return
	}

	themeDir := defaultDir
	themeResolved := defaultResolved
	rel := segs
	if len(segs) > 0 {
		if resolved, isTheme := resolveDirWithin(filepath.Join(absRoot, segs[0]), resolvedRoot); isTheme {
			themeDir = filepath.Join(absRoot, segs[0])
			themeResolved = resolved
			rel = segs[1:]
		}
	}

	h.serveTheme(w, r, themeDir, themeResolved, rel)
}

func (h *Host) serveTheme(w http.ResponseWriter, r *http.Request, themeDir, themeResolved string, rel []string) {
	target := themeDir
	for _, seg := range rel {
		target = filepath.Join(target, seg)
	}
	if !withinDir(themeDir, target) {
		notFound(w, r)
		return
	}

	if info, err := os.Stat(target); err == nil {
		if info.IsDir() {
			idx := filepath.Join(target, "index.html")
			if resolved, ierr := resolveRegularFile(idx, themeResolved); ierr == nil {
				serveFile(w, r, resolved, appendRel(rel, "index.html"))
				return
			} else if errors.Is(ierr, errEscapes) {
				notFound(w, r)
				return
			}
			// Directory without a usable index: fall through to fallback/404.
		} else {
			if resolved, rerr := resolveRegularFile(target, themeResolved); rerr == nil {
				serveFile(w, r, resolved, rel)
				return
			}
			notFound(w, r)
			return
		}
	}

	if h.cfg.Fallback && isNavigationPath(rel) && !underAssets(rel) && AcceptsHTML(r.Header.Get("Accept")) {
		idx := filepath.Join(themeDir, "index.html")
		if resolved, err := resolveRegularFile(idx, themeResolved); err == nil {
			serveFile(w, r, resolved, []string{"index.html"})
			return
		}
	}
	notFound(w, r)
}

func serveFile(w http.ResponseWriter, r *http.Request, abs string, rel []string) {
	f, err := os.Open(abs)
	if err != nil {
		notFound(w, r)
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		notFound(w, r)
		return
	}
	name := filepath.Base(abs)
	w.Header().Set("Content-Type", contentTypeFor(name))
	cache := cacheControl(rel)
	w.Header().Set("Cache-Control", cache)
	modTime := info.ModTime()
	if cache == cacheNoCache {
		// Revalidated files are compared by content, never by date: a
		// replaced bundle (such as a rollback) may carry older or equal
		// file dates. The zero time drops Last-Modified and ignores
		// If-Modified-Since.
		modTime = time.Time{}
		tag, err := contentTag(f)
		if _, serr := f.Seek(0, io.SeekStart); serr != nil {
			notFound(w, r)
			return
		}
		if err == nil {
			w.Header().Set("ETag", tag)
		}
	}
	http.ServeContent(w, r, name, modTime, f)
}

// contentTag returns a strong entity tag for the bytes of r.
func contentTag(r io.Reader) (string, error) {
	h := sha256.New()
	if _, err := io.Copy(h, r); err != nil {
		return "", err
	}
	return `"` + hex.EncodeToString(h.Sum(nil)[:16]) + `"`, nil
}

// parseSegments validates the URL path and returns its decoded path segments.
// Dot segments, backslashes, NUL bytes, and percent-encoded variants of those
// (including encoded slashes) are rejected.
func parseSegments(u *url.URL) ([]string, bool) {
	decoded := u.Path
	if decoded == "" {
		decoded = "/"
	}
	if !strings.HasPrefix(decoded, "/") {
		return nil, false
	}
	if strings.ContainsAny(decoded, "\\\x00") {
		return nil, false
	}

	escaped := u.EscapedPath()
	if !strings.HasPrefix(escaped, "/") {
		return nil, false
	}
	for _, part := range strings.Split(strings.TrimPrefix(escaped, "/"), "/") {
		if part == "" {
			continue
		}
		dec, err := url.PathUnescape(part)
		if err != nil || dec == "." || dec == ".." || strings.ContainsAny(dec, "/\\\x00") {
			return nil, false
		}
	}

	var segs []string
	for _, part := range strings.Split(strings.TrimPrefix(decoded, "/"), "/") {
		if part == "" {
			continue
		}
		if part == "." || part == ".." || strings.ContainsAny(part, "\\\x00") {
			return nil, false
		}
		segs = append(segs, part)
	}
	return segs, true
}

func validSegment(seg string) bool {
	return seg != "" && seg != "." && seg != ".." && !strings.ContainsAny(seg, "/\\\x00")
}

func resolveDirWithin(dir, resolvedRoot string) (string, bool) {
	info, err := os.Stat(dir)
	if err != nil || !info.IsDir() {
		return "", false
	}
	resolved, err := filepath.EvalSymlinks(dir)
	if err != nil || !withinDir(resolvedRoot, resolved) {
		return "", false
	}
	return resolved, true
}

func resolveRegularFile(path, root string) (string, error) {
	info, err := os.Stat(path)
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() {
		return "", errNotFile
	}
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", err
	}
	if !withinDir(root, resolved) {
		return "", errEscapes
	}
	if fi, err := os.Stat(resolved); err != nil || !fi.Mode().IsRegular() {
		return "", errNotFile
	}
	return resolved, nil
}

func withinDir(root, path string) bool {
	rel, err := filepath.Rel(root, path)
	if err != nil {
		return false
	}
	if rel == "." {
		return true
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func appendRel(rel []string, base string) []string {
	out := make([]string, len(rel), len(rel)+1)
	copy(out, rel)
	return append(out, base)
}

// staticAssetExtensions lists the static file extensions this host serves; a
// missing path whose final segment carries one of these never falls back to the
// theme index. Dotted navigation route ids (e.g. chat.party) use unknown
// extensions and remain navigation paths.
var staticAssetExtensions = map[string]struct{}{
	".html":        {},
	".htm":         {},
	".js":          {},
	".mjs":         {},
	".css":         {},
	".json":        {},
	".map":         {},
	".webmanifest": {},
	".svg":         {},
	".wasm":        {},
	".woff2":       {},
	".woff":        {},
	".ttf":         {},
	".otf":         {},
	".png":         {},
	".jpg":         {},
	".jpeg":        {},
	".gif":         {},
	".webp":        {},
	".ico":         {},
	".txt":         {},
	".xml":         {},
}

func hasStaticAssetExtension(segment string) bool {
	_, ok := staticAssetExtensions[strings.ToLower(filepath.Ext(segment))]
	return ok
}

func isNavigationPath(rel []string) bool {
	if len(rel) == 0 {
		return true
	}
	return !hasStaticAssetExtension(rel[len(rel)-1])
}

// IsStaticAssetPath reports whether the final segment of a URL path carries a
// static asset extension served by this host; the HTTP edge uses it to keep
// missing asset requests on API/static error paths while letting dotted
// navigation routes delegate to the static host.
func IsStaticAssetPath(path string) bool {
	trimmed := strings.Trim(path, "/")
	if trimmed == "" {
		return false
	}
	last := trimmed[strings.LastIndexByte(trimmed, '/')+1:]
	return hasStaticAssetExtension(last)
}

func underAssets(rel []string) bool {
	return len(rel) > 0 && rel[0] == "assets"
}

// AcceptsHTML reports whether an Accept header explicitly accepts text/html
// with a non-zero quality value.
func AcceptsHTML(accept string) bool {
	for _, item := range strings.Split(accept, ",") {
		parts := strings.Split(item, ";")
		if !strings.EqualFold(strings.TrimSpace(parts[0]), "text/html") {
			continue
		}
		q := 1.0
		for _, param := range parts[1:] {
			kv := strings.SplitN(strings.TrimSpace(param), "=", 2)
			if len(kv) != 2 || !strings.EqualFold(strings.TrimSpace(kv[0]), "q") {
				continue
			}
			if v, err := strconv.ParseFloat(strings.TrimSpace(kv[1]), 64); err == nil {
				q = v
			}
		}
		if q > 0 {
			return true
		}
	}
	return false
}

func cacheControl(rel []string) string {
	if len(rel) == 0 {
		return cacheNoCache
	}
	base := rel[len(rel)-1]
	if base == "index.html" {
		return cacheNoCache
	}
	if underAssets(rel) && base == workerEntry {
		return cacheNoCache
	}
	if underAssets(rel) && hasHashToken(base) {
		return cacheImmutable
	}
	return cacheNoCache
}

// hasHashToken reports whether a basename contains a "-" or "." delimited
// token of at least 8 alphanumeric characters, e.g. index-AbCd1234.js.
func hasHashToken(base string) bool {
	tokens := strings.FieldsFunc(base, func(r rune) bool { return r == '-' || r == '.' })
	for _, tok := range tokens {
		if len(tok) < 8 {
			continue
		}
		alnum := true
		for _, r := range tok {
			if !((r >= '0' && r <= '9') || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z')) {
				alnum = false
				break
			}
		}
		if alnum {
			return true
		}
	}
	return false
}

func contentTypeFor(name string) string {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".html", ".htm":
		return "text/html; charset=utf-8"
	case ".js", ".mjs":
		return "text/javascript; charset=utf-8"
	case ".css":
		return "text/css; charset=utf-8"
	case ".json", ".map":
		return "application/json"
	case ".webmanifest":
		return "application/manifest+json"
	case ".svg":
		return "image/svg+xml"
	case ".wasm":
		return "application/wasm"
	case ".woff2":
		return "font/woff2"
	case ".woff":
		return "font/woff"
	case ".ttf":
		return "font/ttf"
	case ".otf":
		return "font/otf"
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".gif":
		return "image/gif"
	case ".webp":
		return "image/webp"
	case ".ico":
		return "image/x-icon"
	case ".txt":
		return "text/plain; charset=utf-8"
	case ".xml":
		return "application/xml"
	}
	ext := strings.ToLower(filepath.Ext(name))
	if t := mime.TypeByExtension(ext); t != "" {
		return t
	}
	return "application/octet-stream"
}

func notFound(w http.ResponseWriter, r *http.Request) {
	writeText(w, r, http.StatusNotFound, "404 page not found\n")
}

func writeText(w http.ResponseWriter, r *http.Request, status int, body string) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	w.WriteHeader(status)
	if r.Method != http.MethodHead {
		io.WriteString(w, body)
	}
}
