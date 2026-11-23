package image

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

// TestFetchImageURLGuardsLocalTargets pins B-40: a remote provider cannot make
// the server fetch a loopback/private URL, while a local provider may.
func TestFetchImageURLGuardsLocalTargets(t *testing.T) {
	t.Parallel()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write([]byte("\x89PNG\r\n\x1a\n"))
	}))
	defer srv.Close()

	if _, _, err := fetchImageURL(context.Background(), srv.Client(), srv.URL, 1<<20, false); err == nil {
		t.Fatal("local result URL should be refused for a remote provider")
	}
	data, mime, err := fetchImageURL(context.Background(), srv.Client(), srv.URL, 1<<20, true)
	if err != nil {
		t.Fatalf("local provider fetch: %v", err)
	}
	if mime != "image/png" || len(data) == 0 {
		t.Fatalf("data/mime = %d/%q", len(data), mime)
	}
}

// TestFetchImageURLRejectsNonImage pins the sniffed-type check.
func TestFetchImageURLRejectsNonImage(t *testing.T) {
	t.Parallel()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write([]byte("<html>not an image</html>"))
	}))
	defer srv.Close()
	if _, _, err := fetchImageURL(context.Background(), srv.Client(), srv.URL, 1<<20, true); err == nil {
		t.Fatal("non-image body should be rejected")
	}
}
