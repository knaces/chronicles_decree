package chat

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"strings"
	"time"
)

// --- Helpers ---

func newJobID() string {
	b := make([]byte, 12)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("job_%d", time.Now().UnixNano())
	}
	return "job_" + hex.EncodeToString(b)
}

func normalizeAPIURL(s string) string {
	return strings.TrimRight(strings.TrimSpace(s), "/")
}

func (jm *JobManager) secretAccount(ctx context.Context, name string) string {
	if jm.m == nil || jm.m.secrets == nil || name == "" {
		return ""
	}
	if lookup, ok := jm.m.secrets.(interface {
		Account(context.Context, string) (string, error)
	}); ok {
		if account, err := lookup.Account(ctx, name); err == nil {
			return strings.ToLower(strings.TrimSpace(account))
		}
	}
	return ""
}

// apiCap is the per-API concurrency cap; an unset config intentionally falls
// back to 2.
func (jm *JobManager) apiCap(ctx context.Context, apiID int64) int {
	if jm.m.apis != nil {
		if a, err := jm.m.apis.GetAPI(ctx, apiID); err == nil && a.Config != nil && a.Config.MaxConcurrency > 0 {
			return a.Config.MaxConcurrency
		}
	}
	return 2
}

// connCap is the per-connection concurrency cap; an unset config intentionally
// falls back to 1.
func (jm *JobManager) connCap(ctx context.Context, connID int64) int {
	if jm.m.apis != nil {
		if c, err := jm.m.apis.GetConnection(ctx, connID); err == nil && c.Config != nil && c.Config.MaxConcurrency > 0 {
			return c.Config.MaxConcurrency
		}
	}
	return 1
}

func (jm *JobManager) genConfig(ctx context.Context) generationConfig {
	cfg := defaultGenerationConfig()
	if jm.m == nil || jm.m.users == nil {
		return cfg
	}
	profile, err := jm.m.users.Get(ctx)
	if err != nil || profile.Config == nil {
		return cfg
	}
	raw, ok := profile.Config["generation"].(map[string]any)
	if !ok {
		return cfg
	}
	if v := intValue(raw["global_queue_max"]); v > 0 {
		cfg.GlobalQueueMax = v
	}
	if v := intValue(raw["per_chat_queue_max"]); v > 0 {
		cfg.PerChatQueueMax = v
	}
	ad, _ := raw["adaptive"].(map[string]any)
	if ad == nil {
		return cfg
	}
	if v, ok := ad["enabled"].(bool); ok {
		cfg.AdaptiveEnabled = v
	}
	if v := intValue(ad["min_concurrency"]); v > 0 {
		cfg.MinConcurrency = v
	}
	if v := intValue(ad["pool_max"]); v > 0 {
		cfg.PoolMax = v
	}
	if v := intValue(ad["increment_timer_secs"]); v > 0 {
		cfg.IncrementTimer = time.Duration(v) * time.Second
	}
	if v := intValue(ad["initial_cooldown_secs"]); v > 0 {
		cfg.InitialCooldown = time.Duration(v) * time.Second
	}
	if v := intValue(ad["max_cooldown_secs"]); v > 0 {
		cfg.MaxCooldown = time.Duration(v) * time.Second
	}
	if v := intValue(ad["max_retry_wait_secs"]); v > 0 {
		cfg.MaxRetryWait = time.Duration(v) * time.Second
	}
	if v := intValue(ad["max_attempts"]); v > 0 {
		cfg.MaxAttempts = v
	}
	return cfg
}

func (jm *JobManager) genCfgLocked() generationConfig {
	return jm.genConfig(context.Background())
}

// pruneChatLocked keeps active jobs plus the newest maxRetained
// finished jobs for one chat, deleting older views from the maps.
func (jm *JobManager) pruneChatLocked(chatID int64) {
	jobs := jm.byChat[chatID]
	if len(jobs) == 0 {
		return
	}
	keep := make([]*Job, 0, len(jobs))
	drop := make([]string, 0, 4)
	kept := 0
	for i := len(jobs) - 1; i >= 0; i-- {
		job := jobs[i]
		if job.State == JobQueued || job.State == JobRunning {
			keep = append(keep, job)
			continue
		}
		if kept < jm.maxRetained {
			kept++
			keep = append(keep, job)
			continue
		}
		drop = append(drop, job.ID)
	}
	if len(drop) == 0 {
		return
	}
	for i, j := 0, len(keep)-1; i < j; i, j = i+1, j-1 {
		keep[i], keep[j] = keep[j], keep[i]
	}
	jm.byChat[chatID] = keep
	for _, id := range drop {
		delete(jm.jobs, id)
	}
}

// pruneRequestsLocked drops dedupe entries that are expired or point at
// a pruned job.
func (jm *JobManager) pruneRequestsLocked(now time.Time) {
	for key, at := range jm.requestedAt {
		id := jm.requests[key]
		if now.Sub(at) > jm.requestTTL || jm.jobs[id] == nil {
			delete(jm.requests, key)
			delete(jm.requestedAt, key)
		}
	}
}

// forgetChat removes every in-memory job, queue entry, target lock, request
// dedupe entry, event log, and subscriber for one chat. Provider pools are
// process-wide and deliberately left alone (the idle sweep evicts them). It
// refuses while a job is queued/running so a close cannot discard live work;
// delete paths cancel and await first. Callers use this from both
// CloseSession and DeleteSession so the lifecycle has one owner.
func (jm *JobManager) forgetChat(chatID int64) bool {
	jm.mu.Lock()
	for _, job := range jm.byChat[chatID] {
		if job.State == JobQueued || job.State == JobRunning {
			jm.mu.Unlock()
			return false
		}
	}
	removed := make(map[string]bool, len(jm.byChat[chatID]))
	for _, job := range jm.byChat[chatID] {
		if job.held || job.callHeld {
			jm.releaseLocked(job)
		}
		delete(jm.jobs, job.ID)
		removed[job.ID] = true
	}
	delete(jm.byChat, chatID)
	if len(jm.pending) > 0 {
		kept := jm.pending[:0]
		for _, job := range jm.pending {
			if !removed[job.ID] {
				kept = append(kept, job)
			}
		}
		jm.pending = kept
	}
	for key, id := range jm.targets {
		if removed[id] || key.ChatID == chatID {
			delete(jm.targets, key)
		}
	}
	for key, id := range jm.requests {
		if removed[id] {
			delete(jm.requests, key)
			delete(jm.requestedAt, key)
		}
	}
	jm.mu.Unlock()

	jm.evMu.Lock()
	delete(jm.logs, chatID)
	for ch := range jm.subs[chatID] {
		close(ch)
	}
	delete(jm.subs, chatID)
	jm.evMu.Unlock()
	return true
}
