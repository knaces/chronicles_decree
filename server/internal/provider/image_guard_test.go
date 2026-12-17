package provider

import (
	"bytes"
	"context"
	"encoding/base64"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
)

const guardTestPNGBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

func guardTestPNG(t *testing.T) []byte {
	t.Helper()
	data, err := base64.StdEncoding.DecodeString(guardTestPNGBase64)
	if err != nil {
		t.Fatalf("decode png: %v", err)
	}
	return data
}

func TestImageAddrGuards(t *testing.T) {
	for _, raw := range []string{
		"127.0.0.1", "::1", "10.0.0.1", "172.16.0.1", "192.168.1.1",
		"169.254.1.1", "0.0.0.0", "100.64.0.1", "fc00::1", "fe80::1", "224.0.0.1",
	} {
		addr, err := netip.ParseAddr(raw)
		if err != nil {
			t.Fatalf("parse %q: %v", raw, err)
		}
		if !isForbiddenImageAddr(addr) {
			t.Errorf("%s was not forbidden", raw)
		}
	}
	for _, raw := range []string{"8.8.8.8", "1.1.1.1", "2001:4860:4860::8888"} {
		addr, err := netip.ParseAddr(raw)
		if err != nil {
			t.Fatalf("parse %q: %v", raw, err)
		}
		if isForbiddenImageAddr(addr) {
			t.Errorf("%s was wrongly forbidden", raw)
		}
	}
}

func TestUpstreamBaseAllowsLocalResult(t *testing.T) {
	cases := []struct {
		name string
		row  API
		want bool
	}{
		{"api loopback ip", API{EndpointMode: "api", BaseURL: "http://127.0.0.1:8080/v1"}, true},
		{"api localhost", API{EndpointMode: "api", BaseURL: "http://localhost:8080/v1"}, true},
		{"api private", API{EndpointMode: "api", BaseURL: "http://192.168.1.5:8080"}, true},
		{"api remote", API{EndpointMode: "api", BaseURL: "https://api.openai.com/v1"}, false},
		{"fixed loopback", API{EndpointMode: "fixed", FixedHost: "127.0.0.1"}, true},
		{"fixed remote", API{EndpointMode: "fixed", FixedHost: "10.0.0.5"}, true},
		{"fixed public", API{EndpointMode: "fixed", FixedHost: "example.com"}, false},
	}
	for _, tc := range cases {
		if got := upstreamBaseAllowsLocalResult(tc.row); got != tc.want {
			t.Errorf("%s: got %v, want %v", tc.name, got, tc.want)
		}
	}
}

func TestFetchImageURLGuards(t *testing.T) {
	png := guardTestPNG(t)

	t.Run("rejects local when not allowed", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write(png)
		}))
		defer srv.Close()
		_, err := fetchImageURL(context.Background(), srv.URL+"/x.png", maxImageResultBytes, false)
		if err == nil || !strings.Contains(err.Error(), "refusing local result address") {
			t.Fatalf("err = %v", err)
		}
		_, err = fetchImageURL(context.Background(), "http://localhost:1234/x.png", maxImageResultBytes, false)
		if err == nil || !strings.Contains(err.Error(), "refusing local result address") {
			t.Fatalf("localhost err = %v", err)
		}
	})

	t.Run("allows local when upstream is local", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/plain")
			_, _ = w.Write(png)
		}))
		defer srv.Close()
		data, err := fetchImageURL(context.Background(), srv.URL+"/x.png", maxImageResultBytes, true)
		if err != nil {
			t.Fatalf("fetchImageURL: %v", err)
		}
		if !bytes.Equal(data, png) {
			t.Fatalf("data mismatch")
		}
	})

	t.Run("scheme non-image size status and redirects", func(t *testing.T) {
		textSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/text":
				_, _ = io.WriteString(w, "hello")
			case "/missing":
				w.WriteHeader(http.StatusNotFound)
			case "/large":
				_, _ = w.Write(png)
			default:
				_, _ = w.Write(png)
			}
		}))
		defer textSrv.Close()
		for _, raw := range []string{"file:///etc/passwd", "ftp://127.0.0.1/x", "not a url"} {
			if _, err := fetchImageURL(context.Background(), raw, maxImageResultBytes, true); err == nil || !strings.Contains(err.Error(), "unsupported result URL") {
				t.Fatalf("%q err = %v", raw, err)
			}
		}
		// The media owner rejects unsupported formats at the executor boundary;
		// fetchImageURL returns raw bytes without a parallel image allowlist.
		if data, err := fetchImageURL(context.Background(), textSrv.URL+"/text", maxImageResultBytes, true); err != nil || string(data) != "hello" {
			t.Fatalf("text fetch = %q, %v", data, err)
		}
		if _, err := fetchImageURL(context.Background(), textSrv.URL+"/large", int64(len(png)-1), true); err == nil || !strings.Contains(err.Error(), "exceeds") {
			t.Fatalf("oversize err = %v", err)
		}
		_, err := fetchImageURL(context.Background(), textSrv.URL+"/missing", maxImageResultBytes, true)
		if err == nil || !strings.Contains(err.Error(), "404") {
			t.Fatalf("missing err = %v", err)
		}

		var redirectSrv *httptest.Server
		redirectSrv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/start" {
				http.Redirect(w, r, redirectSrv.URL+"/hop", http.StatusFound)
				return
			}
			http.Redirect(w, r, redirectSrv.URL+"/hop", http.StatusFound)
		}))
		defer redirectSrv.Close()
		if _, err := fetchImageURL(context.Background(), redirectSrv.URL+"/start", maxImageResultBytes, true); err == nil || !strings.Contains(err.Error(), "redirect") {
			t.Fatalf("redirect err = %v", err)
		}
	})
}

