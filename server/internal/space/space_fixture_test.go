package space

import (
	"context"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/provider"
)

type fixtureClock struct {
	mu  sync.Mutex
	now time.Time
}

func newFixtureClock() *fixtureClock {
	return &fixtureClock{now: time.UnixMilli(1700000000000)}
}

func (c *fixtureClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fixtureClock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

func newInternalSpace(t *testing.T) (*Space, *fixtureClock, string, string) {
	t.Helper()
	dataDir := t.TempDir()
	sp, clk, _ := openInternalSpace(t, dataDir)
	return sp, clk, dataDir, "acct-internal"
}

// openInternalSpace opens the space in dataDir, as a start of the server does.
func openInternalSpace(t *testing.T, dataDir string) (*Space, *fixtureClock, func()) {
	t.Helper()
	ctx := context.Background()
	clk := newFixtureClock()
	defs, err := defaults.Load(filepath.Join("..", "..", "defaults"))
	if err != nil {
		t.Fatalf("defaults.Load: %v", err)
	}
	mgr := NewManager(dataDir, defs, clk.Now, Options{IdleTTL: time.Hour})
	sp, release, err := mgr.BeginUse(ctx, "acct-internal")
	if err != nil {
		t.Fatalf("BeginUse: %v", err)
	}
	stop := sync.OnceFunc(func() {
		release()
		_ = mgr.Close(ctx)
	})
	t.Cleanup(stop)
	return sp, clk, stop
}

func seedProviderAPIInternal(t *testing.T, sp *Space) string {
	t.Helper()
	ctx := context.Background()
	if _, err := sp.Secrets.Set(ctx, "secret1", "plaintext", ""); err != nil {
		t.Fatalf("Secrets.Set: %v", err)
	}
	apiRow, err := sp.Providers.CreateAPI(ctx, provider.APIInput{
		Name:           "Seed API",
		Protocol:       "openai",
		BaseURL:        "http://127.0.0.1:9999/v1",
		EndpointMode:   "api",
		AuthMode:       "bearer",
		SecretName:     "secret1",
		MaxConcurrency: 1,
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	return apiRow.ID
}

func createConnectionInternal(t *testing.T, sp *Space, apiID, name string, contextSize int) provider.Connection {
	t.Helper()
	ctx := context.Background()
	conn, err := sp.Providers.CreateConnection(ctx, provider.ConnectionInput{
		Name:           name,
		Type:           "chat",
		APIID:          apiID,
		Model:          "gpt-test",
		ContextSize:    contextSize,
		MaxConcurrency: 1,
	})
	if err != nil {
		t.Fatalf("CreateConnection(%s): %v", name, err)
	}
	return conn
}

func internalBoolPtr(v bool) *bool { return &v }
