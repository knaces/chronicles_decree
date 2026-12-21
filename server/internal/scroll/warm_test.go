package scroll

import (
	"context"
	"testing"
	"time"
)

// warmSceneRequest is the scene-entry request used by the warm/cold tests.
func warmSceneRequest(conn ConnectionSnapshot) PullRequest {
	return PullRequest{
		Window:     Window{ChatID: "chat1", Profile: ProfileScene, ScopeID: "main"},
		Connection: conn,
	}
}

func TestWarmSnapshotMatchesNextPullPrefix(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	snap := richSnapshot()
	src := &memSource{snap: snap}
	conn := testConn(4000)
	ctx := context.Background()
	req := warmSceneRequest(conn)

	payload, err := eng.Pull(ctx, src, req)
	if err != nil {
		t.Fatalf("Pull: %v", err)
	}
	warm, err := eng.WarmSnapshot(ctx, src, req)
	if err != nil {
		t.Fatalf("WarmSnapshot: %v", err)
	}
	if !warm.Exists || !warm.Built {
		t.Fatalf("warm state = %+v", warm)
	}
	if warm.Cold {
		t.Fatalf("warm cold: %s", warm.UnstableReason)
	}
	if !warm.PrefixMatched {
		t.Fatalf("prefix not matched: %+v", warm)
	}
	if warm.PrefixHash != payload.PrefixHash {
		t.Fatalf("prefix hash = %q, want %q", warm.PrefixHash, payload.PrefixHash)
	}
	if len(warm.PrefixBlocks) == 0 || len(warm.BaseBlocks) == 0 {
		t.Fatalf("blocks base=%d prefix=%d", len(warm.BaseBlocks), len(warm.PrefixBlocks))
	}
	if warm.BaseTokens <= 0 || warm.PrefixTokens <= 0 {
		t.Fatalf("tokens base=%d prefix=%d", warm.BaseTokens, warm.PrefixTokens)
	}
	if warm.BaseTokens > warm.PrefixTokens {
		t.Fatalf("base tokens %d > prefix tokens %d", warm.BaseTokens, warm.PrefixTokens)
	}
	if warm.PromptCacheKey == "" {
		t.Fatal("prompt cache key empty")
	}
	if warm.ProfileKind != ProfileScene || warm.ScopeID != "main" {
		t.Fatalf("profile/scope = %q/%q", warm.ProfileKind, warm.ScopeID)
	}
}

func TestWarmSnapshotDoesNotMutateEntry(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	snap := richSnapshot()
	src := &memSource{snap: snap}
	conn := testConn(4000)
	ctx := context.Background()
	req := warmSceneRequest(conn)

	if _, err := eng.Pull(ctx, src, req); err != nil {
		t.Fatalf("Pull: %v", err)
	}
	key, err := ResolveEntryKey(req.Window, snap, conn)
	if err != nil {
		t.Fatalf("ResolveEntryKey: %v", err)
	}
	before := eng.entries[key]
	beforeActivity := before.lastActivity
	beforeCacheActivity := before.cacheActivity
	beforeHash := before.prefixHash
	beforeBuilt := before.built
	beforeDirty := before.dirty

	if _, err := eng.WarmSnapshot(ctx, src, req); err != nil {
		t.Fatalf("WarmSnapshot: %v", err)
	}
	after := eng.entries[key]
	if after.lastActivity != beforeActivity {
		t.Fatalf("lastActivity changed: %d -> %d", beforeActivity, after.lastActivity)
	}
	if after.cacheActivity != beforeCacheActivity {
		t.Fatalf("cacheActivity changed: %d -> %d", beforeCacheActivity, after.cacheActivity)
	}
	if after.prefixHash != beforeHash {
		t.Fatalf("prefixHash changed: %q -> %q", beforeHash, after.prefixHash)
	}
	if after.built != beforeBuilt || after.dirty != beforeDirty {
		t.Fatalf("build state changed: built %v->%v dirty %v->%v", beforeBuilt, after.built, beforeDirty, after.dirty)
	}
	if after.response != before.response {
		t.Fatalf("response chain changed: %+v -> %+v", before.response, after.response)
	}
}

func TestWarmSnapshotMissingEntryIsCold(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	src := &memSource{snap: richSnapshot()}
	conn := testConn(4000)
	ctx := context.Background()

	warm, err := eng.WarmSnapshot(ctx, src, warmSceneRequest(conn))
	if err != nil {
		t.Fatalf("WarmSnapshot: %v", err)
	}
	if warm.Exists {
		t.Fatal("missing entry reported as existing")
	}
	if !warm.Cold {
		t.Fatal("missing entry not cold")
	}
	if eng.EntryCount() != 0 {
		t.Fatalf("warm snapshot created %d entries", eng.EntryCount())
	}
}

