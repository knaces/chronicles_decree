package modelinfo

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type fakeClock struct {
	mu  sync.Mutex
	now time.Time
}

func newFakeClock() *fakeClock {
	return &fakeClock{now: time.Unix(1700000000, 0).UTC()}
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

const catalogPayload = `{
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
    "max_input_tokens": "not a number",
    "mode": "chat"
  }
}`

func newCatalogServer(t *testing.T, counter *int32, status int) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if counter != nil {
			atomic.AddInt32(counter, 1)
		}
		if status != 0 {
			w.WriteHeader(status)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(catalogPayload))
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestRefreshTTLAtomicCacheAndLookup(t *testing.T) {
	t.Parallel()
	var fetches int32
	srv := newCatalogServer(t, &fetches, 0)
	dir := t.TempDir()
	clock := newFakeClock()
	svc := New(dir, srv.Client(), clock.Now)
	svc.source = srv.URL

	if err := svc.Refresh(context.Background()); err != nil {
		t.Fatalf("Refresh: %v", err)
	}
	entry, ok := svc.Lookup("openrouter", "openai/gpt-4o")
	if !ok || entry.ContextWindow != 128000 || entry.MaxOutput != 16384 {
		t.Fatalf("lookup = %+v %v", entry, ok)
	}
	hasCap := func(name string) bool {
		for _, c := range entry.Capabilities {
			if c == name {
				return true
			}
		}
		return false
	}
	if !hasCap("chat") || !hasCap("vision") || !hasCap("reasoning") {
		t.Fatalf("capabilities = %v", entry.Capabilities)
	}
	if entry.Provider != "openrouter" || entry.Model != "openai/gpt-4o" || entry.Raw["mode"] != "chat" {
		t.Fatalf("entry = %+v", entry)
	}
	if _, ok := svc.Lookup("openrouter", "sample_spec"); !ok {
		// sample_spec has mode chat so it is retained with zero numeric metadata
		t.Fatal("sample_spec with mode should be kept")
	}
	status := svc.Status()
	if status.FetchedAt == 0 || status.Error != "" || status.Source != srv.URL || status.Refreshing {
		t.Fatalf("status = %+v", status)
	}
	if _, err := os.Stat(filepath.Join(dir, "cache", "modelinfo", "litellm.json")); err != nil {
		t.Fatalf("cache file missing: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "cache", "modelinfo", "litellm.json.tmp")); !os.IsNotExist(err) {
		t.Fatalf("temp cache file left behind: %v", err)
	}

	// TTL: refresh before 24h does not hit the source.
	clock.Advance(23 * time.Hour)
	if err := svc.Refresh(context.Background()); err != nil {
		t.Fatalf("Refresh inside TTL: %v", err)
	}
	if got := atomic.LoadInt32(&fetches); got != 1 {
		t.Fatalf("fetches inside TTL = %d, want 1", got)
	}
	clock.Advance(2 * time.Hour)
	if err := svc.Refresh(context.Background()); err != nil {
		t.Fatalf("Refresh after TTL: %v", err)
	}
	if got := atomic.LoadInt32(&fetches); got != 2 {
		t.Fatalf("fetches after TTL = %d, want 2", got)
	}

	// A fresh Service reloads the persisted cache without touching the source.
	reloaded := New(dir, srv.Client(), clock.Now)
	if got, ok := reloaded.Lookup("openrouter", "openai/gpt-4o"); !ok || got.ContextWindow != 128000 {
		t.Fatalf("reloaded lookup = %+v %v", got, ok)
	}
}

func TestLookupPrecedenceAndCorruptCache(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	cacheDir := filepath.Join(dir, "cache", "modelinfo")
	if err := os.MkdirAll(cacheDir, 0o755); err != nil {
		t.Fatal(err)
	}
	models := map[string]Entry{
		"openrouter/acme/base":    {Provider: "openrouter", Model: "acme/base", ContextWindow: 1},
		"acme/base":               {Provider: "acme", Model: "base", ContextWindow: 2},
		"onlymodel":               {ContextWindow: 5},
		"suffixed":                {ContextWindow: 7},
		"acme/variant":            {ContextWindow: 8},
		"openrouter/acme/variant": {ContextWindow: 9},
	}
	raw, err := json.Marshal(cacheFile{Version: cacheVersion, Source: "test", FetchedAt: 1, Models: models})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(cacheDir, "litellm.json"), raw, 0o644); err != nil {
		t.Fatal(err)
	}
	svc := New(dir, nil, newFakeClock().Now)
	if e, ok := svc.Lookup("openrouter", "acme/base"); !ok || e.ContextWindow != 1 {
		t.Fatalf("exact provider/model = %+v %v", e, ok)
	}
	if e, ok := svc.Lookup("other", "onlymodel"); !ok || e.ContextWindow != 5 {
		t.Fatalf("exact model = %+v %v", e, ok)
	}
	if e, ok := svc.Lookup("", "suffixed:free"); !ok || e.ContextWindow != 7 {
		t.Fatalf("base before suffix = %+v %v", e, ok)
	}
	if e, ok := svc.Lookup("openrouter", "acme/variant:free"); !ok || e.ContextWindow != 8 {
		t.Fatalf("base before provider-prefixed base = %+v %v", e, ok)
	}
	if _, ok := svc.Lookup("", ""); ok {
		t.Fatal("empty model should not match")
	}

	// Corrupt cache is ignored; a refresh rewrites it.
	if err := os.WriteFile(filepath.Join(cacheDir, "litellm.json"), []byte("{not json"), 0o644); err != nil {
		t.Fatal(err)
	}
	corrupt := New(dir, nil, newFakeClock().Now)
	if _, ok := corrupt.Lookup("openrouter", "acme/base"); ok {
		t.Fatal("corrupt cache was accepted")
	}
	var fetches int32
	srv := newCatalogServer(t, &fetches, 0)
	corrupt.source = srv.URL
	corrupt.clock = newFakeClock().Now
	if err := corrupt.Refresh(context.Background()); err != nil {
		t.Fatalf("Refresh after corrupt cache: %v", err)
	}
	again := New(dir, nil, corrupt.clock)
	if _, ok := again.Lookup("openrouter", "openai/gpt-4o"); !ok {
		t.Fatal("rewritten cache not loaded")
	}
}

func TestFailedRefreshPreservesCache(t *testing.T) {
	t.Parallel()
	var fetches int32
	good := newCatalogServer(t, &fetches, 0)
	bad := newCatalogServer(t, nil, http.StatusInternalServerError)
	dir := t.TempDir()
	clock := newFakeClock()
	svc := New(dir, good.Client(), clock.Now)
	svc.source = good.URL
	if err := svc.Refresh(context.Background()); err != nil {
		t.Fatalf("Refresh good: %v", err)
	}
	before := svc.Status()
	clock.Advance(25 * time.Hour)
	svc.source = bad.URL
	if err := svc.Refresh(context.Background()); err == nil {
		t.Fatal("Refresh failure returned nil")
	}
	status := svc.Status()
	if status.Error == "" {
		t.Fatalf("status error missing: %+v", status)
	}
	if status.FetchedAt != before.FetchedAt {
		t.Fatalf("failed refresh changed fetched_at: %+v -> %+v", before, status)
	}
	if e, ok := svc.Lookup("openrouter", "openai/gpt-4o"); !ok || e.ContextWindow != 128000 {
		t.Fatalf("prior cache lost after failure: %+v %v", e, ok)
	}
}

func TestUpstreamCatalogCacheFallbackAndPersistence(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	clock := newFakeClock()
	svc := New(dir, nil, clock.Now)
	ctx := context.Background()
	calls := map[string]int{}
	available := true
	fetch := func(providers []UpstreamProvider, err error) func(context.Context) ([]UpstreamProvider, error) {
		return func(context.Context) ([]UpstreamProvider, error) {
			calls["openrouter"]++
			if err != nil {
				return nil, err
			}
			return providers, nil
		}
	}
	got, err := svc.UpstreamCatalog(ctx, "key-openrouter", fetch([]UpstreamProvider{
		{ID: " Together ", Name: "Together AI"},
		{ID: "openai", Name: "OpenAI"},
		{ID: "OpenAI", Description: "dup"},
		{ID: ""},
	}, nil))
	if err != nil {
		t.Fatalf("UpstreamCatalog: %v", err)
	}
	if len(got) != 2 || got[0].ID != "openai" || got[1].ID != "Together" || got[1].Name != "Together AI" || calls["openrouter"] != 1 {
		t.Fatalf("providers=%+v calls=%d", got, calls["openrouter"])
	}
	// Fresh cache returns without calling fetch.
	got, err = svc.UpstreamCatalog(ctx, "key-openrouter", func(context.Context) ([]UpstreamProvider, error) {
		calls["openrouter"]++
		return []UpstreamProvider{{ID: "changed"}}, nil
	})
	if err != nil || len(got) != 2 || calls["openrouter"] != 1 {
		t.Fatalf("cached providers=%+v calls=%d err=%v", got, calls["openrouter"], err)
	}
	// Failure after TTL keeps prior cache and returns the error.
	clock.Advance(25 * time.Hour)
	got, err = svc.UpstreamCatalog(ctx, "key-openrouter", func(context.Context) ([]UpstreamProvider, error) {
		calls["openrouter"]++
		return nil, context.DeadlineExceeded
	})
	if err == nil || len(got) != 2 || got[0].ID != "openai" {
		t.Fatalf("failed refresh providers=%+v err=%v", got, err)
	}
	// Separate cache key (API identity change) does not share entries and
	// preserves availability metadata.
	otherFetch := func(context.Context) ([]UpstreamProvider, error) {
		return []UpstreamProvider{{ID: "novita", Name: "Novita", Available: &available}}, nil
	}
	gotOther, err := svc.UpstreamCatalog(ctx, "key-nanogpt-model-a", otherFetch)
	if err != nil || len(gotOther) != 1 || gotOther[0].ID != "novita" || gotOther[0].Available == nil || !*gotOther[0].Available {
		t.Fatalf("nanogpt providers=%+v err=%v", gotOther, err)
	}
	// Persisted upstream cache reloads with metadata intact.
	reloaded := New(dir, nil, clock.Now)
	got, err = reloaded.UpstreamCatalog(ctx, "key-nanogpt-model-a", func(context.Context) ([]UpstreamProvider, error) {
		t.Fatal("fetch should not be called for fresh persisted cache")
		return nil, nil
	})
	if err != nil || len(got) != 1 || got[0].ID != "novita" || got[0].Name != "Novita" || got[0].Available == nil || !*got[0].Available {
		t.Fatalf("reloaded upstream providers=%+v err=%v", got, err)
	}
}

func TestUpstreamCatalogSingleFlight(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	svc := New(dir, nil, newFakeClock().Now)
	ctx := context.Background()
	release := make(chan struct{})
	started := make(chan struct{})
	var fetches atomic.Int32
	fetch := func(context.Context) ([]UpstreamProvider, error) {
		fetches.Add(1)
		close(started)
		<-release
		return []UpstreamProvider{{ID: "openai", Name: "OpenAI"}}, nil
	}
	const callers = 8
	results := make(chan []UpstreamProvider, callers)
	errs := make(chan error, callers)
	for i := 0; i < callers; i++ {
		go func() {
			got, err := svc.UpstreamCatalog(ctx, "same-key", fetch)
			results <- got
			errs <- err
		}()
	}
	<-started
	time.Sleep(20 * time.Millisecond)
	close(release)
	for i := 0; i < callers; i++ {
		if err := <-errs; err != nil {
			t.Fatalf("caller err = %v", err)
		}
		got := <-results
		if len(got) != 1 || got[0].ID != "openai" || got[0].Name != "OpenAI" {
			t.Fatalf("caller providers = %+v", got)
		}
	}
	if got := fetches.Load(); got != 1 {
		t.Fatalf("concurrent fetches = %d, want 1", got)
	}
}

func TestStartClose(t *testing.T) {
	t.Parallel()
	done := make(chan struct{}, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"gpt-4o":{"mode":"chat","max_input_tokens":8192}}`))
		select {
		case done <- struct{}{}:
		default:
		}
	}))
	t.Cleanup(srv.Close)
	svc := New(t.TempDir(), srv.Client(), newFakeClock().Now)
	svc.source = srv.URL
	svc.Start()
	svc.Start() // idempotent
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("background refresh did not run")
	}
	svc.Close()
	svc.Close() // idempotent
}
