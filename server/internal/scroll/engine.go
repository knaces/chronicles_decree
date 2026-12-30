package scroll

import (
	"cmp"
	"context"
	"fmt"
	mathrand "math/rand/v2"
	"slices"
	"strings"
	"sync"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/macros"
	"chronicles-decree/server/internal/promptscope"
	vals "chronicles-decree/server/internal/values"
)

// EngineOptions injects the engine clock and probability source (tests use
// deterministic implementations; nil uses the wall clock / math/rand).
type EngineOptions struct {
	Clock func() time.Time
	Rand  func() float64
	// Meaning prepares what relevant lore is compared with by meaning; it is
	// called before the engine locks, and may return nil.
	Meaning func(ctx context.Context, queries, passages []string) lore.Meaning
}

type entryState struct {
	key EntryKey

	built bool
	dirty bool
	// staleReason says why a dirty or unbuilt entry has to rebuild.
	staleReason BuildReason

	staticBlocks    []Block        // instructions..party cast + baked lore last
	scrollHistory   []Block        // summary head, compressed middle, verbatim turns, examples among them
	examples        []styleExample // as the prompt was built with
	exampleSettings ExampleSettings
	examplesGone    map[exampleSpot]bool // left out because a newer copy stands further on
	summaryRows     []headRow            // rows inside the summary head
	loreAppends     []Block              // living lore and recalled turns, each anchored after the row it followed when it triggered

	loreBakedEntries []lore.Entry
	loreBakedTags    map[string]bool
	sentLore         map[string]sentLore   // by entry ref: placed entries and the text last sent
	passedOver       map[string]lore.Entry // by entry ref: lore the last build had no room for
	loreBakedTokens  int
	// instructTokens is what the last rebuild set aside for instructions and
	// examples, without the extension state.
	instructTokens       int
	loreBudget           int
	loreDropped          []string
	loreWarnings         []string
	ruleRevision         string
	loreDeferred         []string
	loreAppendWarning    string
	loreAppendNames      []string
	loreTransientNames   []string
	loreFiredKeys        []string        // placed transient entries that fired and stay or rest after it
	loreTransientRefs    map[string]bool // placed transient entries, by entry ref
	loreTransientDropped []string
	// Regular vs ignore_budget accounting (ignore entries stay out of the lore
	// pool and append cap while still counting in LB/MCW).
	loreRegularBakedTokens int
	loreIgnoreTokens       int
	loreAppendIgnore       map[string]bool
	transientBlocks        []Block
	transientWarnings      []string

	budget             ScrollBudgetConfig
	maxWindow          int
	encoding           string // of the tokenizer the sizes were counted with
	rebuildTurns       int
	report             BudgetReport
	lastSeenRowID      string
	volatileStartIndex int
	prefixRowIDs       map[string]bool // rows the built scroll section covers
	prefixEndRowID     string          // newest of them
	groupsAtRebuild    int
	turnsSinceRebuild  int
	derivedRowIDs      map[string]bool // rows placed as summary or compressed text
	compressedRowIDs   map[string]bool // rows whose placed text came from compressed text
	compressibleRowIDs map[string]bool // rows whose compressed text a coming rebuild can place

	mainKey    string
	mainBlocks []Block
	mainTokens int

	cacheActivity  int64
	createdAt      int64
	deathAt        int64
	deathSecs      int
	prefixHash     string
	promptCacheKey string
	response       ResponseChain
	totalTokens    int
}

// ScrollEngine is the per-space engine implementation. Entries live in memory
// and are rebuilt from PromptSource snapshots; the engine never writes chat
// rows or provider state.
type ScrollEngine struct {
	meaning func(ctx context.Context, queries, passages []string) lore.Meaning

	mu      sync.Mutex
	entries map[EntryKey]*entryState
	// cooldowns holds the reply counts at which each entry that stays or rests fired and was
	// last placed. It outlives cache entries, so a rebuild keeps it.
	cooldowns map[cooldownScope]map[string][]int
	clock     func() time.Time
	rand      func() float64
}

// cooldownScope separates cooldown state per chat and surface.
type cooldownScope struct {
	chatID  string
	surface promptscope.Surface
}

var _ Engine = (*ScrollEngine)(nil)

// NewEngine builds a scroll engine with optional clock/random injection.
func NewEngine(opts EngineOptions) *ScrollEngine {
	clock := opts.Clock
	if clock == nil {
		clock = time.Now
	}
	randFn := opts.Rand
	if randFn == nil {
		randFn = mathrand.Float64
	}
	return &ScrollEngine{
		entries:   make(map[EntryKey]*entryState),
		cooldowns: make(map[cooldownScope]map[string][]int),
		clock:     clock,
		rand:      randFn,
		meaning:   opts.Meaning,
	}
}

func (e *ScrollEngine) nowMs() int64 { return e.clock().UnixMilli() }

func tokenizerCount(conn ConnectionSnapshot) func(string) int {
	if conn.Tokenizer != nil {
		count := conn.Tokenizer.Count
		return func(s string) int { return count(s) }
	}
	return func(s string) int { return len([]rune(s)) }
}

func connectionBudgetConfig(conn ConnectionSnapshot) ScrollBudgetConfig {
	if conn.Scroll == nil {
		return ScrollBudgetConfig{}
	}
	return conn.Scroll.Budget.InForce()
}

func newestRowID(rows []Row) string {
	for i := len(rows) - 1; i >= 0; i-- {
		if rows[i].ID != "" {
			return rows[i].ID
		}
	}
	return ""
}

func rowIndexByID(rows []Row, id string) int {
	if id == "" {
		return -1
	}
	for i, row := range rows {
		if row.ID == id {
			return i
		}
	}
	return -1
}

func rowsAfter(rows []Row, lastID string, count func(string) int) (newRows []Row, pending int, ok bool) {
	if lastID == "" {
		for _, row := range rows {
			pending += countText(count, row.Text)
		}
		return rows, pending, true
	}
	idx := rowIndexByID(rows, lastID)
	if idx < 0 {
		return nil, 0, false
	}
	newRows = rows[idx+1:]
	for _, row := range newRows {
		pending += countText(count, row.Text)
	}
	return newRows, pending, true
}

func cloneEntry(src *entryState) *entryState {
	if src == nil {
		return nil
	}
	dst := *src
	dst.staticBlocks = append([]Block(nil), src.staticBlocks...)
	dst.scrollHistory = append([]Block(nil), src.scrollHistory...)
	dst.loreAppends = append([]Block(nil), src.loreAppends...)
	dst.loreBakedEntries = append([]lore.Entry(nil), src.loreBakedEntries...)
	dst.loreDropped = append([]string(nil), src.loreDropped...)
	dst.loreWarnings = append([]string(nil), src.loreWarnings...)
	dst.loreDeferred = append([]string(nil), src.loreDeferred...)
	dst.loreAppendNames = append([]string(nil), src.loreAppendNames...)
	dst.loreTransientNames = append([]string(nil), src.loreTransientNames...)
	dst.loreTransientDropped = append([]string(nil), src.loreTransientDropped...)
	dst.transientBlocks = append([]Block(nil), src.transientBlocks...)
	dst.transientWarnings = append([]string(nil), src.transientWarnings...)
	dst.mainBlocks = append([]Block(nil), src.mainBlocks...)
	dst.loreBakedTags = vals.CloneMap(src.loreBakedTags)
	dst.sentLore = vals.CloneMap(src.sentLore)
	dst.loreTransientRefs = vals.CloneMap(src.loreTransientRefs)
	dst.passedOver = vals.CloneMap(src.passedOver)
	dst.loreAppendIgnore = vals.CloneMap(src.loreAppendIgnore)
	dst.report = src.report
	dst.report.Warnings = append([]string(nil), src.report.Warnings...)
	dst.report.LoreDropped = append([]string(nil), src.report.LoreDropped...)
	return &dst
}

func resetEntry(e *entryState) {
	key := e.key
	*e = entryState{key: key, dirty: true}
}

func refreshLifecycle(e *entryState, cacheCfg resolvedCache, now int64) {
	if e.cacheActivity > 0 {
		if cacheCfg.DeathSecs > 0 && now-e.cacheActivity > int64(cacheCfg.DeathSecs)*1000 {
			resetEntry(e)
			e.staleReason = BuildExpired
		} else if cacheCfg.TTLSecs > 0 && now-e.cacheActivity > int64(cacheCfg.TTLSecs)*1000 {
			e.built = false
			e.markStale(BuildExpired)
			e.prefixHash = ""
			e.promptCacheKey = ""
			e.response = ResponseChain{}
		}
	}
	e.cacheActivity = now
	if e.createdAt == 0 {
		e.createdAt = now
	}
	e.deathSecs = cacheCfg.DeathSecs
	if cacheCfg.DeathSecs > 0 {
		e.deathAt = now + int64(cacheCfg.DeathSecs)*1000
	} else {
		e.deathAt = 0
	}
}

// dropGone marks a party or universe entry for a rebuild when the provider can
// no longer have its prefix. A member on a connection of its own may pause for
// many turns, and the cache keeper looks at the story's entry only. Any call of
// the chat that sent the same prefix kept it alive. The caller holds the lock.
func (e *ScrollEngine) dropGone(entry *entryState, res pullContext, conn ConnectionSnapshot) {
	if conn.CacheGoneSecs <= 0 || !entry.built || !profileMainInHistory(res.profile) {
		return
	}
	last := entry.cacheActivity
	for key, other := range e.entries {
		if key.ChatID == res.key.ChatID && key.ProviderIdentity == res.key.ProviderIdentity && other.prefixHash == entry.prefixHash {
			last = max(last, other.cacheActivity)
		}
	}
	if last > 0 && res.now-last > int64(conn.CacheGoneSecs)*1000 {
		entry.markStale(BuildExpired)
		entry.built = false
		entry.response = ResponseChain{}
	}
}

