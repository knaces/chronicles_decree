package chat

import (
	"context"
	"testing"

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
