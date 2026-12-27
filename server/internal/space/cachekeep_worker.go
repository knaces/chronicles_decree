package space

import (
	"context"
	"crypto/sha256"
	"fmt"
	"net/url"
	"strings"
	"sync"
	"time"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/cachekeep"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/modelinfo"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/scroll"
)

// sceneResolver resolves the chat's scene connection for one evaluation.
type sceneResolver interface {
	resolve(ctx context.Context, q generation.ConnectionQuery) (generation.ResolvedConnection, error)
}

// cacheKeeper is the per-space cache keepalive worker. Accepted active-intent
// events are the only trigger: there is no timer and no background sweep that
// sends provider calls. One evaluation makes at most one economical warm call
// (probe/refresh) or one normal scroll rebuild trigger (compact); it never
// creates an action, job, row, event, or live action.
type cacheKeeper struct {
	clock          func() time.Time
	catalog        cachekeep.Catalog
	modelInfo      *modelinfo.Service
	scroll         *scroll.ScrollEngine
	promptSource   scroll.PromptSource
	resolver       sceneResolver
	presenceActive func(chatID string) bool
	callAux        func(ctx context.Context, req generation.AuxChatRequest) (generation.AuxChatResult, error)

	mu            sync.Mutex
	inFlight      map[string]bool
	lastCallAt    map[string]int64
	missAt        map[string]int64
	callsInHour   map[string]int
	hourStartedAt map[string]int64
	probed        map[string]probedStart // by chat and connection

	ctx       context.Context
	cancel    context.CancelFunc
	wg        sync.WaitGroup
	closeOnce sync.Once
}

// startCacheKeeper builds the per-space cache keeper. It is wired after the
// space managers exist and is stopped first when the space closes.
func startCacheKeeper(sp *Space, catalog cachekeep.Catalog, modelInfo *modelinfo.Service) *cacheKeeper {
	ctx, cancel := context.WithCancel(context.Background())
	k := &cacheKeeper{
		clock:          sp.clock,
		catalog:        catalog,
		modelInfo:      modelInfo,
		scroll:         sp.Scroll,
		promptSource:   sp.PromptSource(),
		resolver:       sp.connectionResolver,
		presenceActive: sp.CachePresenceActive,
		inFlight:       make(map[string]bool),
		lastCallAt:     make(map[string]int64),
		missAt:         make(map[string]int64),
		callsInHour:    make(map[string]int),
		hourStartedAt:  make(map[string]int64),
		probed:         make(map[string]probedStart),
		ctx:            ctx,
		cancel:         cancel,
	}
	k.callAux = func(ctx context.Context, req generation.AuxChatRequest) (generation.AuxChatResult, error) {
		if sp.Generation == nil {
			return generation.AuxChatResult{}, apperr.NotConfigured("cache keeper: generation manager is not configured")
		}
		return sp.Generation.RunAuxiliaryChat(ctx, req)
	}
	return k
}

// kick starts one coalesced keepalive evaluation for a chat. Repeated intent
// pings while an evaluation is in flight never start a second call.
func (k *cacheKeeper) kick(chatID string) {
	if k == nil || chatID == "" {
		return
	}
	k.mu.Lock()
	if k.inFlight[chatID] {
		k.mu.Unlock()
		return
	}
	k.inFlight[chatID] = true
	k.wg.Add(1)
	k.mu.Unlock()
	go func() {
		defer k.wg.Done()
		defer func() {
			k.mu.Lock()
			delete(k.inFlight, chatID)
			k.mu.Unlock()
		}()
		k.evaluate(k.ctx, chatID)
	}()
}

