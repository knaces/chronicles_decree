package chat

import (
	"context"
	"testing"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/storage"
)

// poolAccounts is the minimal SecretStore for pool-key tests: secrets are not
// read, only their account labels.
type poolAccounts map[string]string

func (poolAccounts) Get(context.Context, string) (string, error) { return "", nil }

func (p poolAccounts) Account(_ context.Context, name string) (string, error) {
	return p[name], nil
}

// TestPoolKeySharing pins the adaptive-pool identity: same endpoint, account
// label, and model share one pool (summed ceilings), while a different account
// label or model is a separate quota. Connection type never splits the pool.
func TestPoolKeySharing(t *testing.T) {
	t.Parallel()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	apis := api.New(store)
	ctx := context.Background()

	const url = "https://router.example/v1"
	mkAPI := func(name, secret string) int64 {
		a, err := apis.CreateAPI(ctx, api.API{
			Name: name, Protocol: api.ProviderOpenAI, Connection: url,
			Config: &api.APIConfig{SecretName: secret, AuthSchemeField: "none"},
		})
		if err != nil {
			t.Fatalf("CreateAPI %s: %v", name, err)
		}
		return a.ID
	}
	mkConn := func(name string, apiID int64, connType, model string, cap int) {
		if _, err := apis.CreateConnection(ctx, api.Connection{
			Type: connType, Name: name, APIID: apiID,
			Config: &api.ConnectionConfig{Model: model, MaxConcurrency: cap},
		}); err != nil {
			t.Fatalf("CreateConnection %s: %v", name, err)
		}
	}
	alpha1 := mkAPI("alpha one", "one")
	alpha2 := mkAPI("alpha two", "two")
	beta := mkAPI("beta", "three")
	mkConn("alpha chat", alpha1, "chat", "m", 2)
	mkConn("alpha image", alpha2, "image", "m", 3)
	mkConn("beta chat", beta, "chat", "m", 5)
	mkConn("alpha other model", alpha1, "chat", "other", 7)

	jm := bareJobManager()
	jm.m = &Manager{apis: apis, secrets: poolAccounts{
		"one": "Alpha", "two": " alpha ", "three": "beta",
	}}
	cfg := generationConfig{PoolMax: 10}

	// Two connections on the same URL/account/model share the quota; type and
	// API row do not split it, and account labels are trimmed/lowercased.
	alpha := PoolKey{APIURL: url, Account: "alpha", Model: "m"}
	if got := jm.poolCeilingLocked(alpha, cfg); got != 5 {
		t.Fatalf("alpha ceiling = %d, want 5", got)
	}
	betaKey := PoolKey{APIURL: url, Account: "beta", Model: "m"}
	if got := jm.poolCeilingLocked(betaKey, cfg); got != 5 {
		t.Fatalf("beta ceiling = %d, want 5", got)
	}
	otherModel := PoolKey{APIURL: url, Account: "alpha", Model: "other"}
	if got := jm.poolCeilingLocked(otherModel, cfg); got != 7 {
		t.Fatalf("other model ceiling = %d, want 7", got)
	}
	// pool_max clamps a summed ceiling; an unmatched key floors at the
	// minimum of one slot.
	if got := jm.poolCeilingLocked(PoolKey{APIURL: url, Model: "m"}, cfg); got != 1 {
		t.Fatalf("unknown account ceiling = %d, want the 1-slot floor", got)
	}

	// pool_max clamps a summed ceiling.
	jm.poolCeilingLocked(alpha, cfg)
	small := cfg
	small.PoolMax = 3
	jm.mu.Lock()
	delete(jm.pools, alpha)
	jm.mu.Unlock()
	if got := jm.poolCeilingLocked(alpha, small); got != 3 {
		t.Fatalf("clamped ceiling = %d, want 3", got)
	}
}