func (e *ScrollEngine) pruneDeadLocked(now int64) {
	for key, entry := range e.entries {
		if entry.deathAt > 0 && now > entry.deathAt {
			delete(e.entries, key)
		}
	}
}

func mergeWarnings(lists ...[]string) []string {
	var out []string
	seen := map[string]bool{}
	for _, list := range lists {
		for _, w := range list {
			w = strings.TrimSpace(w)
			if w == "" || seen[w] {
				continue
			}
			seen[w] = true
			out = append(out, w)
		}
	}
	return out
}

// ---------------------------------------------------------------------------
// Public engine methods

// pullContext is the resolved request context shared by Pull, Preview, and
// WarmSnapshot: snapshot, profile, surface, grouping, MCW, entry key, tokenizer
// counter, and cache config.
type pullContext struct {
	snap     Snapshot
	profile  ProfileKind
	surface  promptscope.Surface
	grouping Grouping
	mcw      int
	key      EntryKey
	count    func(string) int
	cacheCfg resolvedCache
	now      int64
}

// resolvePullContext is the single resolution path for the snapshot, profile,
// surface, grouping, MCW, entry key, tokenizer counter, and cache config.
func (e *ScrollEngine) resolvePullContext(ctx context.Context, source PromptSource, req PullRequest) (pullContext, error) {
	if source == nil {
		return pullContext{}, apperr.Validation("prompt source is required", "source")
	}
	if err := ValidateWindow(req.Window); err != nil {
		return pullContext{}, err
	}
	snap, err := source.Snapshot(ctx, req.Window.ChatID)
	if err != nil {
		return pullContext{}, err
	}
	snap.Rows = orderedRows(snap.Rows)
	profile := req.Window.Profile.Normalized()
	surface := NormalizeSurface(req.Window.Surface, profile)
	grouping, err := ResolveGrouping(req.Window, snap.Settings, snap.Scroll, profile)
	if err != nil {
		return pullContext{}, err
	}
	mcw, err := ResolveMCW(req.Connection)
	if err != nil {
		return pullContext{}, err
	}
	key, err := ResolveEntryKey(req.Window, snap, req.Connection)
	if err != nil {
		return pullContext{}, err
	}
	count := tokenizerCount(req.Connection)
	if e.meaning != nil && profileIncludesLore(profile) {
		turns := buildLoreContext(snap, surface, loreRows(snap.Rows, req.Window.Main), count)
		var shown []lore.Entry
		for _, entry := range collectLoreEntries(snap, surface) {
			if entry.Surfaces.Includes(surface) {
				shown = append(shown, entry)
			}
		}
		if queries, passages := lore.MeaningTexts(shown, turns); len(queries) > 0 {
			snap.meaning = e.meaning(ctx, queries, passages)
		}
	}
	return pullContext{
		snap:     snap,
		profile:  profile,
		surface:  surface,
		grouping: grouping,
		mcw:      mcw,
		key:      key,
		count:    count,
		cacheCfg: resolveCacheConfig(req.Connection),
		now:      e.nowMs(),
	}, nil
}