// evaluate runs one keepalive decision for a chat: resolve the scene entry,
// resolve the reference policy, decide, dispatch at most one warm call, and
// apply the result to the scroll lifecycle.
func (k *cacheKeeper) evaluate(ctx context.Context, chatID string) {
	if k == nil || k.resolver == nil || k.scroll == nil {
		return
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if k.presenceActive == nil || !k.presenceActive(chatID) {
		return
	}
	resolved, err := k.resolver.resolve(ctx, generation.ConnectionQuery{
		ChatID: chatID, CallKind: generation.CallScene,
	})
	if err != nil {
		return
	}
	if resolved.Scroll.Scroll == nil {
		return
	}
	cacheCfg := resolved.Scroll.Scroll.Cache
	warm, err := k.scroll.WarmSnapshot(ctx, k.promptSource, scroll.PullRequest{
		Window: scroll.Window{
			ChatID:  chatID,
			ConnID:  resolved.ConnectionID,
			Profile: scroll.ProfileScene,
		},
		Connection: resolved.Scroll,
	})
	if err != nil {
		return
	}
	policy, err := cachePolicy(k.catalog, k.modelInfo, resolved.Snapshot, cacheCfg.Override, warm.Breakpoints)
	if err != nil {
		return
	}
	now := k.clock().UnixMilli()
	bucket := resolved.ConnectionID
	entryState := cachekeep.EntryStateWarm
	if warm.Cold {
		entryState = cachekeep.EntryStateCold
	}
	decision := cachekeep.Decide(cachekeep.DecideInput{
		IdleSecs:          idleSeconds(now, warm.LastCacheActivityAt),
		ActiveIntent:      true,
		EntryState:        entryState,
		SecsSinceLastCall: k.secsSinceLastCall(bucket, now),
		SecsSinceMiss:     k.secsSinceMiss(bucket, now),
		CallsLastHour:     k.callsThisHour(bucket, now),
		BillingMode:       cacheCfg.BillingMode,
		Keepalive:         cacheCfg.Keepalive,
		Policy:            policy,
		BaseTokens:        int64(warm.BaseTokens),
		PrefixTokens:      int64(warm.PrefixTokens),
	})
	switch decision.Action {
	case cachekeep.ActionNone:
		return
	case cachekeep.ActionCompact:
		// Compaction is only the normal scroll rebuild trigger.
		k.scroll.MarkCacheCold(warm.EntryKey, warm.PrefixHash, now)
		return
	}
	blocks := warm.BaseBlocks
	if decision.Action == cachekeep.ActionRefresh {
		blocks = warm.PrefixBlocks
	}
	messages := cacheMessages(blocks, warm.Rules)
	if len(messages) == 0 {
		return
	}
	startSent := false
	if decision.Action == cachekeep.ActionProbe {
		messages = endWithUser(messages)
		var ask bool
		if startSent, ask = k.noteProbe(chatID+"|"+bucket, messages, warm.LastCacheActivityAt, now); !ask {
			return
		}
	} else if provider.CacheBreakpointTTL(resolved.Snapshot, warm.Breakpoints) != "" {
		messages = endWithUser(messages)
	}
	// Only the answer's length changes: a reasoning level of its own would be
	// another prompt on many models (cache-keepalive.md).
	one := 1
	k.noteCall(bucket, now)
	result, err := k.callAux(ctx, generation.AuxChatRequest{
		Purpose:        "keepalive",
		ChatID:         chatID,
		Messages:       messages,
		PromptCacheKey: warm.PromptCacheKey,
		Breakpoints:    warm.Breakpoints,
		MaxTokens:      &one,
	})
	usage := cachekeep.Usage{PromptTokens: int64(result.Usage.PromptTokens)}
	if result.Usage.HasCacheReadSignal() {
		read := int64(result.Usage.CacheReadTokens)
		usage.CacheReadTokens = &read
	}
	interpreted := cachekeep.Interpret(cachekeep.InterpretInput{
		Err:              err,
		Action:           decision.Action,
		StartSent:        startSent,
		BlockTokens:      policy.BlockTokens,
		Usage:            usage,
		HitSignal:        policy.Capabilities.UsageHitSignalEnabled(),
		MissCooldownSecs: missCooldownSecs(policy.Economics),
	})
	switch interpreted.Lifecycle {
	case cachekeep.LifecycleTouchWarm:
		k.scroll.TouchCacheWarm(warm.EntryKey, warm.PrefixHash, now)
	case cachekeep.LifecycleMarkCold:
		k.scroll.MarkCacheCold(warm.EntryKey, warm.PrefixHash, now)
	}
	if interpreted.Verdict == cachekeep.VerdictMiss {
		k.noteMiss(bucket, now)
	}
}

// Close cancels the keeper and waits for in-flight evaluations.
func (k *cacheKeeper) Close() {
	if k == nil {
		return
	}
	k.closeOnce.Do(func() {
		k.cancel()
		k.wg.Wait()
	})
}

// probedStart is the last start of a prompt a chat was probed with.
type probedStart struct {
	hash [sha256.Size]byte
	at   int64
}

// noteProbe records a probe before it is sent. sent says whether the same start
// went out before; ask is false when it did so after the last real call: the
// provider would then only find that probe again.
func (k *cacheKeeper) noteProbe(key string, messages []api.Message, lastActivityAt, now int64) (sent, ask bool) {
	hash := sha256.New()
	for _, msg := range messages {
		_, _ = fmt.Fprintf(hash, "%q%q", msg.Role, msg.Content)
	}
	start := probedStart{hash: [sha256.Size]byte(hash.Sum(nil)), at: now}
	k.mu.Lock()
	defer k.mu.Unlock()
	last := k.probed[key]
	sent = last.hash == start.hash
	if sent && last.at > lastActivityAt {
		return true, false
	}
	k.probed[key] = start
	return sent, true
}

// noteCall records one warm call for the connection bucket.
func (k *cacheKeeper) noteCall(bucket string, now int64) {
	k.mu.Lock()
	defer k.mu.Unlock()
	k.lastCallAt[bucket] = now
	k.callsInHour[bucket]++
}

// noteMiss records a miss for the connection bucket.
func (k *cacheKeeper) noteMiss(bucket string, now int64) {
	k.mu.Lock()
	defer k.mu.Unlock()
	k.missAt[bucket] = now
}

func (k *cacheKeeper) secsSinceLastCall(bucket string, now int64) *int64 {
	k.mu.Lock()
	defer k.mu.Unlock()
	at, ok := k.lastCallAt[bucket]
	if !ok {
		return nil
	}
	secs := (now - at) / 1000
	return &secs
}

func (k *cacheKeeper) secsSinceMiss(bucket string, now int64) *int64 {
	k.mu.Lock()
	defer k.mu.Unlock()
	at, ok := k.missAt[bucket]
	if !ok {
		return nil
	}
	secs := (now - at) / 1000
	return &secs
}

func (k *cacheKeeper) callsThisHour(bucket string, now int64) int64 {
	k.mu.Lock()
	defer k.mu.Unlock()
	started, ok := k.hourStartedAt[bucket]
	if !ok || now-started >= int64(time.Hour/time.Millisecond) {
		k.hourStartedAt[bucket] = now
		k.callsInHour[bucket] = 0
		return 0
	}
	return int64(k.callsInHour[bucket])
}

// cachePolicy resolves the reference policy of a connection with its prices.
// The matched profile's catalog providers select the modelinfo row, so the
// prices are resolved after the match. A model on the user's own machine or
// network keeps its prompt without a time limit, so it gets no policy unless
// the connection sets one. A known price there means a proxy to a provider.
func cachePolicy(catalog cachekeep.Catalog, modelInfo *modelinfo.Service, snap provider.ConnectionSnapshot, override *cachekeep.Override, breakpoints scroll.BreakpointPolicy) (cachekeep.Policy, error) {
	in := cachekeep.ResolveInput{Descriptor: descriptorFor(snap), Override: override, Catalog: catalog}
	in.Descriptor.BreakpointTTL = provider.CacheBreakpointTTL(snap, breakpoints)
	policy, err := cachekeep.Resolve(in)
	if err != nil {
		return cachekeep.Policy{}, err
	}
	in.Pricing = pricingFor(modelInfo, snap, policy, in.Descriptor.Model)
	if in.Pricing == (cachekeep.Pricing{}) {
		if override == nil && api.LocalEndpoint(snap.Endpoint.BaseURL) {
			return cachekeep.Policy{}, nil
		}
		return policy, nil
	}
	return cachekeep.Resolve(in)
}

// pricingFor resolves the typed model pricing for the connection. The matched
// profile's catalog providers select the modelinfo row; unknown pricing stays
// unknown so the policy fails closed.
func pricingFor(modelInfo *modelinfo.Service, snap provider.ConnectionSnapshot, policy cachekeep.Policy, model string) cachekeep.Pricing {
	if modelInfo == nil {
		return cachekeep.Pricing{}
	}
	for _, hint := range policy.CatalogProviders {
		if entry, ok := modelInfo.LookupHint(hint, model); ok {
			return pricingFromEntry(entry)
		}
	}
	if entry, ok := modelInfo.Lookup(snap.Protocol, model); ok {
		return pricingFromEntry(entry)
	}
	return cachekeep.Pricing{}
}

// pricingFromEntry maps modelinfo typed prices onto the cachekeep pricing
// shape, preserving nil = unknown.
func pricingFromEntry(entry modelinfo.Entry) cachekeep.Pricing {
	out := cachekeep.Pricing{}
	if entry.InputCostPerToken != nil {
		value := *entry.InputCostPerToken
		out.InputCostPerToken = &value
	}
	if entry.OutputCostPerToken != nil {
		value := *entry.OutputCostPerToken
		out.OutputCostPerToken = &value
	}
	if entry.CacheReadInputTokenCost != nil {
		value := *entry.CacheReadInputTokenCost
		out.CacheReadInputCostPerToken = &value
	}
	if entry.CacheCreationInputTokenCost != nil {
		value := *entry.CacheCreationInputTokenCost
		out.CacheCreationInputCostPerToken = &value
	}
	return out
}

// descriptorFor builds the connection affinity descriptor used to match a
// reference profile.
func descriptorFor(snap provider.ConnectionSnapshot) cachekeep.Descriptor {
	descriptor := cachekeep.Descriptor{
		Protocol: strings.ToLower(strings.TrimSpace(snap.Protocol)),
		Model:    strings.ToLower(strings.TrimSpace(snap.Model)),
		Endpoint: endpointHostPath(snap.Endpoint.BaseURL),
	}
	if len(snap.ProviderConfig.Allow) > 0 {
		descriptor.RoutingProviders = append([]string(nil), snap.ProviderConfig.Allow...)
	}
	return descriptor
}

// endpointHostPath normalizes a base URL to its lowercased host with optional
// path, which is what the reference profiles match against.
func endpointHostPath(base string) string {
	trimmed := strings.TrimSpace(base)
	if trimmed == "" {
		return ""
	}
	if parsed, err := url.Parse(trimmed); err == nil && parsed.Host != "" {
		host := strings.ToLower(parsed.Host)
		path := strings.TrimSuffix(parsed.Path, "/")
		if path == "" {
			return host
		}
		return host + path
	}
	lowered := strings.ToLower(trimmed)
	if idx := strings.Index(lowered, "://"); idx >= 0 {
		lowered = lowered[idx+3:]
	}
	if idx := strings.IndexAny(lowered, "/?#"); idx >= 0 {
		return lowered[:idx]
	}
	return lowered
}

// cacheMessages renders the warm blocks into provider messages with the
// scroll-owned renderer.
func cacheMessages(blocks []scroll.Block, rules scroll.RenderRules) []api.Message {
	// The final-role rewrite targets the tail of a full prompt. A warm call
	// ends inside the prefix, where it would change a cached block.
	rules.FinalRole = ""
	rendered := scroll.RenderMessages(blocks, rules)
	out := make([]api.Message, 0, len(rendered))
	for _, msg := range rendered {
		out = append(out, api.Message{Role: msg.Role, Content: msg.Content, CacheBreaks: msg.CacheBreaks})
	}
	return out
}

// endWithUser appends a placeholder user message when a warm call does not end
// with one. Claude models reject a request without a user message or with a
// trailing assistant message, and other models may too; the text after the
// prefix is not part of what is cached.
func endWithUser(messages []api.Message) []api.Message {
	if messages[len(messages)-1].Role == "user" {
		return messages
	}
	return append(messages, api.Message{Role: "user", Content: "."})
}

// idleSeconds is the idle time since the last cache activity.
func idleSeconds(now, lastActivityAt int64) int64 {
	if lastActivityAt <= 0 {
		return 0
	}
	if now <= lastActivityAt {
		return 0
	}
	return (now - lastActivityAt) / 1000
}

// missCooldownSecs is the cooldown applied after a miss, defaulting to the
// shared short cooldown when the profile sets none.
func missCooldownSecs(economics cachekeep.Economics) int64 {
	if economics.MissCooldownSecs != nil && *economics.MissCooldownSecs > 0 {
		return *economics.MissCooldownSecs
	}
	return cachekeep.ShortCooldownSecs
}