func TestWarmSnapshotExpiredEntryIsCold(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	src := &memSource{snap: richSnapshot()}
	conn := testConn(4000)
	conn.Scroll = &ConnectionScroll{Cache: ScrollCacheConfig{TTLSeconds: 1, DeathSeconds: 600}}
	ctx := context.Background()
	req := warmSceneRequest(conn)

	if _, err := eng.Pull(ctx, src, req); err != nil {
		t.Fatalf("Pull: %v", err)
	}
	clock.Advance(2 * time.Second)
	warm, err := eng.WarmSnapshot(ctx, src, req)
	if err != nil {
		t.Fatalf("WarmSnapshot: %v", err)
	}
	if !warm.Expired {
		t.Fatalf("expired entry not reported expired: %+v", warm)
	}
	if !warm.Cold {
		t.Fatal("expired entry not cold")
	}
}

func TestTouchCacheWarmOnlyOnMatchingHash(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	snap := richSnapshot()
	src := &memSource{snap: snap}
	conn := testConn(4000)
	ctx := context.Background()
	req := warmSceneRequest(conn)

	payload, err := eng.Pull(ctx, src, req)
	if err != nil {
		t.Fatalf("Pull: %v", err)
	}
	key, err := ResolveEntryKey(req.Window, snap, conn)
	if err != nil {
		t.Fatalf("ResolveEntryKey: %v", err)
	}
	beforeActivity := eng.entries[key].lastActivity
	beforeCache := eng.entries[key].cacheActivity

	clock.Advance(time.Second)
	if eng.TouchCacheWarm(key, "not-the-prefix", eng.nowMs()) {
		t.Fatal("touch accepted a mismatched prefix hash")
	}
	if eng.entries[key].cacheActivity != beforeCache {
		t.Fatal("mismatched touch changed cache activity")
	}
	if !eng.TouchCacheWarm(key, payload.PrefixHash, eng.nowMs()) {
		t.Fatal("touch rejected the matching prefix hash")
	}
	entry := eng.entries[key]
	if entry.cacheActivity == beforeCache {
		t.Fatal("touch did not refresh cache activity")
	}
	if entry.lastActivity != beforeActivity {
		t.Fatalf("touch changed lastActivity: %d -> %d", beforeActivity, entry.lastActivity)
	}
	if entry.prefixHash != payload.PrefixHash {
		t.Fatalf("touch changed prefix hash: %q", entry.prefixHash)
	}
	if !entry.built {
		t.Fatal("touch cleared the built flag")
	}
}

func TestMarkCacheColdClearsChainAndForcesRebuild(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	snap := richSnapshot()
	src := &memSource{snap: snap}
	conn := testConn(4000)
	ctx := context.Background()
	req := warmSceneRequest(conn)

	payload, err := eng.Pull(ctx, src, req)
	if err != nil {
		t.Fatalf("Pull: %v", err)
	}
	key, err := ResolveEntryKey(req.Window, snap, conn)
	if err != nil {
		t.Fatalf("ResolveEntryKey: %v", err)
	}
	eng.RecordResponse(key, "resp-1")
	if got := eng.entries[key].response.ResponseID; got != "resp-1" {
		t.Fatalf("response id = %q", got)
	}
	if eng.MarkCacheCold(key, "not-the-prefix", eng.nowMs()) {
		t.Fatal("cold mark accepted a mismatched prefix hash")
	}
	if got := eng.entries[key].response.ResponseID; got != "resp-1" {
		t.Fatalf("mismatched cold mark cleared the chain: %q", got)
	}
	if !eng.MarkCacheCold(key, payload.PrefixHash, eng.nowMs()) {
		t.Fatal("cold mark rejected the matching prefix hash")
	}
	entry := eng.entries[key]
	if entry.response.ResponseID != "" {
		t.Fatalf("cold mark kept the response id: %q", entry.response.ResponseID)
	}
	if entry.built || !entry.dirty {
		t.Fatalf("cold mark state built=%v dirty=%v", entry.built, entry.dirty)
	}
	rebuilt, err := eng.Pull(ctx, src, req)
	if err != nil {
		t.Fatalf("Pull after cold mark: %v", err)
	}
	if !rebuilt.Rebuilt {
		t.Fatal("next pull did not rebuild the cold entry")
	}
}