// TestPoolCeilingWithoutBaseURL pins the fallback identity: a row with no base
// URL (a preset default, or a client/fixed endpoint whose URL is derived per
// request) still sums the caps of its own connections instead of flooring at
// one slot, and never merges with another row's quota.
func TestPoolCeilingWithoutBaseURL(t *testing.T) {
	t.Parallel()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	apis := api.New(store)
	ctx := context.Background()

	mkAPI := func(name string, cfg *api.APIConfig) int64 {
		a, err := apis.CreateAPI(ctx, api.API{
			Name: name, Protocol: api.ProviderOpenAI, Connection: "", Config: cfg,
		})
		if err != nil {
			t.Fatalf("CreateAPI %s: %v", name, err)
		}
		return a.ID
	}
	mkConn := func(name string, apiID int64, model string, cap int) {
		if _, err := apis.CreateConnection(ctx, api.Connection{
			Type: "chat", Name: name, APIID: apiID,
			Config: &api.ConnectionConfig{Model: model, MaxConcurrency: cap},
		}); err != nil {
			t.Fatalf("CreateConnection %s: %v", name, err)
		}
	}

	// Preset-default row: no base URL, effective URL comes from the provider.
	defaultID := mkAPI("default", &api.APIConfig{SecretName: "one", AuthSchemeField: "none"})
	mkConn("default one", defaultID, "m", 2)
	mkConn("default two", defaultID, "m", 3)
	// Fixed endpoint: the API row carries host/port instead of a base URL.
	fixedID := mkAPI("fixed", &api.APIConfig{
		SecretName: "one", AuthSchemeField: "none",
		Endpoint: api.EndpointConfig{Mode: "fixed", Host: "127.0.0.1", Port: 8080},
	})
	mkConn("fixed one", fixedID, "m", 4)
	// A third row with no base URL must not merge with the other two.
	thirdID := mkAPI("third", &api.APIConfig{SecretName: "one", AuthSchemeField: "none"})
	mkConn("third one", thirdID, "m", 6)

	jm := bareJobManager()
	jm.m = &Manager{apis: apis, secrets: poolAccounts{"one": "Alpha"}}
	cfg := generationConfig{PoolMax: 10}

	presetKey := PoolKey{APIID: defaultID, APIURL: "https://api.openai.com/v1", Account: "alpha", Model: "m"}
	if got := jm.poolCeilingLocked(presetKey, cfg); got != 5 {
		t.Fatalf("preset-default ceiling = %d, want 5", got)
	}
	fixedKey := PoolKey{APIID: fixedID, APIURL: "http://127.0.0.1:8080", Account: "alpha", Model: "m"}
	if got := jm.poolCeilingLocked(fixedKey, cfg); got != 4 {
		t.Fatalf("fixed ceiling = %d, want 4", got)
	}
	thirdKey := PoolKey{APIID: thirdID, APIURL: "http://127.0.0.1:8081", Account: "alpha", Model: "m"}
	if got := jm.poolCeilingLocked(thirdKey, cfg); got != 6 {
		t.Fatalf("row isolation ceiling = %d, want 6 (other rows must not merge)", got)
	}
	// A key with no row and no URL cannot match anything but the floor.
	if got := jm.poolCeilingLocked(PoolKey{APIURL: "", Account: "alpha", Model: "m"}, cfg); got != 1 {
		t.Fatalf("unidentified ceiling = %d, want the 1-slot floor", got)
	}
}

// TestPoolIdlePrune pins pool eviction: an idle pool ages out, a recently
// used pool and a pool with an active call are kept, and a chat close is not
// an eviction signal (see TestForgetChatDropsRegistryState).
func TestPoolIdlePrune(t *testing.T) {
	t.Parallel()
	jm := bareJobManager()
	now := time.Now()
	idle := PoolKey{APIURL: "idle"}
	recent := PoolKey{APIURL: "recent"}
	busy := PoolKey{APIURL: "busy"}

	jm.mu.Lock()
	jm.pools = map[PoolKey]*adaptivePool{
		idle:   {Key: idle, Max: 4, Memory: 1, LastActivity: now.Add(-2 * poolIdleTTL)},
		recent: {Key: recent, Max: 4, Memory: 4, LastActivity: now.Add(-time.Minute)},
		busy:   {Key: busy, Max: 4, Memory: 1, Active: 1, LastActivity: now.Add(-2 * poolIdleTTL)},
	}
	jm.prunePoolsLocked(now)
	_, idleOK := jm.pools[idle]
	_, recentOK := jm.pools[recent]
	busyPool := jm.pools[busy]
	jm.mu.Unlock()

	if idleOK {
		t.Fatal("idle pool was not evicted")
	}
	if !recentOK {
		t.Fatal("recently used pool was evicted")
	}
	if busyPool == nil {
		t.Fatal("pool with an active call was evicted")
	}
}

