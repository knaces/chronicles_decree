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

	if _, _, err := fetchImageURL(context.Background(), srv.Client(), srv.URL, 1<<20, false, false); err == nil {
		t.Fatal("local result URL should be refused for a remote provider")
	}
	data, mime, err := fetchImageURL(context.Background(), srv.Client(), srv.URL, 1<<20, true, false)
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
	if _, _, err := fetchImageURL(context.Background(), srv.Client(), srv.URL, 1<<20, true, false); err == nil {
		t.Fatal("non-image body should be rejected")
	}
}

// TestGuardedImageClientHops pins the redirect and dial guards: an untrusted
// fetch rejects a redirect to a local host and refuses to dial a local IP,
// while a trusted proxy or a local provider is allowed through.
func TestGuardedImageClientHops(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	guarded := guardedImageClient(ctx, nil, false, false)
	local, _ := http.NewRequest(http.MethodGet, "http://127.0.0.1/x", nil)
	if err := guarded.CheckRedirect(local, []*http.Request{local}); err == nil {
		t.Fatal("redirect to a local host should be refused")
	}
	tr, ok := guarded.Transport.(*http.Transport)
	if !ok {
		t.Fatalf("transport = %T", guarded.Transport)
	}
	if _, err := tr.DialContext(ctx, "tcp", "127.0.0.1:80"); err == nil {
		t.Fatal("dialing a local result address should be refused")
	}
	trusted := guardedImageClient(ctx, nil, false, true)
	if err := trusted.CheckRedirect(local, []*http.Request{local}); err != nil {
		t.Fatalf("trusted proxy redirect = %v", err)
	}
	localOK := guardedImageClient(ctx, nil, true, false)
	if err := localOK.CheckRedirect(local, []*http.Request{local}); err != nil {
		t.Fatalf("local provider redirect = %v", err)
	}
}
