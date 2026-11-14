package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// TestListModels covers envelope/bare-array decoding, auth, and the
// provider-error path used by the settings model picker.
func TestListModels(t *testing.T) {
	t.Parallel()

	var auth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth = r.Header.Get("Authorization")
		switch r.URL.Path {
		case "/envelope/models":
			_, _ = w.Write([]byte(`{"data":[{"id":"zeta"},{"id":"alpha","owned_by":"acme"},{"id":""}]}`))
		case "/bare/models":
			_, _ = w.Write([]byte(`[{"id":"beta"}]`))
		case "/bad/models":
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":"bad key"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)

	client := NewClient()
	ctx := context.Background()

	models, err := client.ListModels(ctx,
		ResolvedConnection{Connection: srv.URL + "/envelope", AuthScheme: "bearer"}, "secret-key")
	if err != nil {
		t.Fatalf("ListModels envelope: %v", err)
	}
	if len(models) != 2 || models[0].ID != "alpha" || models[1].ID != "zeta" {
		t.Fatalf("models = %+v, want sorted alpha,zeta", models)
	}
	if models[0].OwnedBy != "acme" {
		t.Fatalf("owned_by = %q", models[0].OwnedBy)
	}
	if auth != "Bearer secret-key" {
		t.Fatalf("auth header = %q", auth)
	}

	bare, err := client.ListModels(ctx,
		ResolvedConnection{Connection: srv.URL + "/bare", AuthScheme: "none"}, "")
	if err != nil {
		t.Fatalf("ListModels bare: %v", err)
	}
	if len(bare) != 1 || bare[0].ID != "beta" {
		t.Fatalf("bare models = %+v", bare)
	}

	if _, err := client.ListModels(ctx,
		ResolvedConnection{Connection: srv.URL + "/bad", AuthScheme: "bearer"}, "nope"); err == nil {
		t.Fatal("provider 401 should fail")
	} else if !strings.Contains(err.Error(), "401") || !strings.Contains(err.Error(), "bad key") {
		t.Fatalf("error = %v, want status + body", err)
	}
}

// TestCheckHealth classifies reachable, auth, and unreachable probes.
func TestCheckHealth(t *testing.T) {
	t.Parallel()

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/models" {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("Authorization") == "Bearer bad" {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":"bad key"}`))
			return
		}
		_, _ = w.Write([]byte(`{"data":[{"id":"a"},{"id":"b"}]}`))
	}))
	t.Cleanup(srv.Close)

	client := NewClient()
	ctx := context.Background()

	ok := client.CheckHealth(ctx, ResolvedConnection{Connection: srv.URL, AuthScheme: "bearer"}, "good")
	if !ok.OK || !ok.Reachable || ok.Models != 2 {
		t.Fatalf("healthy result = %+v", ok)
	}

	auth := client.CheckHealth(ctx, ResolvedConnection{Connection: srv.URL, AuthScheme: "bearer"}, "bad")
	if auth.OK || !auth.Reachable || !strings.Contains(auth.Error, "401") {
		t.Fatalf("auth result = %+v", auth)
	}

	dead := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	deadURL := dead.URL
	dead.Close()
	down := client.CheckHealth(ctx, ResolvedConnection{Connection: deadURL, AuthScheme: "none"}, "")
	if down.OK || down.Reachable {
		t.Fatalf("down result = %+v", down)
	}
}