func TestImageBackendCustomRegistry(t *testing.T) {
	snap := ConnectionSnapshot{Type: "image", Protocol: api.ProtocolOpenAI}
	if _, err := ImageBackendFor(snap); err != nil {
		t.Fatalf("default registry backend: %v", err)
	}
	if _, err := ImageBackendFor(snap, api.NewRegistry()); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("empty registry backend err = %v, want not_configured", err)
	}
}

func TestStoredEndpointModeValidation(t *testing.T) {
	for _, mode := range []string{"api", "fixed"} {
		if err := validateStoredEndpointMode(API{EndpointMode: mode}); err != nil {
			t.Fatalf("%s rejected: %v", mode, err)
		}
	}
	for _, mode := range []string{"client", "", "bridge"} {
		if err := validateStoredEndpointMode(API{EndpointMode: mode}); !apperr.Is(err, apperr.CodeNotConfigured) {
			t.Fatalf("%q err = %v, want not_configured", mode, err)
		}
	}
}

func TestDecodeImageDataVariants(t *testing.T) {
	png := guardTestPNG(t)
	ctx := context.Background()

	got, err := decodeImageData(ctx, api.ImageData{B64JSON: guardTestPNGBase64, RevisedPrompt: "rev"}, false, false)
	if err != nil || !bytes.Equal(got.Data, png) || got.MIME != "image/png" || got.RevisedPrompt != "rev" {
		t.Fatalf("b64 decode got=%+v err=%v", got, err)
	}
	got, err = decodeImageData(ctx, api.ImageData{URL: "data:image/png;base64," + guardTestPNGBase64}, false, false)
	if err != nil || !bytes.Equal(got.Data, png) || got.MIME != "image/png" {
		t.Fatalf("data url decode got=%+v err=%v", got, err)
	}
	if _, err := decodeImageData(ctx, api.ImageData{URL: guardTestPNGBase64}, false, false); err == nil {
		t.Fatal("bare base64 accepted without native source")
	}
	got, err = decodeImageData(ctx, api.ImageData{URL: guardTestPNGBase64}, true, false)
	if err != nil || !bytes.Equal(got.Data, png) || got.MIME != "image/png" {
		t.Fatalf("native bare base64 got=%+v err=%v", got, err)
	}
	if _, err := decodeImageData(ctx, api.ImageData{URL: "data:image/png,notbase64"}, false, false); err == nil {
		t.Fatal("non-base64 data URL accepted")
	}
	if _, err := decodeImageData(ctx, api.ImageData{B64JSON: "!!!"}, false, false); err == nil {
		t.Fatal("invalid base64 accepted")
	}
	if _, err := decodeImageData(ctx, api.ImageData{}, false, false); err == nil {
		t.Fatal("empty image data accepted")
	}
}
