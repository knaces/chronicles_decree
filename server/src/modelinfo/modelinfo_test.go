package modelinfo

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRefreshLookupAndCache(t *testing.T) {
	t.Parallel()
	payload := `{
	  "openrouter/openai/gpt-4o": {
	    "litellm_provider": "openrouter",
	    "mode": "chat",
	    "max_input_tokens": 128000,
	    "max_output_tokens": 16384,
	    "input_cost_per_token": 0.0000025,
	    "output_cost_per_token": 0.00001,
	    "supports_vision": true,
	    "supports_reasoning": true
	  },
	  "sample_spec": {
	    "max_input_tokens": "max input tokens, if the provider specifies it",
	    "input_cost_per_token": 0.0,
	    "mode": "chat"
	  }
	}`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(payload))
	}))
	t.Cleanup(srv.Close)

	dir := t.TempDir()
	svc := New(dir)
	svc.url = srv.URL
	if err := svc.Refresh(context.Background()); err != nil {
		t.Fatalf("Refresh: %v", err)
	}
	entry, ok := svc.Lookup("openrouter", "openai/gpt-4o")
	if !ok || entry.ContextWindow != 128000 || entry.MaxOutputTokens != 16384 {
		t.Fatalf("lookup = %+v %v", entry, ok)
	}
	if !entry.SupportsVision || !entry.SupportsReasoning || entry.Mode != "chat" {
		t.Fatalf("entry flags = %+v", entry)
	}
	status := svc.Status()
	if status.Models == 0 || status.FetchedAt == 0 || status.Error != "" {
		t.Fatalf("status = %+v", status)
	}

	reloaded := New(dir)
	got, ok := reloaded.Lookup("openrouter", "openai/gpt-4o")
	if !ok || got.ContextWindow != 128000 {
		t.Fatalf("offline cache lookup = %+v %v", got, ok)
	}
}

func TestRefreshFailureKeepsCache(t *testing.T) {
	t.Parallel()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	t.Cleanup(srv.Close)
	svc := New(t.TempDir())
	svc.url = srv.URL
	if err := svc.Refresh(context.Background()); err == nil {
		t.Fatal("Refresh should fail")
	}
	if status := svc.Status(); status.Error == "" {
		t.Fatalf("status error = %+v", status)
	}
}

func TestProviderCacheSuccessAndFailureFallback(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	svc := New(dir)
	svc.ttl = 0 // every call is stale, so the fetcher decides success/failure.
	calls := 0
	success := func(context.Context) ([]Provider, error) {
		calls++
		return []Provider{{ID: " openai "}, {ID: "Together", Name: "Together AI"}, {ID: "openai"}}, nil
	}

	status := svc.LoadProviders(context.Background(), "openrouter\x00model", success)
	if len(status.Providers) != 2 || calls != 1 {
		t.Fatalf("providers = %+v calls = %d", status.Providers, calls)
	}
	if status.Providers[0].ID != "openai" || status.Providers[1].Name != "Together AI" {
		t.Fatalf("providers not normalized: %+v", status.Providers)
	}

	failure := func(context.Context) ([]Provider, error) {
		calls++
		return nil, context.DeadlineExceeded
	}
	status = svc.LoadProviders(context.Background(), "openrouter\x00model", failure)
	if calls != 2 || len(status.Providers) != 2 || !status.Stale || status.Error == "" {
		t.Fatalf("failure fallback = %+v calls = %d", status, calls)
	}

	reloaded := New(dir)
	status = reloaded.LoadProviders(context.Background(), "openrouter\x00model", nil)
	if len(status.Providers) != 2 || !status.Cached {
		t.Fatalf("offline cache = %+v", status)
	}
}

func TestProviderCacheMissingEntryFallsBackEmpty(t *testing.T) {
	t.Parallel()
	svc := New(t.TempDir())
	status := svc.LoadProviders(context.Background(), "key", func(context.Context) ([]Provider, error) {
		return nil, http.ErrServerClosed
	})
	if len(status.Providers) != 0 || status.Error == "" || status.Stale {
		t.Fatalf("missing entry = %+v", status)
	}
}