// TestPoolKeyURLIdentity pins the identity choice at the submission site: a
// stored base URL keys the pool by URL (so equivalent rows share), while a
// missing or request-derived URL falls back to the API row id. client/fixed
// keys keep the effective URL too, so different browser endpoints stay
// separate pools.
func TestPoolKeyURLIdentity(t *testing.T) {
	t.Parallel()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	apis := api.New(store)
	ctx := context.Background()

	mkAPI := func(name, base string, cfg *api.APIConfig) int64 {
		a, err := apis.CreateAPI(ctx, api.API{
			Name: name, Protocol: api.ProviderOpenAI, Connection: base, Config: cfg,
		})
		if err != nil {
			t.Fatalf("CreateAPI %s: %v", name, err)
		}
		return a.ID
	}
	urlID := mkAPI("url", "https://router.example/v1/", nil)
	presetID := mkAPI("preset", "", nil)
	fixedID := mkAPI("fixed", "", &api.APIConfig{
		Endpoint: api.EndpointConfig{Mode: "fixed", Host: "127.0.0.1", Port: 8080},
	})
	clientID := mkAPI("client", "", &api.APIConfig{
		Endpoint: api.EndpointConfig{Mode: "client", Port: 8080},
	})

	jm := bareJobManager()
	jm.m = &Manager{apis: apis}
	cases := []struct {
		name         string
		rc           api.ResolvedConnection
		wantID       int64
		wantURL      string
		wantProvider string
	}{
		{
			name: "api mode uses the stored base URL",
			rc: api.ResolvedConnection{
				APIID: urlID, Connection: "https://router.example/v1", EndpointMode: "api",
			},
			wantID: 0, wantURL: "https://router.example/v1",
		},
		{
			name: "preset default has no stored URL",
			rc: api.ResolvedConnection{
				APIID: presetID, Connection: "https://api.openai.com/v1", EndpointMode: "api",
			},
			wantID: presetID, wantURL: "https://api.openai.com/v1",
		},
		{
			name: "fixed endpoint is row-scoped",
			rc: api.ResolvedConnection{
				APIID: fixedID, Connection: "http://127.0.0.1:8080", EndpointMode: "fixed",
			},
			wantID: fixedID, wantURL: "http://127.0.0.1:8080",
		},
		{
			name: "client endpoint keeps the per-client URL",
			rc: api.ResolvedConnection{
				APIID: clientID, Connection: "http://192.168.1.10:8080", EndpointMode: "client",
			},
			wantID: clientID, wantURL: "http://192.168.1.10:8080",
		},
		{
			name: "a deleted row keeps URL-only identity",
			rc: api.ResolvedConnection{
				APIID: 99999, Connection: "https://gone.example/v1", EndpointMode: "api",
			},
			wantID: 0, wantURL: "https://gone.example/v1",
		},
		{
			name: "a sticky provider selector splits the pool",
			rc: api.ResolvedConnection{
				APIID: urlID, Connection: "https://router.example/v1", EndpointMode: "api",
				UpstreamProvider: "novita", ProviderSticky: true,
			},
			wantID: 0, wantURL: "https://router.example/v1", wantProvider: "novita",
		},
		{
			name: "a soft provider selector keeps the shared pool",
			rc: api.ResolvedConnection{
				APIID: urlID, Connection: "https://router.example/v1", EndpointMode: "api",
				UpstreamProvider: "novita", ProviderSticky: false,
			},
			wantID: 0, wantURL: "https://router.example/v1",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			pool := jm.jobAux(&generation{rc: tc.rc}).pool
			if pool.APIID != tc.wantID || pool.APIURL != tc.wantURL || pool.Provider != tc.wantProvider {
				t.Fatalf("pool = %+v, want api_id %d url %q provider %q",
					pool, tc.wantID, tc.wantURL, tc.wantProvider)
			}
		})
	}
}

// TestPoolProviderSelectorSplit pins that only a hard-pinned aggregate-router
// provider is its own quota: soft selectors collide into the shared auto pool.
func TestPoolProviderSelectorSplit(t *testing.T) {
	t.Parallel()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	apis := api.New(store)
	ctx := context.Background()

	const url = "https://router.example/v1"
	a, err := apis.CreateAPI(ctx, api.API{
		Name: "router", Protocol: api.ProviderOpenAI, Connection: url,
		Config: &api.APIConfig{SecretName: "one", AuthSchemeField: "none"},
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	mkConn := func(name, provider string, sticky bool, cap int) {
		if _, err := apis.CreateConnection(ctx, api.Connection{
			Type: "chat", Name: name, Provider: provider, APIID: a.ID,
			Config: &api.ConnectionConfig{
				Model: "m", MaxConcurrency: cap, ProviderSticky: sticky,
			},
		}); err != nil {
			t.Fatalf("CreateConnection %s: %v", name, err)
		}
	}
	mkConn("soft one", "novita", false, 2)
	mkConn("soft two", "deepinfra", false, 3)
	mkConn("pinned novita", "novita", true, 4)
	mkConn("pinned deepinfra", "deepinfra", true, 6)

	jm := bareJobManager()
	jm.m = &Manager{apis: apis, secrets: poolAccounts{"one": "Alpha"}}
	cfg := generationConfig{PoolMax: 32}

	auto := PoolKey{APIURL: url, Account: "alpha", Model: "m"}
	if got := jm.poolCeilingLocked(auto, cfg); got != 5 {
		t.Fatalf("soft-selector ceiling = %d, want 5 (soft selectors share)", got)
	}
	novita := PoolKey{APIURL: url, Account: "alpha", Provider: "novita", Model: "m"}
	if got := jm.poolCeilingLocked(novita, cfg); got != 4 {
		t.Fatalf("pinned novita ceiling = %d, want 4", got)
	}
	deepinfra := PoolKey{APIURL: url, Account: "alpha", Provider: "deepinfra", Model: "m"}
	if got := jm.poolCeilingLocked(deepinfra, cfg); got != 6 {
		t.Fatalf("pinned deepinfra ceiling = %d, want 6", got)
	}
}
