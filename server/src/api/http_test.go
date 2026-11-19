package api_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/src/api"
)

// TestDoRequest pins the shared outbound scaffolding: URL join, config
// headers, auth precedence, body content type, and status mapping.
func TestDoRequest(t *testing.T) {
	t.Parallel()
	var gotPath, gotAuth, gotCustom, gotContentType string
	var gotBody map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotAuth = r.Header.Get("Authorization")
		gotCustom = r.Header.Get("X-Custom")
		gotContentType = r.Header.Get("Content-Type")
		_ = json.NewDecoder(r.Body).Decode(&gotBody)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	t.Cleanup(srv.Close)

	rc := api.ResolvedConnection{
		Connection: srv.URL, AuthScheme: "bearer",
		Headers: map[string]string{"X-Custom": "yes"},
	}
	res, err := api.DoRequest(context.Background(), nil, rc, "sk-1", api.OutboundRequest{
		Method: http.MethodPost, Path: "/v1/test", Body: []byte(`{"a":1}`),
	})
	if err != nil {
		t.Fatalf("DoRequest: %v", err)
	}
	res.Body.Close()
	if gotPath != "/v1/test" || gotAuth != "Bearer sk-1" || gotCustom != "yes" {
		t.Fatalf("path=%q auth=%q custom=%q", gotPath, gotAuth, gotCustom)
	}
	if gotContentType != "application/json" || gotBody["a"] != float64(1) {
		t.Fatalf("content-type=%q body=%v", gotContentType, gotBody)
	}
}

// TestDoJSONStatus pins the typed error and the body limit path.
func TestDoJSONStatus(t *testing.T) {
	t.Parallel()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Retry-After", time.Now().Add(2*time.Second).UTC().Format(http.TimeFormat))
		http.Error(w, "busy", http.StatusServiceUnavailable)
	}))
	t.Cleanup(srv.Close)

	rc := api.ResolvedConnection{Connection: srv.URL}
	_, err := api.DoJSON(context.Background(), nil, rc, "", api.OutboundRequest{
		Method: http.MethodGet, Path: "/models",
	}, 1024)
	var httpErr *api.HTTPError
	if !errors.As(err, &httpErr) {
		t.Fatalf("err = %v, want HTTPError", err)
	}
	if httpErr.StatusCode != http.StatusServiceUnavailable || !strings.Contains(httpErr.Body, "busy") {
		t.Fatalf("httpErr = %+v", httpErr)
	}
	// HTTP-date Retry-After is honored (the image copy used to ignore it).
	if httpErr.RetryAfter <= 0 || httpErr.RetryAfter > 3*time.Second {
		t.Fatalf("retry-after = %v", httpErr.RetryAfter)
	}
}

// TestDoRequestRequiresBaseURL pins the precondition guard.
func TestDoRequestRequiresBaseURL(t *testing.T) {
	t.Parallel()
	_, err := api.DoRequest(context.Background(), nil, api.ResolvedConnection{}, "", api.OutboundRequest{Path: "/x"})
	if err == nil || !strings.Contains(err.Error(), "base URL") {
		t.Fatalf("err = %v", err)
	}
}