// Pull returns the stitched payload for one window, rebuilding or rolling the
// entry's append path as the lifecycle/budget predicate decides.
func (e *ScrollEngine) Pull(ctx context.Context, source PromptSource, req PullRequest) (Payload, error) {
	res, err := e.resolvePullContext(ctx, source, req)
	if err != nil {
		return Payload{}, err
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	started := time.Now()
	e.pruneDeadLocked(res.now)
	entry, exists := e.entries[res.key]
	if !exists {
		entry = &entryState{key: res.key, dirty: true}
		e.entries[res.key] = entry
	}
	e.dropGone(entry, res, req.Connection)
	refreshLifecycle(entry, res.cacheCfg, res.now)
	e.sharePrefix(entry, res, req.Connection)
	scope := cooldownScope{chatID: res.key.ChatID, surface: res.surface}
	res.snap.loreLastPlaced = lastPlaced(e.cooldowns[scope], res.snap.Rows)
	payload, err := e.pullEntry(entry, res.snap, req, res.key, res.profile, res.surface, res.grouping, res.mcw, res.count, res.cacheCfg)
	if err != nil {
		if !exists && !entry.built {
			delete(e.entries, res.key)
		}
		return Payload{}, err
	}
	if profileIncludesLore(res.profile) {
		e.recordCooldowns(scope, entry.loreFiredKeys, res.snap.Rows)
	}
	payload.Build.BuildMs = float64(time.Since(started).Microseconds()) / 1000
	return payload, nil
}

// recordCooldowns stores the entries one pull placed and forgets placements
// made on turns that were deleted since.
func (e *ScrollEngine) recordCooldowns(scope cooldownScope, placed []string, rows []Row) {
	state := e.cooldowns[scope]
	if len(state) == 0 && len(placed) == 0 {
		return
	}
	replies := lore.UniverseReplyCount(loreTurns(rows, nil))
	for key, turns := range state {
		if turns = turns[:firstAfter(turns, replies)]; len(turns) == 0 {
			delete(state, key)
		} else {
			state[key] = turns
		}
	}
	if state == nil {
		state = make(map[string][]int, len(placed))
		e.cooldowns[scope] = state
	}
	for _, key := range placed {
		if turns := state[key]; len(turns) == 0 || turns[len(turns)-1] < replies {
			state[key] = append(turns, replies)
		}
	}
}

// firstAfter is the index of the first turn past the given one.
func firstAfter(turns []int, turn int) int {
	i, _ := slices.BinarySearch(turns, turn+1)
	return i
}

// lastPlaced returns for each entry the last turn that placed it before the
// turn being pulled, so writing a turn again starts from the same state.
func lastPlaced(state map[string][]int, rows []Row) map[string]int {
	if len(state) == 0 {
		return nil
	}
	replies := lore.UniverseReplyCount(loreTurns(rows, nil))
	out := make(map[string]int, len(state))
	for key, turns := range state {
		if i := firstAfter(turns, replies-1); i > 0 {
			out[key] = turns[i-1]
		}
	}
	return out
}

// Preview computes a read-only preview payload. It never mutates stored entry
// chains, rebuild state, TTL/death clocks, or the entry map.
func (e *ScrollEngine) Preview(ctx context.Context, source PromptSource, req PullRequest) (Payload, error) {
	res, err := e.resolvePullContext(ctx, source, req)
	if err != nil {
		return Payload{}, err
	}

	e.mu.Lock()
	clone := e.predictEntry(res, req.Connection)
	res.snap.loreLastPlaced = lastPlaced(e.cooldowns[cooldownScope{chatID: res.key.ChatID, surface: res.surface}], res.snap.Rows)
	e.mu.Unlock()
	return e.pullEntry(clone, res.snap, req, res.key, res.profile, res.surface, res.grouping, res.mcw, res.count, res.cacheCfg)
}

// predictEntry returns a copy of the entry as the next pull would find it. The
// caller holds the lock.
func (e *ScrollEngine) predictEntry(res pullContext, conn ConnectionSnapshot) *entryState {
	entry := &entryState{key: res.key, dirty: true}
	if existing, ok := e.entries[res.key]; ok {
		entry = cloneEntry(existing)
	}
	e.dropGone(entry, res, conn)
	refreshLifecycle(entry, res.cacheCfg, res.now)
	e.sharePrefix(entry, res, conn)
	return entry
}

// prefixBoundaryBlocks returns the exact prefix boundary blocks for the
// profile: the full prefix (static + scroll history) for
// scene-like profiles, the leading-prefix plan for short and image profiles.
func prefixBoundaryBlocks(profile ProfileKind, entry *entryState, snap Snapshot, count func(string) int) []Block {
	switch profile.Normalized() {
	case ProfilePartyShort, ProfileUniverseShort, ProfileImageTextgen:
		return profileLeadingBlocks(profile, entry, snap, count)
	default:
		return entry.cacheablePrefixBlocks()
	}
}

// baseBoundaryBlocks returns the static-section blocks inside the prefix
// boundary: the entry's static blocks for scene-like profiles, the leading
// plan for short and image profiles (their whole prefix is static).
func baseBoundaryBlocks(profile ProfileKind, entry *entryState, snap Snapshot, count func(string) int) []Block {
	switch profile.Normalized() {
	case ProfilePartyShort, ProfileUniverseShort, ProfileImageTextgen:
		return profileLeadingBlocks(profile, entry, snap, count)
	default:
		return markStaticBreaks(entry.staticBlocks)
	}
}

// WarmSnapshot reports one entry's cache state plus the prefix the next pull
// would emit. It is read-only: the stored entry, its clocks, its response
// chain, and its rebuild state are never touched. The prefix is predicted on
// a clone (the same path Preview uses), so the reported prefix hash equals the
// hash the next pull emits when the entry is stable.
func (e *ScrollEngine) WarmSnapshot(ctx context.Context, source PromptSource, req PullRequest) (WarmSnapshot, error) {
	res, err := e.resolvePullContext(ctx, source, req)
	if err != nil {
		return WarmSnapshot{}, err
	}
	rules := RuntimeRenderRules(res.snap, res.profile)

	e.mu.Lock()
	clone := e.predictEntry(res, req.Connection)
	res.snap.loreLastPlaced = lastPlaced(e.cooldowns[cooldownScope{chatID: res.key.ChatID, surface: res.surface}], res.snap.Rows)
	e.mu.Unlock()
	if _, err := e.pullEntry(clone, res.snap, req, res.key, res.profile, res.surface, res.grouping, res.mcw, res.count, res.cacheCfg); err != nil {
		return WarmSnapshot{}, err
	}

	out := WarmSnapshot{
		EntryKey:    res.key,
		ProfileKind: res.profile,
		Surface:     string(res.surface),
		ScopeID:     res.key.ScopeID,
		Rules:       rules,
	}
	e.mu.Lock()
	if entry, ok := e.entries[res.key]; ok {
		out.Exists = true
		out.Built = entry.built
		out.Dirty = entry.dirty
		out.LastCacheActivityAt = entry.cacheActivity
		out.StoredPrefixHash = entry.prefixHash
		if res.cacheCfg.TTLSecs > 0 && entry.cacheActivity > 0 && res.now-entry.cacheActivity > int64(res.cacheCfg.TTLSecs)*1000 {
			out.Expired = true
		}
		if entry.deathAt > 0 && res.now > entry.deathAt {
			out.Expired = true
		}
	}
	e.mu.Unlock()

	out.PrefixBlocks = measureBlockTokens(markCacheBreak(prefixBoundaryBlocks(res.profile, clone, res.snap, res.count)), rules, res.count)
	out.BaseBlocks = measureBlockTokens(markCacheBreak(baseBoundaryBlocks(res.profile, clone, res.snap, res.count)), rules, res.count)
	out.Breakpoints = res.cacheCfg.Breakpoints
	out.PrefixTokens = tokensOfBlocks(out.PrefixBlocks)
	out.BaseTokens = tokensOfBlocks(out.BaseBlocks)
	out.PrefixHash = computeEntryPrefixHash(clone, res.snap, res.profile, res.count)
	out.PrefixMatched = out.PrefixHash != "" && out.PrefixHash == out.StoredPrefixHash
	if hintModeEnabled(res.cacheCfg.PromptCacheKey) && identityResolved(req.Connection) && out.PrefixHash != "" {
		out.PromptCacheKey = PromptCacheKey(res.key.ChatID, res.key.ProviderIdentity)
	}
	switch {
	case !out.Exists:
		out.Cold = true
		out.UnstableReason = "entry missing"
	case !out.Built:
		out.Cold = true
		out.UnstableReason = "entry not built"
	case out.Expired:
		out.Cold = true
		out.UnstableReason = "entry expired"
	case !out.PrefixMatched:
		out.Cold = true
		out.UnstableReason = "prefix changed"
	}
	return out, nil
}

// TouchCacheWarm refreshes the cache activity clocks of an entry whose prefix
// hash still matches. It never touches the built/dirty flags, the
// blocks, the prefix hash, or the response chain.
func (e *ScrollEngine) TouchCacheWarm(key EntryKey, expectedPrefixHash string, now int64) bool {
	expectedPrefixHash = strings.TrimSpace(expectedPrefixHash)
	if expectedPrefixHash == "" {
		return false
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	entry, ok := e.entries[key]
	if !ok || entry == nil {
		return false
	}
	if entry.deathAt > 0 && now > entry.deathAt {
		return false
	}
	if entry.prefixHash != expectedPrefixHash {
		return false
	}
	entry.cacheActivity = now
	if entry.deathSecs > 0 {
		entry.deathAt = now + int64(entry.deathSecs)*1000
	} else {
		entry.deathAt = 0
	}
	return true
}

// MarkCacheCold clears the entry's response chain and marks it dirty and
// unbuilt so the next pull performs its normal rebuild. The expected prefix
// hash must match, so a changed prefix is never acted on. The chat's other
// entries at the provider went idle with it and are marked too, so the rebuild
// does not take over one of their old prefixes.
func (e *ScrollEngine) MarkCacheCold(key EntryKey, expectedPrefixHash string, now int64) bool {
	expectedPrefixHash = strings.TrimSpace(expectedPrefixHash)
	if expectedPrefixHash == "" {
		return false
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	entry, ok := e.entries[key]
	if !ok || entry == nil {
		return false
	}
	if entry.prefixHash != expectedPrefixHash {
		return false
	}
	for _, other := range e.entries {
		if other.key.ChatID == key.ChatID && other.key.ProviderIdentity == key.ProviderIdentity {
			other.response = ResponseChain{}
			other.markStale(BuildExpired)
			other.built = false
		}
	}
	return true
}

// RecordResponse stores a provider response id on the exact entry that
// produced it, stamped with that entry's current prefix hash and main key.
func (e *ScrollEngine) RecordResponse(key EntryKey, responseID string) {
	responseID = strings.TrimSpace(responseID)
	if responseID == "" {
		return
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	targetKey, ok := e.entries[key]
	if !ok {
		// Tolerate an un-normalized caller key (empty profile/surface/group/
		// scope) by resolving the stable defaults and only updating a unique
		// matching entry. Different profiles or scope IDs never collide.
		profile := key.Profile.Normalized()
		surface := key.Surface
		if surface == "" {
			surface = SurfaceForProfile(profile)
		}
		grouping := key.Grouping
		if grouping == "" {
			grouping = NormalizedGrouping(grouping)
		}
		scope := key.ScopeID
		if scope == "" {
			scope = DefaultScopeID(profile)
		}
		normalized := key
		normalized.Profile = profile
		normalized.Surface = surface
		normalized.Grouping = grouping
		normalized.ScopeID = scope
		if entry, exists := e.entries[normalized]; exists {
			targetKey = entry
			ok = true
		} else {
			var matched []*entryState
			for k, entry := range e.entries {
				if k.ChatID != key.ChatID || k.ProviderIdentity != key.ProviderIdentity {
					continue
				}
				if k.Profile != profile || k.ScopeID != scope {
					continue
				}
				if key.Surface != "" && k.Surface != key.Surface {
					continue
				}
				if key.Grouping != "" && k.Grouping != key.Grouping {
					continue
				}
				matched = append(matched, entry)
			}
			if len(matched) == 1 {
				targetKey = matched[0]
				ok = true
			}
		}
	}
	if !ok {
		return
	}
	targetKey.response = ResponseChain{
		ResponseID: responseID,
		PrefixHash: targetKey.prefixHash,
		MainKey:    targetKey.mainKey,
	}
}

// CompressibleRows returns the rows of a chat whose compressed text a coming
// prompt can use. It is empty while the whole chat fits, and for a chat without
// a prompt since the start, so paid compression never runs on text that no
// prompt would read.
func (e *ScrollEngine) CompressibleRows(chatID string) map[string]bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	out := map[string]bool{}
	for key, entry := range e.entries {
		if key.ChatID != chatID || key.Profile == ProfileImageTextgen {
			continue
		}
		for id := range entry.compressibleRowIDs {
			out[id] = true
		}
	}
	return out
}

// ApplyChange maps a post-commit notification to entry invalidation.
func (e *ScrollEngine) ApplyChange(_ context.Context, change Change) {
	e.mu.Lock()
	defer e.mu.Unlock()
	targetAll := strings.TrimSpace(change.ChatID) == ""
	targets := func(entry *entryState) bool {
		return targetAll || entry.key.ChatID == change.ChatID
	}
	switch change.Kind {
	case ChangeAppended, ChangePartyFlow:
		return
	case ChangeSummary, ChangeCompression:
		// Derived text is an alternative for a row that may already be placed
		// verbatim. Only an entry that placed the row's derived text is stale;
		// any other entry picks the new text up at its next rebuild. Compressed
		// text can arrive at any time, so it counts only where compressed text
		// was already placed: a first arrival never costs a sent prefix.
		for _, entry := range e.entries {
			placed := entry.derivedRowIDs
			if change.Kind == ChangeCompression {
				placed = entry.compressedRowIDs
			}
			if targets(entry) && (change.RefID == "" || placed[change.RefID]) {
				markDirty(entry, BuildSummary)
			}
		}
		return
	case ChangeEdited, ChangeDeleted, ChangeReordered:
		// Rows after the built scroll section are read live on every pull, so
		// a regenerate, swipe, or late edit keeps the prefix. So does a late
		// move, or a failed regenerate that puts the replaced rows back; a row
		// that lands inside the section shifts it, which the next pull sees
		// (leadsRows). A deletion names
		// its oldest row; the scroll section covers a leading run of rows, so
		// nothing newer can be inside it when that row is not.
		unknown := change.RefID == "" && change.OldestTouched == ""
		for _, entry := range e.entries {
			if !targets(entry) {
				continue
			}
			if unknown || entry.prefixRowIDs[change.RefID] || entry.prefixRowIDs[change.OldestTouched] ||
				entry.appendedAfter(change.Tail) {
				markDirty(entry, BuildHistory)
			} else {
				entry.response = ResponseChain{}
			}
		}
		return
	case ChangeExtension, ChangeRowMarks:
		// Extension state renders in the volatile tail from the live snapshot
		// each pull; it never invalidates prefix, response chain, or rebuild.
		return
	case ChangeLorebook:
		// Every pull compares the live entries with what was sent.
		if change.Action == LorebookReplaced {
			for _, entry := range e.entries {
				markDirty(entry, BuildLore)
			}
		}
		return
	case ChangeSettings:
		for _, entry := range e.entries {
			if !targets(entry) {
				continue
			}
			if change.KeepsPrompt {
				entry.response = ResponseChain{}
			} else {
				markDirty(entry, BuildSettings)
			}
		}
		return
	case ChangeCard, ChangeParty:
		// Every pull compares the static section with what was sent.
		return
	default:
		for _, entry := range e.entries {
			if targets(entry) {
				markDirty(entry, BuildSettings)
			}
		}
	}
}

// appendedAfter reports whether lore or a quote joined for a message the cut
// removed. An append stands before the message that brought it, so one after the
// last kept row goes too.
func (e *entryState) appendedAfter(cut *TailCut) bool {
	return cut != nil && slices.ContainsFunc(e.loreAppends, func(b Block) bool {
		after := cmp.Or(b.after, e.prefixEndRowID)
		return after == cut.LastKept || slices.Contains(cut.Removed, after)
	})
}

func markDirty(entry *entryState, reason BuildReason) {
	entry.markStale(reason)
	entry.response.ResponseID = ""
}

// ForgetChat drops every entry for a chat.
func (e *ScrollEngine) ForgetChat(chatID string) {
	e.mu.Lock()
	defer e.mu.Unlock()
	for key := range e.entries {
		if key.ChatID == chatID {
			delete(e.entries, key)
		}
	}
	for scope := range e.cooldowns {
		if scope.chatID == chatID {
			delete(e.cooldowns, scope)
		}
	}
}

// EntryCount reports the number of live cache entries.
func (e *ScrollEngine) EntryCount() int {
	e.mu.Lock()
	defer e.mu.Unlock()
	return len(e.entries)
}

// ---------------------------------------------------------------------------
// Pull core

func (e *ScrollEngine) pullEntry(
	entry *entryState,
	snap Snapshot,
	req PullRequest,
	key EntryKey,
	profile ProfileKind,
	surface promptscope.Surface,
	grouping Grouping,
	mcw int,
	count func(string) int,
	cacheCfg resolvedCache,
) (Payload, error) {
	budgetCfg := connectionBudgetConfig(req.Connection)
	if !cotInForce(mcw, budgetCfg) {
		snap.COTInstruction, snap.PartyPrompts.COT, snap.UniversePrompts.COT = "", "", ""
	}
	rbt := ResolveRebuildTurns(budgetCfg, mcw)
	planMain := ResolveMain(req.Window.Main, snap.Rows, grouping, count)
	snap.state = newPromptState(snap.Extensions, planMain.History)
	snap.rolls = &rollTape{rand: e.rand}
	renderRules := RuntimeRenderRules(snap, profile)
	planMain.examples = planExamples(snap, profile, grouping, mcw, planMain, count)
	planMain.examples.addToMain(&planMain, snap.Rows, count)
	rawMainTokens := tokensOfBlocks(planMain.Blocks)
	planMain.Blocks = measureBlockTokens(planMain.Blocks, renderRules, count)
	planMain.CT += tokensOfBlocks(planMain.Blocks) - rawMainTokens

	// The first reason that holds is the one reported: a rebuild that was due
	// anyway is not blamed on room.
	var reason BuildReason
	rebuildFor := func(why BuildReason) {
		if reason == "" {
			reason = why
		}
	}
	pendingTokens := 0
	if !entry.built {
		rebuildFor(cmp.Or(entry.staleReason, BuildNew))
	} else {
		if entry.dirty {
			rebuildFor(cmp.Or(entry.staleReason, BuildSettings))
		}
		// Compared on every pull: an edit saved after an earlier pull read its
		// snapshot is not in that pull. A card edit that left the instructions
		// alone, such as one to its lorebook, keeps what was sent.
		if entry.ruleRevision != snap.RequestRuleRevision ||
			!entry.sameStatic(buildStaticBeforeLore(snap, surface, count)) ||
			!sameExamples(entry.examples, planMain.examples.examples) || entry.exampleSettings != snap.Scroll.Examples {
			rebuildFor(BuildSettings)
		}
		// The chat may have moved to another connection of the same model, or
		// be back at one whose limits changed meanwhile.
		if !entry.sameSizes(mcw, budgetCfg, encodingOf(req.Connection)) {
			rebuildFor(BuildSettings)
		}
		// A referenced main strips history from its row on. The volatile turns
		// are cut from the live rows on every pull, so only a frontier inside
		// the built scroll section needs a rebuild.
		if len(planMain.History) < entry.volatileStartIndex {
			rebuildFor(BuildHistory)
		}
		// The rows the scroll section covers must still lead the chat.
		if !entry.leadsRows(snap.Rows) {
			rebuildFor(BuildHistory)
		}
		pendingTokens = pendingCommittedTokens(snap.Rows, entry.lastSeenRowID, count, req.Window.Main)
		// Turn cadence RBT.
		currentGroups := len(GroupRows(snap.Rows, grouping))
		entry.turnsSinceRebuild = currentGroups - entry.groupsAtRebuild
		if entry.turnsSinceRebuild < 0 {
			entry.turnsSinceRebuild = 0
		}
		if rbt > 0 && entry.turnsSinceRebuild >= rbt {
			rebuildFor(BuildInterval)
		}
		// Overflow: projected payload with the new main and pending committed
		// rows exceeds MCW. The previous main is replaced (not additive) so a
		// committed main is never double-counted via pending.
		newMainTokens := tokensOfBlocks(planMain.Blocks)
		baseTokens := entry.totalTokens - entry.mainTokens
		if baseTokens < 0 {
			baseTokens = 0
		}
		if baseTokens+newMainTokens+pendingTokens > mcw {
			rebuildFor(BuildRoom)
		}
	}

	recall := recallRequest(entry, snap, profile, planMain)
	rebuilt := false
	var payload Payload
	failRebuild := func(err error) (Payload, error) {
		entry.built = false
		entry.dirty = true
		entry.staleReason = reason
		entry.response = ResponseChain{}
		return Payload{}, err
	}
	// A build divides the room before request rules run over the history and lore.
	// Rules that lengthen text make it run again with that growth set aside,
	// instead of losing turns out of the middle.
	rebuild := func() error {
		rebuilt = true
		build := func(growth int) error {
			if err := e.rebuildEntry(entry, snap, req, profile, surface, grouping, mcw, rbt, growth, planMain, count, renderRules); err != nil {
				return err
			}
			payload = e.buildPayload(entry, snap, req, key, profile, surface, grouping, planMain, count, cacheCfg, rebuilt, renderRules)
			return nil
		}
		growth := 0
		if err := build(growth); err != nil {
			return err
		}
		for range maxGrowthBuilds {
			over := payload.TotalTokens + payload.trimmedTokens - mcw
			if over <= 0 {
				return nil
			}
			fits := !payload.OverWindow() && payload.TotalTokens <= mcw
			// Whole turns leave the history, so a little less room may change
			// nothing.
			more := 2*growth + over
			if err := build(more); err != nil {
				if !fits {
					return err
				}
				// Nothing else can give way, so older turns do.
				return build(growth)
			}
			growth = more
		}
		return nil
	}
	if reason != "" {
		if err := rebuild(); err != nil {
			return failRebuild(err)
		}
	} else {
		needRebuildAfterAppend, err := e.rollAppendEntry(entry, snap, req.Window.Main, planMain.History, surface, mcw, count)
		if err != nil {
			return Payload{}, err
		}
		if needRebuildAfterAppend {
			reason = BuildLore
			if err := rebuild(); err != nil {
				return failRebuild(err)
			}
		} else {
			entry.dropOtherRecall(recall)
			newHash := computeEntryPrefixHash(entry, snap, profile, count)
			if newHash != entry.prefixHash {
				entry.prefixHash = newHash
				entry.response = ResponseChain{}
			}
			entry.mainKey = req.Window.Main.Key()
			entry.mainBlocks = append([]Block(nil), planMain.Blocks...)
			entry.mainTokens = tokensOfBlocks(planMain.Blocks)
			currentGroups := len(GroupRows(snap.Rows, grouping))
			entry.turnsSinceRebuild = currentGroups - entry.groupsAtRebuild
			if entry.turnsSinceRebuild < 0 {
				entry.turnsSinceRebuild = 0
			}
			entry.built = true
			entry.dirty = false
			entry.staleReason = ""
			candidate := e.buildPayload(entry, snap, req, key, profile, surface, grouping, planMain, count, cacheCfg, rebuilt, renderRules)
			if candidate.trimmed > 0 || candidate.OverWindow() || candidate.TotalTokens > mcw {
				// Growth (rows, living appends, transient/uncapped lorebook
				// references, or tail changes) pushed the payload over MCW:
				// rebuild and re-allocate inside MCW instead of accepting
				// silent overage, or a hole where trimming dropped turns
				// between the scroll section and the recent ones.
				reason = BuildRoom
				if err := rebuild(); err != nil {
					return failRebuild(err)
				}
			} else {
				payload = candidate
			}
		}
	}

	if rebuilt {
		if payload.OverWindow() || payload.TotalTokens > mcw {
			return Payload{}, apperr.Validation(
				overWindowErrorMessage(mcw, payload.TotalTokens, entry.report.Hard), "mcw")
		}
	}
	if entry.addRecall(recall, payload, planMain, renderRules, count) {
		quoted := e.buildPayload(entry, snap, req, key, profile, surface, grouping, planMain, count, cacheCfg, rebuilt, renderRules)
		if quoted.trimmed > 0 || quoted.OverWindow() || quoted.TotalTokens > mcw {
			entry.removeLoreAppendTag(recall.name)
		} else {
			payload = quoted
		}
	}
	entry.totalTokens = payload.TotalTokens
	entry.promptCacheKey = payload.PromptCacheKey
	payload.Build = &PromptBuild{
		Rebuilt:      rebuilt,
		Reason:       reason,
		ContextSize:  mcw,
		ContextLimit: req.Connection.InputLimit,
		Instructions: payload.Budget.Hard.Instructions,
		Lore:         payload.Budget.Hard.Lore,
	}
	return payload, nil
}

// measureBlockTokens returns blocks with token counts measured on the
// macro/regex-prepared text while keeping authored block text for the message
// renderer; blocks that prepare to empty text are dropped. It is used for the
// separate main blocks that payload assembly carries outside the profile plan.
func measureBlockTokens(blocks []Block, rules RenderRules, count func(string) int) []Block {
	if len(blocks) == 0 {
		return blocks
	}
	prepared := PrepareBlocks(blocks, rules, count)
	out := make([]Block, 0, len(blocks))
	for i, b := range blocks {
		if strings.TrimSpace(prepared[i].Text) == "" {
			if n := len(out); b.cacheBreak && n > 0 {
				out[n-1].cacheBreak = true
			}
			continue
		}
		b.Tokens = prepared[i].Tokens
		out = append(out, b)
	}
	return out
}

// pendingCommittedTokens estimates the tokens of committed rows newer than
// lastID that the next payload will include as history. Rows referenced by a
// MainTurnRefs main are represented by the main blocks and rows after the
// earliest referenced row are stripped, so neither is charged as pending.
func pendingCommittedTokens(rows []Row, lastID string, count func(string) int, main Main) int {
	newRows, _, ok := rowsAfter(rows, lastID, count)
	if !ok || len(newRows) == 0 {
		return 0
	}
	if normalizeMainKind(main.Kind) == MainTurnRefs {
		_, earliestIdx, valid := resolveMainRefs(rows, main.TurnIDs)
		if valid && earliestIdx >= 0 {
			start := len(rows) - len(newRows)
			limit := earliestIdx - start
			if limit <= 0 {
				return 0
			}
			if limit < len(newRows) {
				newRows = newRows[:limit]
			}
		}
	}
	total := 0
	for _, row := range newRows {
		total += countText(count, row.Text)
	}
	return total
}

// maxGrowthBuilds bounds the builds repeated for text that grows when rendered.
const maxGrowthBuilds = 8

// rebuildEntry divides the room anew. growth is room kept free for text that
// comes out longer than it was authored.
func (e *ScrollEngine) rebuildEntry(
	entry *entryState,
	snap Snapshot,
	req PullRequest,
	profile ProfileKind,
	surface promptscope.Surface,
	grouping Grouping,
	mcw int,
	rbt int,
	growth int,
	planMain ResolvedMain,
	count func(string) int,
	renderRules RenderRules,
) error {
	count = renderRules.expandedCount(count)
	budgetCfg := connectionBudgetConfig(req.Connection)
	staticBefore := buildStaticBeforeLore(snap, surface, count)
	// Lore is not chosen yet, so member descriptions count as not placed.
	tailBlocks := profileTailBlocks(snap, nil, profile, surface, count)
	staticIncluded := profileIncludesStaticPrefix(profile)
	loreIncluded := profileIncludesLore(profile)
	instructBase := growth + tokensOfBlocks(measureBlockTokens(tailBlocks, renderRules, count))
	if staticIncluded {
		instructBase += tokensOfBlocks(measureBlockTokens(staticBefore, renderRules, count))
	}

	eval := evaluateLoreRebuild(snap, surface, loreRows(snap.Rows, req.Window.Main), count, snap.rolls.replay(), mcw)
	sel := eval.selection
	var bakedBlock, transientBlock *Block
	setLoreBlocks := func() {
		if !loreIncluded {
			bakedBlock = nil
			transientBlock = nil
			return
		}
		bakedBlock = bakedLoreBlock(lore.RenderBaked(sel.Baked), count)
		transientBlock = transientLoreBlock(lore.RenderTransient(sel.Transient), count)
	}
	setLoreBlocks()
	loreTokens := selectionLoreTokens(sel, loreIncluded)
	ignoreTokens := selectionIgnoreTokens(sel, loreIncluded)

	ext := buildExtensionBlocks(snap, surface, count)

	resolvedCfg := resolveBudgetConfig(budgetCfg)
	configuredRounds := resolvedCfg.RecentRounds
	mrtEnd := planMain.MRTEnd
	if mrtEnd < 0 || mrtEnd > len(planMain.Groups) {
		mrtEnd = len(planMain.Groups)
	}
	initialRecent := configuredRounds
	if initialRecent > mrtEnd {
		initialRecent = mrtEnd
	}
	// Under pressure the recent rounds drop to half of the setting, rounded down.
	floorGroups := configuredRounds / 2
	if floorGroups > initialRecent {
		floorGroups = initialRecent
	}
	effectiveCT := currentTurnBudget(planMain, mcw)

	var extraWarnings []string
	loreTrimWarning := ""
	crossed := initialRecent
	var alloc historyAllocation
	var scrollBlocks []Block
	exampleRoom := 0
	examplesGone := planMain.examples.superseded(snap.Rows)
	examples := planMain.examples.without(examplesGone, snap.Rows)
	floorRecentTokens := recentRoundsTokens(planMain.Groups, mrtEnd, floorGroups, count)
	extTokens := 0
	for {
		// Extension state is trimmable; drop it before the mandatory content (with
		// that half of the recent rounds) no longer fits. The examples count as
		// mandatory and are only known after a division, so every round asks again.
		ext, _ = trimExtensionForBudget(ext, instructBase, effectiveCT, floorRecentTokens, ignoreTokens, mcw)
		extTokens = tokensOfBlocks(ext.Blocks)
		recentTok := recentRoundsTokens(planMain.Groups, mrtEnd, crossed, count)
		available := mcw - instructBase - extTokens - effectiveCT - recentTok
		if available < 0 {
			available = 0
		}
		if loreIncluded && loreTokens > available {
			sel = reselectLore(eval, count, mcw, available)
			setLoreBlocks()
			loreTokens = selectionLoreTokens(sel, loreIncluded)
			ignoreTokens = selectionIgnoreTokens(sel, loreIncluded)
			loreTrimWarning = fmt.Sprintf(
				"lore trimmed to fit the window: %d of %d tokens available", loreTokens, available)
		}
		cfgLoop := budgetCfg
		rounds := crossed
		cfgLoop.RecentRounds = &rounds
		instruct := instructBase + extTokens
		overage := 0
		if sel.Ceiling > 0 && loreTokens > sel.Ceiling {
			overage = loreTokens - sel.Ceiling
		}
		alloc = allocateHistory(planMain, count, mcw, cfgLoop, instruct, loreTokens, sel.Ceiling, overage)
		hardTotal := hardBlocksTotal(alloc.Report.Hard)
		if alloc.Report.HardError == "" && hardTotal <= mcw {
			// Which examples go along shows once the history is divided; their
			// room comes out of it.
			start := alloc.VolatileStartIndex
			scrollBlocks = examples.inScroll(alloc.ScrollBlocks, snap.Scroll.Examples.Mode, start, snap.Rows, count)
			more := exampleTokens(scrollBlocks) + tokensOfBlocks(examples.after(start, count)) - exampleRoom
			if more <= 0 {
				break
			}
			exampleRoom += more
			instructBase += more
			continue
		}
		if crossed > floorGroups {
			crossed--
			continue
		}
		mandatory := instruct + effectiveCT + ignoreTokens + recentTok
		if mandatory > mcw {
			return apperr.Validation(hardMinimumErrorMessage(
				mcw, instruct, effectiveCT, ignoreTokens, recentTok, configuredRounds), "mcw")
		}
		return apperr.Validation(overWindowErrorMessage(mcw, hardTotal, alloc.Report.Hard), "mcw")
	}
	if loreTrimWarning != "" {
		extraWarnings = append(extraWarnings, loreTrimWarning)
	}
	if crossed < initialRecent {
		extraWarnings = append(extraWarnings, fmt.Sprintf(
			"recent verbatim turns cut from %d to %d to fit the window", initialRecent, crossed))
	}

	staticBlocks := make([]Block, 0, len(staticBefore)+1)
	staticBlocks = append(staticBlocks, staticBefore...)
	if bakedBlock != nil && loreIncluded {
		staticBlocks = append(staticBlocks, *bakedBlock)
	}

	report := alloc.Report
	report.HardError = ""
	report.Warnings = mergeWarnings(report.Warnings, extraWarnings)
	entry.instructTokens = instructBase
	report.Hard.Instructions = instructBase + extTokens
	report.Hard.CurrentTurn = effectiveCT
	report.Hard.RecentRounds = recentRoundsTokens(planMain.Groups, mrtEnd, crossed, count)
	report.Hard.Lore = loreTokens
	report.Used.Lore = loreTokens
	round := recentRoundSize(planMain.Groups[:mrtEnd], count)
	if hint, tight := appendHint(report, round, req.Connection.InputLimit); tight {
		report.Hints = []BudgetHint{hint}
	}
	report.LoreCeiling = sel.Ceiling
	report.LoreDropped = append([]string(nil), sel.Dropped...)

	entry.staticBlocks = staticBlocks
	entry.scrollHistory = scrollBlocks
	entry.examples = planMain.examples.examples
	entry.exampleSettings = snap.Scroll.Examples
	entry.examplesGone = examplesGone
	entry.summaryRows = alloc.SummaryRows
	entry.loreAppends = nil
	entry.loreAppendNames = nil
	entry.loreAppendIgnore = nil
	entry.loreBakedEntries = append([]lore.Entry(nil), sel.Baked...)
	entry.loreTransientNames = loreEntryNames(sel.Transient)
	entry.loreFiredKeys = firedKeys(sel.Transient)
	entry.loreTransientRefs = nil
	if loreIncluded {
		entry.loreTransientRefs = loreRefs(sel.Transient)
	}
	entry.loreTransientDropped = nil
	entry.loreBakedTags = tagsOfLore(sel.Baked)
	entry.loreBakedTokens = sel.BakedTokens
	entry.loreRegularBakedTokens = sel.RegularBakedTokens
	entry.loreIgnoreTokens = ignoreTokens
	entry.loreBudget = sel.Ceiling
	entry.loreDropped = append([]string(nil), sel.Dropped...)
	entry.loreWarnings = append([]string(nil), sel.Warnings...)
	entry.loreDeferred = nil
	entry.loreAppendWarning = ""
	entry.transientBlocks = nil
	if transientBlock != nil && loreIncluded {
		entry.transientBlocks = []Block{*transientBlock}
	}
	entry.transientWarnings = nil
	entry.budget = budgetCfg
	entry.maxWindow = mcw
	entry.encoding = encodingOf(req.Connection)
	entry.rebuildTurns = rbt
	entry.report = report
	entry.lastSeenRowID = newestRowID(snap.Rows)
	if entry.lastSeenRowID == "" {
		entry.lastSeenRowID = snap.LastCommittedRowID
	}
	entry.volatileStartIndex = alloc.VolatileStartIndex
	entry.prefixRowIDs = make(map[string]bool, alloc.VolatileStartIndex)
	entry.prefixEndRowID = ""
	for _, row := range planMain.History[:alloc.VolatileStartIndex] {
		entry.prefixRowIDs[row.ID] = true
		entry.prefixEndRowID = row.ID
	}
	entry.derivedRowIDs = alloc.DerivedRowIDs
	entry.compressedRowIDs = alloc.CompressedRowIDs
	entry.compressibleRowIDs = alloc.CompressibleRowIDs
	entry.groupsAtRebuild = len(GroupRows(snap.Rows, grouping))
	entry.turnsSinceRebuild = 0
	entry.mainKey = req.Window.Main.Key()
	entry.mainBlocks = append([]Block(nil), planMain.Blocks...)
	entry.mainTokens = tokensOfBlocks(planMain.Blocks)
	entry.response = ResponseChain{}
	entry.built = true
	entry.dirty = false
	entry.staleReason = ""
	entry.sentLore = nil
	entry.passedOver = nil
	if loreIncluded {
		entry.recordPassedOver(eval.bakedCandidates, sel.Baked)
		for _, en := range sel.Baked {
			entry.recordSentLore(en)
		}
	}
	// After the placed lore is known: member info depends on it.
	entry.prefixHash = computeEntryPrefixHash(entry, snap, profile, count)
	entry.ruleRevision = snap.RequestRuleRevision
	entry.budget = budgetCfg
	return nil
}

func selectionLoreTokens(sel lore.Selection, included bool) int {
	if !included {
		return 0
	}
	return sel.BakedTokens + sel.TransientTokens
}

func selectionIgnoreTokens(sel lore.Selection, included bool) int {
	if !included {
		return 0
	}
	return sel.IgnoreTokens
}

func hardMinimumErrorMessage(mcw, instructions, ct, ignoreLore, recentFloor, configuredRounds int) string {
	total := instructions + ct + ignoreLore + recentFloor
	return fmt.Sprintf(
		"prompt cannot fit context window (MCW %d): mandatory content instructions %d + current turn %d + ignore_budget lore %d + recent verbatim turns %d (half of the setting of %d, rounded down) = %d tokens; reduce instructions, current turn, or ignore_budget lore, lower recent_rounds, or raise MCW",
		mcw, instructions, ct, ignoreLore, recentFloor, configuredRounds, total)
}

func overWindowErrorMessage(mcw, total int, hard BudgetHard) string {
	return fmt.Sprintf(
		"prompt exceeds context window (MCW %d): instructions %d + current turn %d + recent verbatim turns %d + lore %d = %d tokens",
		mcw, hard.Instructions, hard.CurrentTurn, hard.RecentRounds, hard.Lore, total)
}

// loreEntryName returns the diagnostic name for one lore entry: its Name,
// falling back to ID and tag for synthesized entries with a blank name.
func loreEntryName(e lore.Entry) string {
	return lore.EntryName(e)
}

func loreEntryNames(entries []lore.Entry) []string {
	out := make([]string, 0, len(entries))
	for _, e := range entries {
		out = append(out, loreEntryName(e))
	}
	return out
}

// firedKeys names the entries whose stay or cooldown starts with this pull.
func firedKeys(entries []lore.Entry) []string {
	var out []string
	for _, e := range entries {
		if (e.Cooldown > 0 || e.Sticky > 0) && !e.Staying {
			out = append(out, e.CooldownKey())
		}
	}
	return out
}

func uniqueStrings(in []string) []string {
	out := make([]string, 0, len(in))
	seen := make(map[string]bool, len(in))
	for _, s := range in {
		if seen[s] {
			continue
		}
		seen[s] = true
		out = append(out, s)
	}
	return out
}

func tagsOfLore(entries []lore.Entry) map[string]bool {
	out := make(map[string]bool, len(entries))
	for _, e := range entries {
		out[e.Tag()] = true
	}
	return out
}

func (e *entryState) hasLoreAppendTag(tag string) bool {
	for _, b := range e.loreAppends {
		if b.Name == tag {
			return true
		}
	}
	return false
}

func (e *entryState) addLoreAppend(block Block, name string, ignoreBudget bool) {
	e.loreAppends = append(e.loreAppends, block)
	e.response = ResponseChain{}
	e.loreAppendNames = append(e.loreAppendNames, name)
	if ignoreBudget {
		if e.loreAppendIgnore == nil {
			e.loreAppendIgnore = map[string]bool{}
		}
		e.loreAppendIgnore[block.Name] = true
	} else if e.loreAppendIgnore != nil {
		delete(e.loreAppendIgnore, block.Name)
	}
}

func (e *entryState) removeLoreAppendTag(tag string) {
	if len(e.loreAppends) == 0 {
		return
	}
	delete(e.loreAppendIgnore, tag)
	outBlocks := e.loreAppends[:0]
	outNames := e.loreAppendNames[:0]
	for i, b := range e.loreAppends {
		if b.Name == tag {
			e.response = ResponseChain{}
			continue
		}
		outBlocks = append(outBlocks, b)
		if i < len(e.loreAppendNames) {
			outNames = append(outNames, e.loreAppendNames[i])
		}
	}
	e.loreAppends = outBlocks
	e.loreAppendNames = outNames
}

// removeLoreUpdateAt removes the newest updated copy of an entry when it still
// stands after the row anchor, and reports whether it did.
func (e *entryState) removeLoreUpdateAt(tag, anchor string) bool {
	for i := len(e.loreAppends) - 1; i >= 0; i-- {
		b := e.loreAppends[i]
		if b.Name != tag {
			continue
		}
		if !b.update || b.after != anchor {
			return false
		}
		e.loreAppends = slices.Delete(e.loreAppends, i, i+1)
		if i < len(e.loreAppendNames) {
			e.loreAppendNames = slices.Delete(e.loreAppendNames, i, i+1)
		}
		e.response = ResponseChain{}
		return true
	}
	return false
}

func (e *entryState) regularAppendTokens() int {
	total := 0
	for _, b := range e.loreAppends {
		if e.loreAppendIgnore != nil && e.loreAppendIgnore[b.Name] {
			continue
		}
		total += b.Tokens
	}
	return total
}

// appendCapFor resolves the regular-append allowance through the single lore
// owner. ignore_budget usage is excluded from both the configured sides and
// the shared pool (regular rendered tokens only). Transient lore is chosen after
// the appends and takes what they leave, so it does not count here.
func appendCapFor(entry *entryState, settings LoreSettings, mcw int) int {
	cfg := loreBudgetConfig(mcw, settings)
	return lore.AppendCapFor(cfg, entry.loreBudget, entry.loreRegularBakedTokens, 0)
}

// makeAppendBlock builds one living append placed after the row anchor (""
// = directly after the scroll section).
func makeAppendBlock(entry lore.Entry, text, anchor string, count func(string) int) Block {
	return Block{
		Section: SectionVolatile, Source: SourceLorebookAppend, Name: entry.Tag(),
		Role: "system", Text: text, Tokens: countText(count, text), after: anchor,
	}
}

// reanchorLoreAppends moves appends whose anchor row was deleted to the next
// append's anchor, or to the end of the history, keeping append order.
func (e *entryState) reanchorLoreAppends(rows []Row, tail string) {
	next := tail
	for i := len(e.loreAppends) - 1; i >= 0; i-- {
		b := &e.loreAppends[i]
		if b.after != "" && rowIndexByID(rows, b.after) < 0 {
			b.after = next
		}
		next = b.after
	}
}

func (e *entryState) deferLoreAppend(name string) {
	for _, existing := range e.loreDeferred {
		if existing == name {
			return
		}
	}
	e.loreDeferred = append(e.loreDeferred, name)
	n := len(e.loreDeferred)
	plural := "entries"
	if n == 1 {
		plural = "entry"
	}
	e.loreAppendWarning = fmt.Sprintf("living lore append budget deferred %d %s: %s",
		n, plural, strings.Join(e.loreDeferred, ", "))
}

func (e *ScrollEngine) rollAppendEntry(
	entry *entryState,
	snap Snapshot,
	main Main,
	history []Row,
	surface promptscope.Surface,
	mcw int,
	count func(string) int,
) (bool, error) {
	entry.loreDeferred = nil
	entry.loreAppendWarning = ""

	entries := entry.keepSentNumbers(collectLoreEntries(snap, surface))
	scanRows := loreRows(snap.Rows, main)
	ctx := buildLoreContext(snap, surface, scanRows, count)
	// The same evaluation as a rebuild, so recursion agrees on both paths and
	// probability rolls once per pull.
	matches := lore.EvaluateSurface(entries, surface, ctx, snap.rolls.replay())
	settings := ResolveLoreSettings(snap.Scroll.Lore)

	// New appends follow the turns already sent, which keeps them cached.
	anchor := ""
	if len(history) > entry.volatileStartIndex {
		anchor = history[len(history)-1].ID
	}
	entry.reanchorLoreAppends(snap.Rows, anchor)

	if entry.updateSentLore(entries, surface, anchor, count) {
		return true, nil
	}

	// Entries that trigger and are not in the prompt yet append, in the priority
	// order of the evaluation. ignore_budget entries never compete for the cap.
	entry.dropFadedPassedOver(matches)
	triggered := make([]lore.Entry, 0, len(matches))
	for _, match := range matches {
		tag := match.Entry.Tag()
		if match.Placement == lore.PlacementTransient || entry.loreBakedTags[tag] || entry.hasLoreAppendTag(tag) ||
			entry.waitsForRebuild(match.Entry) {
			continue
		}
		triggered = append(triggered, match.Entry)
	}
	appendCap := appendCapFor(entry, settings, mcw)
	used := entry.regularAppendTokens()
	for _, en := range triggered {
		block := makeAppendBlock(en, lore.RenderAppendEntry(en), anchor, count)
		if appendCap >= 0 && !en.IgnoreBudget && used+block.Tokens > appendCap {
			entry.deferLoreAppend(loreEntryName(en))
			continue
		}
		entry.addLoreAppend(block, loreEntryName(en), en.IgnoreBudget)
		entry.recordSentLore(en)
		if !en.IgnoreBudget {
			used += block.Tokens
		}
	}
	if latest := newestRowID(snap.Rows); latest != "" {
		entry.lastSeenRowID = latest
	} else if snap.LastCommittedRowID != "" {
		entry.lastSeenRowID = snap.LastCommittedRowID
	}

	// Transient lore re-evaluates and re-rolls on every pull.
	e.refreshTransient(entry, matches, settings, snap.state, mcw, count)
	return false, nil
}

func (e *ScrollEngine) refreshTransient(
	entry *entryState,
	matches []lore.Match,
	settings LoreSettings,
	state *promptState,
	mcw int,
	count func(string) int,
) {
	var candidates []lore.Entry
	for _, match := range matches {
		if match.Placement != lore.PlacementTransient {
			continue
		}
		tag := match.Entry.Tag()
		if entry.loreBakedTags[tag] || entry.hasLoreAppendTag(tag) {
			continue
		}
		candidates = append(candidates, match.Entry.Filled(state.fill))
	}
	ceiling := entry.loreBudget
	if ceiling <= 0 && !(settings.Tokens == 0 && settings.Percent == 0) {
		ceiling = lore.LoreBudgetFor(mcw, settings.Tokens, settings.Percent)
	}
	unbounded := settings.AllowOverage || (settings.Tokens == 0 && settings.Percent == 0)
	targetCap := 0
	if !unbounded {
		targetCap = ceiling - entry.loreRegularBakedTokens - entry.regularAppendTokens()
		if targetCap < 0 {
			targetCap = 0
		}
	}
	sel := selectTransientCandidates(candidates, count, mcw, targetCap, unbounded)
	entry.loreTransientNames = loreEntryNames(sel.Transient)
	entry.loreFiredKeys = firedKeys(sel.Transient)
	entry.loreTransientRefs = loreRefs(sel.Transient)
	if len(sel.Dropped) > 0 {
		entry.loreTransientDropped = append([]string(nil), sel.Dropped...)
	} else {
		entry.loreTransientDropped = nil
	}
	entry.transientBlocks = nil
	if text := lore.RenderTransient(sel.Transient); strings.TrimSpace(text) != "" {
		if block := transientLoreBlock(text, count); block != nil {
			entry.transientBlocks = []Block{*block}
		}
	}
	warnings := append([]string(nil), sel.Warnings...)
	if len(sel.Dropped) > 0 {
		warnings = append(warnings, "transient reference budget dropped: "+strings.Join(sel.Dropped, ", "))
	}
	entry.transientWarnings = warnings
}

// ---------------------------------------------------------------------------
// Payload assembly

func (e *entryState) prefixBlocks() []Block {
	out := make([]Block, 0, len(e.staticBlocks)+len(e.scrollHistory))
	out = append(out, e.staticBlocks...)
	out = append(out, e.scrollHistory...)
	return out
}

// cacheablePrefixBlocks is prefixBlocks with the static section's cache breaks
// and one at the end of the whole prefix.
func (e *entryState) cacheablePrefixBlocks() []Block {
	return markCacheBreak(append(markStaticBreaks(e.staticBlocks), e.scrollHistory...))
}

func (e *entryState) loreBlocksForShort() []Block {
	var out []Block
	for _, b := range e.staticBlocks {
		if b.Source == SourceLorebookBaked {
			out = append(out, b)
		}
	}
	return out
}

func (e *entryState) shortHistoryBlocks(volatileTurns []Block) []Block {
	out := make([]Block, 0, len(e.scrollHistory)+len(volatileTurns))
	for _, b := range e.scrollHistory {
		if b.Source == SourceSummaryHead || b.Source == SourceChatTurn || b.Source == SourceCardExample {
			out = append(out, b)
		}
	}
	return append(out, volatileTurns...)
}

// buildVolatileTurnBlocks returns the turns after the scroll section with the
// living appends at their anchors and the examples before their rows. An append
// anchored to a row this request strips follows the last turn.
func buildVolatileTurnBlocks(entry *entryState, planMain ResolvedMain, profile ProfileKind, count func(string) int) []Block {
	history := planMain.History
	start := entry.volatileStartIndex
	if start < 0 || start > len(history) {
		start = len(history)
	}
	rows := history[start:]
	examples := planMain.examples.without(entry.examplesGone, history)
	var appends []Block
	if profileIncludesLore(profile) {
		appends = entry.loreAppends
	}
	out := make([]Block, 0, len(rows)+len(appends))
	// Appends keep their order: one anchored here brings any before it along.
	place := func(anchor string) {
		for i := len(appends) - 1; i >= 0; i-- {
			if appends[i].after == anchor {
				out = append(out, appends[:i+1]...)
				appends = appends[i+1:]
				return
			}
		}
	}
	place("")
	for i, row := range rows {
		out = append(out, examples.before(start+i, count)...)
		tok := countText(count, row.Text)
		out = append(out, Block{
			Section: SectionVolatile, Source: SourceChatTurn,
			Role: row.Role, TurnID: row.ID, Member: row.Member,
			Text: row.Text, Tokens: tok,
		})
		place(row.ID)
	}
	return append(append(out, appends...), examples.after(len(history), count)...)
}

func minimalLeadingPlan(profile ProfileKind, entry *entryState, snap Snapshot, count func(string) int) ProfilePlan {
	switch profile.Normalized() {
	case ProfilePartyShort:
		_, ppExample, ppProfile, ppMember, _ := partyPromptBlocks(snap, entry, count)
		return ProfilePlan{
			Kind: ProfilePartyShort, Surface: promptscope.Party,
			Pre: snap.PartyPrompts.Pre, Example: ppExample,
			Lore: entry.loreBlocksForShort(), Profile: ppProfile, MemberInfo: ppMember,
		}
	case ProfileUniverseShort:
		_, _, _, ppMember, _ := partyPromptBlocks(snap, entry, count)
		return ProfilePlan{
			Kind: ProfileUniverseShort, Surface: promptscope.Universe,
			Lore: entry.loreBlocksForShort(), MemberInfo: ppMember,
		}
	case ProfileImageTextgen:
		return ProfilePlan{
			Kind: ProfileImageTextgen, Surface: promptscope.User,
			Pre:      expandImageModel(snap.ImagePrompts.Pre, snap.ImageModel),
			Style:    expandImageModel(snap.ImagePrompts.Style, snap.ImageModel),
			Scenario: expandImageModel(snap.ImagePrompts.Scenario, snap.ImageModel),
		}
	default:
		return ProfilePlan{Kind: profile}
	}
}

func expandImageModel(text, model string) string {
	return macros.ExpandImageModel(text, model)
}

func profileLeadingBlocks(profile ProfileKind, entry *entryState, snap Snapshot, count func(string) int) []Block {
	plan := minimalLeadingPlan(profile, entry, snap, count)
	return plan.Blocks()
}

func computeEntryPrefixHash(entry *entryState, snap Snapshot, profile ProfileKind, count func(string) int) string {
	rev := snap.RequestRuleRevision
	switch profile.Normalized() {
	case ProfilePartyShort, ProfileUniverseShort, ProfileImageTextgen:
		leading := profileLeadingBlocks(profile, entry, snap, count)
		if len(leading) == 0 {
			return ""
		}
		return hashBlockSequence(leading, rev)
	default:
		return hashBlockSequence(entry.prefixBlocks(), rev)
	}
}

func (e *ScrollEngine) buildPayload(
	entry *entryState,
	snap Snapshot,
	req PullRequest,
	key EntryKey,
	profile ProfileKind,
	surface promptscope.Surface,
	grouping Grouping,
	planMain ResolvedMain,
	count func(string) int,
	cacheCfg resolvedCache,
	rebuilt bool,
	renderRules RenderRules,
) Payload {
	prefix := entry.cacheablePrefixBlocks()
	volatileTurns := buildVolatileTurnBlocks(entry, planMain, profile, count)
	transient := append([]Block(nil), entry.transientBlocks...)
	// Rolling history break: everything that changes per turn follows the
	// turns, so the next turn only appends after it.
	volatileTurns = markCacheBreak(volatileTurns)
	action := buildActionWriter(snap, surface, count)
	cardPost, scenPost, pbPost := buildPostBlocks(snap, surface, count)
	postInstructions := make([]Block, 0, len(cardPost)+len(scenPost))
	postInstructions = append(postInstructions, cardPost...)
	postInstructions = append(postInstructions, scenPost...)
	promptbookPost := pbPost

	hardWithoutExt := tokensOfBlocks(profileTailBlocks(snap, entry, profile, surface, count))
	if profileIncludesStaticPrefix(profile) {
		hardWithoutExt += tokensOfBlocks(entry.staticBlocks) - entry.loreBakedTokens
	}
	ext := buildExtensionBlocks(snap, surface, count)
	// The same instruction room as in the division of the last rebuild, so a
	// rebuild sends exactly the state it made room for.
	keptExt, extDropped := trimExtensionForBudget(ext, entry.instructTokens,
		entry.report.Hard.CurrentTurn, entry.report.Hard.RecentRounds,
		entry.report.Hard.Lore, entry.maxWindow)
	extensionWarning := ""
	if len(extDropped) > 0 {
		extensionWarning = "extension state trimmed to fit: dropped " + strings.Join(extDropped, ", ")
	}

	plan := ProfilePlan{
		Kind: profile, Surface: surface, Grouping: grouping,
		MaxWindow: entry.maxWindow, MainRef: req.Window.Main,
		RequestRuleRevision: snap.RequestRuleRevision,
	}
	_, ppExample, ppProfile, ppMember, ppPost := partyPromptBlocks(snap, entry, count)
	reactions, rHeader, rFooter, pacing, upPost, upPostName, final, finalName :=
		universeProfileBlocks(snap, surface, count)

	plan.Instructions = tailInstructions(snap, profile, surface, count)
	switch profile.Normalized() {
	case ProfileScene:
		plan.Prefix = prefix
		plan.Transient = transient
		plan.ActionWriter = action
		plan.WrappedTurns = volatileTurns
		plan.Extension = keptExt.Blocks
		plan.PostInstructions = postInstructions
		plan.PromptbookPost = promptbookPost
		plan.Narrator = snap.PartyPrompts.Narrator
		plan.COT = snap.COTInstruction
		plan.Final = strings.TrimSpace(snap.FinalInstruction)
		plan.BasePrefixHash = entry.prefixHash
		plan.TrimPrefix = len(prefix)
	case ProfilePartyPiggyback:
		plan.Prefix = prefix
		plan.Profile = ppProfile
		plan.Transient = transient
		plan.ActionWriter = action
		plan.Turns = volatileTurns
		plan.Extension = keptExt.Blocks
		plan.Pre = snap.PartyPrompts.Pre
		plan.COT = snap.PartyPrompts.COT
		plan.Example = ppExample
		plan.MemberInfo = ppMember
		plan.PostInstructions = postInstructions
		plan.PromptbookPost = promptbookPost
		plan.Post = ppPost
		plan.BasePrefixHash = entry.prefixHash
		plan.TrimPrefix = len(prefix) + len(ppProfile)
	case ProfilePartyShort:
		leading := profileLeadingBlocks(profile, entry, snap, count)
		plan.Pre = snap.PartyPrompts.Pre
		plan.COT = snap.PartyPrompts.COT
		plan.Example = ppExample
		plan.Lore = entry.loreBlocksForShort()
		plan.Profile = ppProfile
		plan.MemberInfo = ppMember
		plan.Transient = transient
		plan.ActionWriter = action
		plan.Turns = entry.shortHistoryBlocks(volatileTurns)
		plan.Extension = keptExt.Blocks
		plan.PostInstructions = postInstructions
		plan.PromptbookPost = promptbookPost
		plan.Post = ppPost
		plan.TrimPrefix = len(leading)
		plan.HashPrefix = len(leading)
		plan.BasePrefixHash = ""
	case ProfileUniverseParty:
		plan.Prefix = prefix
		plan.MemberInfo = ppMember
		plan.Transient = transient
		plan.ActionWriter = action
		plan.Turns = volatileTurns
		plan.Extension = keptExt.Blocks
		plan.Reactions = reactions
		plan.ReactionHeader = rHeader
		plan.ReactionFooter = rFooter
		plan.Pacing = pacing
		plan.Post = upPost
		plan.PostName = upPostName
		plan.COT = snap.UniversePrompts.COT
		plan.Final = final
		plan.FinalName = finalName
		plan.PostInstructions = postInstructions
		plan.PromptbookPost = promptbookPost
		plan.BasePrefixHash = entry.prefixHash
		plan.TrimPrefix = len(prefix)
	case ProfileUniverseShort:
		leading := profileLeadingBlocks(profile, entry, snap, count)
		plan.Lore = entry.loreBlocksForShort()
		plan.MemberInfo = ppMember
		plan.Transient = transient
		plan.ActionWriter = action
		plan.Turns = entry.shortHistoryBlocks(volatileTurns)
		plan.Extension = keptExt.Blocks
		plan.Reactions = reactions
		plan.ReactionHeader = rHeader
		plan.ReactionFooter = rFooter
		plan.Pacing = pacing
		plan.Post = upPost
		plan.PostName = upPostName
		plan.COT = snap.UniversePrompts.COT
		plan.Final = final
		plan.FinalName = finalName
		plan.PostInstructions = postInstructions
		plan.PromptbookPost = promptbookPost
		plan.TrimPrefix = len(leading)
		plan.HashPrefix = len(leading)
		plan.BasePrefixHash = ""
	case ProfileImageTextgen:
		leading := profileLeadingBlocks(profile, entry, snap, count)
		plan.Pre = expandImageModel(snap.ImagePrompts.Pre, snap.ImageModel)
		plan.Style = expandImageModel(snap.ImagePrompts.Style, snap.ImageModel)
		plan.Scenario = expandImageModel(snap.ImagePrompts.Scenario, snap.ImageModel)
		plan.Characters = snap.ImagePrompts.Characters
		plan.Focus = expandImageModel(snap.ImagePrompts.Focus, snap.ImageModel)
		plan.ImagePost = expandImageModel(snap.ImagePrompts.Post, snap.ImageModel)
		plan.ImageModel = snap.ImageModel
		plan.Turns = entry.shortHistoryBlocks(volatileTurns)
		plan.Extension = keptExt.Blocks
		plan.TrimPrefix = len(leading)
		plan.HashPrefix = len(leading)
		plan.BasePrefixHash = ""
	case ProfileDraft:
		plan.Prefix = prefix
		plan.Transient = transient
		plan.Turns = volatileTurns
		plan.Extension = keptExt.Blocks
		plan.BasePrefixHash = entry.prefixHash
		plan.TrimPrefix = len(prefix)
	default:
		plan.Prefix = prefix
		plan.Transient = transient
		plan.ActionWriter = action
		plan.Turns = volatileTurns
		plan.Extension = keptExt.Blocks
		plan.PostInstructions = postInstructions
		plan.PromptbookPost = promptbookPost
		plan.BasePrefixHash = entry.prefixHash
		plan.TrimPrefix = len(prefix)
	}

	// A party or reaction call answers the reply it reacts to: that reply closes
	// the history and the call's own instructions follow it, so the request
	// never ends on an assistant message (which providers continue or reject).
	mainInHistory := profileMainInHistory(profile)
	if mainInHistory {
		plan.Main = append([]Block(nil), planMain.Blocks...)
	}

	payload := BuildProfile(plan, ProfileOptions{
		ChatID: key.ChatID, Identity: key.ProviderIdentity, Count: count,
		Render: &renderRules,
	})
	payload.ChatID = key.ChatID
	payload.Profile = profile
	payload.Surface = surface
	payload.Grouping = grouping
	payload.ScopeID = key.ScopeID
	if !mainInHistory {
		payload.Main = append([]Block(nil), planMain.Blocks...)
	}
	payload.PrefixHash = entry.prefixHash
	currentMainKey := req.Window.Main.Key()
	payload.MainKey = currentMainKey
	// Hints: stable per-chat cache key; response id only when the same entry's
	// stored chain matches both current prefix and main key.
	if hintModeEnabled(cacheCfg.PromptCacheKey) && identityResolved(req.Connection) && entry.prefixHash != "" {
		payload.PromptCacheKey = PromptCacheKey(key.ChatID, key.ProviderIdentity)
	} else {
		payload.PromptCacheKey = ""
	}
	payload.PreviousResponseID = reusableResponseID(entry, cacheCfg, req.Connection, currentMainKey)
	payload.Breakpoints = cacheCfg.Breakpoints
	payload.MaxWindow = entry.maxWindow
	payload.TotalTokens = tokensOfBlocks(payload.Blocks) + tokensOfBlocks(payload.Main)

	var appendWarning []string
	if entry.loreAppendWarning != "" {
		appendWarning = []string{entry.loreAppendWarning}
	}
	var extWarn []string
	if extensionWarning != "" {
		extWarn = []string{extensionWarning}
	}
	budgetCopy := entry.report
	budgetCopy.Hints = append([]BudgetHint(nil), entry.report.Hints...)
	allWarnings := mergeWarnings(hintMessages(budgetCopy.Hints), entry.report.Warnings, entry.loreWarnings,
		entry.transientWarnings, appendWarning, extWarn, stateWarnings(snap.state, slices.Concat(entry.staticBlocks, exampleBlocks(entry.examples))), payload.Warnings)
	budgetCopy.Warnings = allWarnings
	budgetCopy.HardError = ""
	budgetCopy.LoreCeiling = entry.loreBudget
	// An entry the build had no room for may have joined since.
	loreDropped := slices.DeleteFunc(slices.Clone(entry.loreDropped), func(name string) bool {
		return slices.Contains(entry.loreAppendNames, name)
	})
	budgetCopy.LoreDropped = loreDropped
	budgetCopy.Hard.Instructions = hardWithoutExt + tokensOfBlocks(keptExt.Blocks) +
		exampleTokens(prefix) + exampleTokens(volatileTurns)
	if profileIncludesLore(profile) {
		budgetCopy.Hard.Lore = entry.loreBakedTokens + tokensOfBlocks(entry.transientBlocks) + tokensOfBlocks(entry.loreAppends)
	} else {
		budgetCopy.Hard.Lore = 0
	}
	budgetCopy.Used.Lore = budgetCopy.Hard.Lore
	budgetCopy.History = historyReport(slices.Concat(payload.Blocks, payload.Main), entry.summaryRows, snap.Rows)
	payload.Budget = &budgetCopy
	activationWarnings := mergeWarnings(entry.loreWarnings, entry.transientWarnings, appendWarning)
	payload.LoreActivation = &LoreActivation{
		Baked:     loreEntryNames(entry.loreBakedEntries),
		Transient: vals.CloneSliceNonNil(entry.loreTransientNames),
		Appends:   vals.CloneSliceNonNil(entry.loreAppendNames),
		Deferred:  vals.CloneSliceNonNil(entry.loreDeferred),
		Dropped:   uniqueStrings(append(slices.Clone(loreDropped), entry.loreTransientDropped...)),
		Budget:    entry.loreBudget,
		Used:      budgetCopy.Used.Lore,
		Warnings:  vals.CloneSliceNonNil(activationWarnings),
	}
	payload.Warnings = allWarnings
	payload.RebuildTurns = entry.rebuildTurns
	payload.TurnsSinceRebuild = entry.turnsSinceRebuild
	payload.Rebuilt = rebuilt
	payload.Cached = !rebuilt && entry.built
	return payload
}

func reusableResponseID(entry *entryState, cacheCfg resolvedCache, conn ConnectionSnapshot, currentMainKey string) string {
	if !responseChainEnabled(cacheCfg.PreviousResponseID) {
		return ""
	}
	if !identityResolved(conn) {
		return ""
	}
	if strings.TrimSpace(entry.response.ResponseID) == "" ||
		strings.TrimSpace(entry.response.PrefixHash) == "" {
		return ""
	}
	if strings.TrimSpace(entry.prefixHash) == "" {
		return ""
	}
	if entry.response.PrefixHash != entry.prefixHash {
		return ""
	}
	if entry.response.MainKey != currentMainKey {
		return ""
	}
	return entry.response.ResponseID
}
