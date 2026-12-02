package api_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"chronicles-decree/server/src/api"
)

func TestListUpstreamProvidersOpenRouter(t *testing.T) {
	t.Parallel()
	var gotPath string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[{"slug":"openai","name":"OpenAI"},{"slug":"anthropic","name":"Anthropic"}]}`))
	}))
	t.Cleanup(srv.Close)

	rc := api.ResolvedConnection{API: api.ProviderOpenRouter, Connection: srv.URL, AuthScheme: "none"}
	providers, err := api.NewClient().ListUpstreamProviders(context.Background(), rc, "", "")
	if err != nil {
		t.Fatalf("ListUpstreamProviders: %v", err)
	}
	if gotPath != "/api/v1/providers" {
		t.Fatalf("path = %q", gotPath)
	}
	if len(providers) != 2 || providers[0].ID != "openai" || providers[1].Name != "Anthropic" {
		t.Fatalf("providers = %+v", providers)
	}
}

func TestListUpstreamProvidersNanoGPT(t *testing.T) {
	t.Parallel()
	var gotPath string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.EscapedPath()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"supportsProviderSelection":true,"providers":[{"provider":"moonshot","available":true},{"provider":"deepinfra"}]}`))
	}))
	t.Cleanup(srv.Close)

	rc := api.ResolvedConnection{API: api.ProviderNanoGPT, Connection: srv.URL + "/api/v1", AuthScheme: "none"}
	providers, err := api.NewClient().ListUpstreamProviders(context.Background(), rc, "", "moonshotai/kimi-k2.6")
	if err != nil {
		t.Fatalf("ListUpstreamProviders: %v", err)
	}
	if gotPath != "/api/models/moonshotai%2Fkimi-k2.6/providers" {
		t.Fatalf("path = %q", gotPath)
	}
	if len(providers) != 2 || providers[0].ID != "moonshot" || providers[0].Available == nil || !*providers[0].Available {
		t.Fatalf("providers = %+v", providers)
	}

	providers, err = api.NewClient().ListUpstreamProviders(context.Background(), rc, "", "")
	if err != nil || len(providers) != 0 {
		t.Fatalf("missing model = %+v %v", providers, err)
	}
}

func TestListUpstreamProvidersIgnoresDirectProtocols(t *testing.T) {
	t.Parallel()
	for _, protocol := range []string{api.ProviderOpenAI, api.ProviderKoboldCpp} {
		rc := api.ResolvedConnection{API: protocol, Connection: "http://127.0.0.1:1", AuthScheme: "none"}
		providers, err := api.NewClient().ListUpstreamProviders(context.Background(), rc, "", "model")
		if err != nil || len(providers) != 0 {
			t.Fatalf("%s providers = %+v %v", protocol, providers, err)
		}
	}
}

func TestListUpstreamProvidersUnsupportedSelectionIsEmpty(t *testing.T) {
	t.Parallel()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"supportsProviderSelection":false,"providers":[]}`))
	}))
	t.Cleanup(srv.Close)

	rc := api.ResolvedConnection{API: api.ProviderNanoGPT, Connection: srv.URL, AuthScheme: "none"}
	providers, err := api.NewClient().ListUpstreamProviders(context.Background(), rc, "", "model")
	if err != nil || len(providers) != 0 {
		t.Fatalf("providers = %+v %v", providers, err)
	}
}
