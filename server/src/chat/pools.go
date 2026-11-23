// Adaptive per-provider pools: ceilings, memory, and backoff reporting.
package chat

import (
	"context"
	"sort"
	"time"

	"chronicles-decree/server/src/api"
)

// PoolKey groups provider calls that share one upstream quota: the endpoint
// URL, the secret account, the aggregate-router provider selector (when one
// is forced), and the model. Provider labels matter because an aggregate
// router can serve the same model from different upstream quotas; connection
// types do not, because chat/image/multimodal rows on the same account/model
// share the endpoint's quota.
type PoolKey struct {
	APIURL   string `json:"api_url"`
	Account  string `json:"account,omitempty"`
	Provider string `json:"provider,omitempty"`
	Model    string `json:"model,omitempty"`
}

type adaptivePool struct {
	Key                    PoolKey
	Max                    int
	Memory                 int
	Active                 int
	AdmissionCooldownUntil time.Time
	IncrementNotBefore     time.Time
	SuccessPending         bool
	FailureStreak          int
	NetworkIssue           bool
	LastActivity           time.Time
}

func (jm *JobManager) poolLocked(key PoolKey) *adaptivePool {
	if pool := jm.pools[key]; pool != nil {
		return pool
	}
	cfg := jm.genCfgLocked()
	max := jm.poolCeilingLocked(key, cfg)
	pool := &adaptivePool{
		Key: key, Max: max, Memory: max,
		IncrementNotBefore: jm.now(),
		LastActivity:       jm.now(),
	}
	jm.pools[key] = pool
	return pool
}

// poolCeilingLocked sums the configured connection caps that share the
// semantic pool key, clamped to the configured pool_max.
func (jm *JobManager) poolCeilingLocked(key PoolKey, cfg generationConfig) int {
	ceiling := 0
	if jm.m != nil && jm.m.apis != nil {
		if conns, err := jm.m.apis.ListConnections(context.Background(), ""); err == nil {
			for _, c := range conns {
				a, err := jm.m.apis.GetAPI(context.Background(), c.APIID)
				if err != nil {
					continue
				}
				account := ""
				if a.Config != nil {
					account = jm.secretAccount(context.Background(), a.Config.SecretName)
				}
				model := ""
				if c.Config != nil {
					model = c.Config.Model
				}
				if (PoolKey{
					APIURL: normalizeAPIURL(a.Connection), Account: account,
					Provider: c.Provider, Model: model,
				}) != key {
					continue
				}
				cap := 1
				if c.Config != nil && c.Config.MaxConcurrency > 0 {
					cap = c.Config.MaxConcurrency
				}
				ceiling += cap
			}
		}
	}
	if ceiling < 1 {
		ceiling = 1
	}
	if cfg.PoolMax > 0 && ceiling > cfg.PoolMax {
		ceiling = cfg.PoolMax
	}
	return ceiling
}

func (jm *JobManager) reportSuccess(key PoolKey) {
	jm.mu.Lock()
	pool := jm.poolLocked(key)
	now := jm.now()
	cfg := jm.genCfgLocked()
	pool.FailureStreak = 0
	pool.NetworkIssue = false
	pool.SuccessPending = true
	if !now.Before(pool.IncrementNotBefore) && pool.Memory < pool.Max {
		pool.Memory++
		pool.SuccessPending = false
		pool.IncrementNotBefore = now.Add(cfg.IncrementTimer)
	}
	jm.mu.Unlock()
}

func (jm *JobManager) reportConcurrencyFailure(key PoolKey, err error) {
	jm.mu.Lock()
	pool := jm.poolLocked(key)
	now := jm.now()
	cfg := jm.genCfgLocked()
	pool.Memory = pool.Active
	if pool.Memory < cfg.MinConcurrency {
		pool.Memory = cfg.MinConcurrency
	}
	if pool.Memory < 1 {
		pool.Memory = 1
	}
	if pool.Memory > pool.Max {
		pool.Memory = pool.Max
	}
	cooldown := cfg.InitialCooldown
	if h, ok := err.(*api.HTTPError); ok && h.RetryAfter > 0 {
		cooldown = h.RetryAfter
	}
	if cooldown < cfg.InitialCooldown {
		cooldown = cfg.InitialCooldown
	}
	if cooldown > cfg.MaxCooldown {
		cooldown = cfg.MaxCooldown
	}
	pool.AdmissionCooldownUntil = now.Add(cooldown)
	pool.IncrementNotBefore = now.Add(cfg.IncrementTimer)
	pool.SuccessPending = false
	pool.FailureStreak++
	jm.mu.Unlock()
	jm.signal()
}

func (jm *JobManager) reportNetworkFailure(key PoolKey) {
	jm.mu.Lock()
	pool := jm.poolLocked(key)
	cfg := jm.genCfgLocked()
	now := jm.now()
	pool.IncrementNotBefore = now.Add(cfg.IncrementTimer)
	pool.SuccessPending = false
	pool.FailureStreak++
	pool.NetworkIssue = true
	jm.mu.Unlock()
	jm.signal()
}

func (jm *JobManager) reportTerminal(key PoolKey) {
	jm.mu.Lock()
	pool := jm.poolLocked(key)
	pool.NetworkIssue = false
	jm.mu.Unlock()
}

// PoolView is the diagnostic view of one adaptive pool.
type PoolView struct {
	Key                PoolKey `json:"key"`
	Max                int     `json:"max"`
	Memory             int     `json:"memory"`
	Active             int     `json:"active"`
	CooldownUntil      int64   `json:"cooldown_until,omitempty"`
	IncrementNotBefore int64   `json:"increment_not_before,omitempty"`
	FailureStreak      int     `json:"failure_streak,omitempty"`
	NetworkIssue       bool    `json:"network_issue,omitempty"`
	SuccessPending     bool    `json:"success_pending,omitempty"`
}

// GenerationLimits returns adaptive pool diagnostics.
func (m *Manager) GenerationLimits() []PoolView {
	return m.jobs.limits()
}

func (jm *JobManager) limits() []PoolView {
	jm.mu.Lock()
	defer jm.mu.Unlock()
	out := make([]PoolView, 0, len(jm.pools))
	for _, p := range jm.pools {
		out = append(out, PoolView{
			Key: p.Key, Max: p.Max, Memory: p.Memory, Active: p.Active,
			CooldownUntil:      unix(p.AdmissionCooldownUntil),
			IncrementNotBefore: unix(p.IncrementNotBefore),
			FailureStreak:      p.FailureStreak, NetworkIssue: p.NetworkIssue,
			SuccessPending: p.SuccessPending,
		})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Key.APIURL != out[j].Key.APIURL {
			return out[i].Key.APIURL < out[j].Key.APIURL
		}
		if out[i].Key.Account != out[j].Key.Account {
			return out[i].Key.Account < out[j].Key.Account
		}
		if out[i].Key.Provider != out[j].Key.Provider {
			return out[i].Key.Provider < out[j].Key.Provider
		}
		return out[i].Key.Model < out[j].Key.Model
	})
	return out
}
