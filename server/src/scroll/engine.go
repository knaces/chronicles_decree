// Manager + Engine: the ScrollCache Engine state machine.
//
// Ownership: chat writes raw rows; the background compressor writes
// compressed_text; this engine is READ-ONLY — it pulls chatlog rows,
// settings, and the universe card itself.
//
// Allocation is planned in two layers: this file keeps the engine contract and
// state, rebuild.go runs the pull cycle, allocate_budget.go fills the V/C/S
// buckets, and budget.go owns the pure arithmetic.
package scroll

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"strconv"
	"strings"
	"sync"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/lorebookmgr"
	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/promptbook"
	"chronicles-decree/server/src/promptscope"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/tokenizer"
	"chronicles-decree/server/src/universe"
	"chronicles-decree/server/src/user"
)

// Manager owns the per-session engines and the engine tunables.
type Manager struct {
	store      *storage.Manager
	universes  *universe.Manager
	apis       *api.Manager
	users      *user.Manager
	promptbook *promptbook.Manager
	characters *character.Manager
	lorebooks  *lorebookmgr.Manager
	secrets    secretAccounts

	// LorebookRand drives probability rolls. nil = math/rand/v2;
	// tests inject a deterministic source.
	LorebookRand func() float64

	// MaxWindow is the envelope default (MCW fallback) for tests/embedding.
	MaxWindow int

	// userDefaults supplies the base prompt configuration (instruction
	// grouping) and the profile Scroll fallback until a profile overrides it.
	userDefaults defaults.User
	// connectionDefaults is the shipped connection.scroll block used when a
	// resolved connection has no stored Scroll block.
	connectionDefaults defaults.ConnectionScroll

	mu        sync.Mutex
	engines   map[engineKey]*Engine
	lastSweep int64
}

// New builds the scroll manager. promptbooks/characters may be nil
// (references then resolve to nothing).
func New(store *storage.Manager, universes *universe.Manager, apis *api.Manager, users *user.Manager, promptbooks *promptbook.Manager, characters *character.Manager) *Manager {
	return &Manager{
		store: store, universes: universes, apis: apis, users: users,
		promptbook: promptbooks, characters: characters,
		MaxWindow: DefaultMaxWindow,
		engines:   map[engineKey]*Engine{},
	}
}

// SetLorebooks wires the unified lorebook manager. Without it, engines
// have no lorebook entries.
func (m *Manager) SetLorebooks(l *lorebookmgr.Manager) { m.lorebooks = l }

// SetDefaults wires the base prompt configuration (instruction
// grouping) and the profile Scroll fallback; a profile may override it per key.
func (m *Manager) SetDefaults(u defaults.User) { m.userDefaults = u }

// SetConnectionDefaults wires the shipped connection.scroll block used when a
// connection has no stored Scroll block.
func (m *Manager) SetConnectionDefaults(s defaults.ConnectionScroll) { m.connectionDefaults = s }

// secretAccounts resolves a secret's normalized account label. It is
// consumer-defined so scroll does not import the secrets package.
type secretAccounts interface {
	Account(ctx context.Context, name string) (string, error)
}

// engineKey scopes a cache entry to one chat + provider identity + surface
// payload + profile shape. Grouping is the effective allocator mode
// (full_round|party_rows), so a short party payload never shares state with
// the chat-default payload.
type engineKey struct {
	chatID   int64
	identity string
	surface  promptscope.Surface
	grouping string
	profile  ProfileKind
}

// connectionIdentity is the resolved provider cache identity, plus the
// connection row used to resolve the tokenizer/window for profile rendering.
type connectionIdentity struct {
	key    string
	connID int64
	rc     *api.ResolvedConnection
}

// SetSecrets wires the account resolver used by cache identity.
func (m *Manager) SetSecrets(s secretAccounts) { m.secrets = s }

// identityFor resolves the cache identity for a chat/connection. connID 0
// means the chat's active connection.
func (m *Manager) identityFor(ctx context.Context, chatID, connID int64) connectionIdentity {
	if m.apis == nil {
		return connectionIdentity{key: "unresolved"}
	}
	if connID == 0 {
		settings, err := m.store.GetUniverseSettings(ctx, chatID)
		if err != nil {
			return connectionIdentity{key: "unresolved"}
		}
		connID, _ = strconv.ParseInt(settings[chatsettings.Connection], 10, 64)
	}
	if connID < 1 {
		return connectionIdentity{key: "unresolved"}
	}
	rc, err := m.apis.ResolveConnection(ctx, connID)
	if err != nil {
		return connectionIdentity{key: "unresolved:" + strconv.FormatInt(connID, 10), connID: connID}
	}
	account := ""
	if rc.SecretName != "" && m.secrets != nil {
		if a, err := m.secrets.Account(ctx, rc.SecretName); err == nil {
			account = a
		}
	}
	return connectionIdentity{
		key:    rc.CacheKey(account, rc.ChatOptions()),
		connID: connID,
		rc:     &rc,
	}
}

// Open links a session to the ScrollCache. Engines are created lazily per
// connection identity on the first pull.
func (m *Manager) Open(chatID int64) error { return nil }

// ContextWindow pulls the default (user surface) payload for the chat's active
// connection.
func (m *Manager) ContextWindow(ctx context.Context, chatID int64) (Payload, error) {
	return m.Window(ctx, chatID, Window{})
}

// Window pulls one surface payload. Surface and grouping are the engine key;
// connID 0 means the chat's active connection. Main is the request's newest
// message; the engine key never includes it (the cache entry is per shape).
func (m *Manager) Window(ctx context.Context, chatID int64, req Window) (Payload, error) {
	surface := req.Surface
	if surface == "" {
		surface = promptscope.User
	}
	grouping := m.windowGrouping(ctx, req.Grouping)
	id := m.identityFor(ctx, chatID, req.ConnID)
	return m.engineFor(chatID, id, surface, grouping, req.Profile).contextWindow(ctx, m, req.Main)
}

// RenderProfile builds one engine-owned request shape: the exact block list,
// its token counts, the trimmed total, the stable prefix hash, and the
// reusable provider cache/response hints for that profile entry. It never
// pulls a context window; callers pass the base prefix they already have.
func (m *Manager) RenderProfile(ctx context.Context, chatID, connID int64, plan ProfilePlan) (Payload, error) {
	kind := plan.Kind.Normalized()
	surface := plan.Surface
	if surface == "" {
		surface = SurfaceForProfile(kind)
	}
	grouping := m.windowGrouping(ctx, plan.Grouping)
	id := m.identityFor(ctx, chatID, connID)
	e := m.engineFor(chatID, id, surface, grouping, kind)

	var counter tokenizer.Counter
	if id.rc != nil {
		counter = counterFor(id.rc)
	}
	var count func(string) int
	if counter != nil {
		count = counter.Count
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	if e.counter == nil {
		e.counter = counter
	}
	connScroll := m.connectionScroll(id.rc)
	e.refreshLifecycle(connScroll.Cache, time.Now().UnixMilli())
	payload := BuildProfile(plan, ProfileOptions{
		ChatID:           chatID,
		Identity:         id.key,
		Count:            count,
		Cache:            connScroll.Cache,
		StoredPrefixHash: e.responsePrefixHash,
		StoredResponseID: e.previousResponseID,
		StoredMainKey:    e.responseMainKey,
	})
	e.prefixHash = payload.PrefixHash
	return payload, nil
}

// windowGrouping resolves the effective allocator grouping. Empty means the
// chat default; a short-format request takes the configured party override.
func (m *Manager) windowGrouping(ctx context.Context, requested string) string {
	switch requested {
	case "":
		return m.turnGrouping(ctx)
	case GroupPartyRows:
		return m.partyTurnGrouping(ctx)
	default:
		return normalizeGrouping(requested)
	}
}

// Notify records a persisted chat change; every identity cache for the chat
// applies it on the next pull.
func (m *Manager) Notify(chatID int64, change Change) {
	for _, e := range m.chatEngines(chatID) {
		e.noteChange(change)
	}
}

// NotifyAll marks every OPEN engine dirty (full rebuild). Used for
// cross-chat inputs that change the static block — promptbook edits and
// user profile changes. It never creates engines: a session opened
// later reads fresh data anyway.
func (m *Manager) NotifyAll(change Change) {
	m.mu.Lock()
	engines := make([]*Engine, 0, len(m.engines))
	for _, e := range m.engines {
		engines = append(engines, e)
	}
	m.mu.Unlock()
	for _, e := range engines {
		e.noteChange(change)
	}
}

// Stale marks every cache for a chat stale. Closing a chat calls this so a
// later re-entry rebuilds instead of trusting an old provider cache.
func (m *Manager) Stale(chatID int64) {
	for _, e := range m.chatEngines(chatID) {
		e.mu.Lock()
		e.built = false
		e.dirtyFrom = -1
		e.previousResponseID = ""
		e.responsePrefixHash = ""
		e.mu.Unlock()
	}
}

// Forget drops a deleted session's caches.
func (m *Manager) Forget(chatID int64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for key := range m.engines {
		if key.chatID == chatID {
			delete(m.engines, key)
		}
	}
}

// RefreshActivity advances the cache clocks without a rebuild. Used by chat
// keepalives so an idle-but-open chat does not look like a new session.
func (m *Manager) RefreshActivity(chatID, ts int64) {
	now := time.Now().UnixMilli()
	for _, e := range m.chatEngines(chatID) {
		e.mu.Lock()
		e.lastActivity = ts
		e.cacheActivity = now
		e.mu.Unlock()
	}
}

func (m *Manager) chatEngines(chatID int64) []*Engine {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]*Engine, 0, 1)
	for key, e := range m.engines {
		if key.chatID == chatID {
			out = append(out, e)
		}
	}
	return out
}

// engineSweepInterval bounds the dead-engine scan; sweeping on every pull would
// make each pull O(number of engines).
const engineSweepInterval = time.Minute

// pruneDeadLocked drops engines whose cache death TTL has passed. Engines are
// read-only, so a pull already holding one finishes against it; the next pull
// for that identity starts from a fresh engine. deathAt = 0 means the death TTL
// is disabled, so the engine is kept until Forget.
func (m *Manager) pruneDeadLocked(now int64) {
	for key, e := range m.engines {
		e.mu.Lock()
		dead := e.deathAt > 0 && now > e.deathAt
		e.mu.Unlock()
		if dead {
			delete(m.engines, key)
		}
	}
}

func (m *Manager) engineFor(chatID int64, id connectionIdentity, surface promptscope.Surface, grouping string, profile ProfileKind) *Engine {
	key := engineKey{chatID: chatID, identity: id.key, surface: surface, grouping: grouping, profile: profile}
	m.mu.Lock()
	now := time.Now().UnixMilli()
	if now-m.lastSweep >= engineSweepInterval.Milliseconds() {
		m.pruneDeadLocked(now)
		m.lastSweep = now
	}
	e, ok := m.engines[key]
	if !ok {
		e = &Engine{chatID: chatID, identity: id.key, surface: surface, groupingMode: grouping}
		m.engines[key] = e
	}
	m.mu.Unlock()
	if id.connID > 0 {
		e.mu.Lock()
		if e.connID != id.connID {
			e.connID = id.connID
			e.built = false
			e.dirtyFrom = -1
		}
		e.mu.Unlock()
	}
	return e
}

// Engine is the per-session tracker (in-memory; rebuilt from the DB).
// It never writes to the DB.
type Engine struct {
	chatID       int64
	identity     string
	surface      promptscope.Surface
	groupingMode string
	connID       int64
	mu           sync.Mutex

	built       bool
	counter     tokenizer.Counter
	maxWindow   int // MCW: chat context max or connection context_size; 0 = default
	static      []Block
	staticRaw   []Block // pre-grouping static run (lore can be re-trimmed)
	post        []Block
	blocks      []Block
	totalTokens int
	scrollTurns int
	budget      BudgetReport
	budgetCfg   defaults.Budget

	// Cache lifecycle (milliseconds).
	cacheActivity      int64
	createdAt          int64
	deathAt            int64
	promptCacheKey     string
	previousResponseID string
	// responsePrefixHash is the prefix hash that produced previousResponseID.
	// An id is only reused while the cached prefix still matches; a rebuild or
	// any prefix change means the provider would continue a different
	// transcript, so the id is dropped instead.
	responsePrefixHash string
	prefixHash         string

	// Living lorebook state: tags baked into the consolidated static
	// block, append directives added since the last rebuild, transient
	// references refreshed every pull, and pending chat entry ids awaiting
	// re-evaluation.
	loreBaked       map[string]bool
	loreAppends     []Block
	loreTransient   []Block
	lorePending     map[int64]bool
	loreBakedTokens int
	loreBudget      int
	loreDropped     []string
	loreCapWarning  string

	loreAppendDeferred []string
	loreAppendWarning  string

	// Matched entries retained so compose can re-trim lore to fit after CT/MRT
	// are measured (LB starves last).
	loreBakedEntries     []lorebooks.Entry
	loreTransientEntries []lorebooks.Entry

	loreTransientDropped []string
	loreTransientWarning string

	// actionWriter is the optional model-facing instruction for an enabled
	// reply action block (the <db> command format). It is volatile.
	actionWriter []Block

	// grouping is the effective paired-delimiter config for this chat.
	grouping defaults.InstructGrouping

	// rebuildTurns is the effective RB (chat override or manager default).
	rebuildTurns int

	lastSeenID        int64
	lastActivity      int64
	turnsSinceRebuild int
	groupsAtRebuild   int
	turnGrouping      string
	dirtyFrom         int64 // 0 clean; >0 invalidate at id; -1 full

	// main is the pull's newest message (see Main). mainBlocks is what the
	// resolved main renders after history; mainKey gates previousResponseID
	// and never feeds the prefix hash.
	main       Main
	mainKey    string
	mainBlocks []Block
	// responseMainKey is the main key that produced previousResponseID.
	responseMainKey string
}

// noteChange records a notification (no DB work).
func (e *Engine) noteChange(change Change) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if change.Kind == ChangeAppended {
		return // rolling append
	}
	e.previousResponseID = ""
	if change.Kind == ChangeLorebook {
		// Compression changes the rendered baked text; append-only updates
		// cannot replace the old reference, so force a rebuild.
		if change.Action == LorebookCompressed {
			e.dirtyFrom = -1
			return
		}
		// Lorebook edits are appended as update directives; only a
		// baked-reference removal forces a rebuild (decided on the next
		// pull, once we know whether the entry is still active).
		if change.RefID > 0 {
			if e.lorePending == nil {
				e.lorePending = map[int64]bool{}
			}
			e.lorePending[change.RefID] = true
		}
		return
	}
	if change.OldestTouched <= 0 {
		e.dirtyFrom = -1
		return
	}
	if e.dirtyFrom == 0 || e.dirtyFrom > 0 && change.OldestTouched < e.dirtyFrom {
		e.dirtyFrom = change.OldestTouched
	}
	if e.dirtyFrom == -1 {
		e.dirtyFrom = change.OldestTouched
	}
}

// refreshPromptCache derives the provider cache key from the cached prefix
// (static + scroll) and the connection identity. A changed prefix starts a
// new key and drops the previous response id, because the provider cache
// cannot be continued across a different prefix.
func (e *Engine) refreshPromptCache(cache defaults.ScrollCache, rulesRevision string) {
	h := sha256.New()
	h.Write([]byte("rules:"))
	h.Write([]byte(rulesRevision))
	h.Write([]byte{0})
	for _, b := range e.static {
		h.Write([]byte(b.Section))
		h.Write([]byte{0})
		h.Write([]byte(b.Source))
		h.Write([]byte{0})
		h.Write([]byte(b.Text))
		h.Write([]byte{0})
	}
	for _, b := range e.blocks {
		if b.Section != SectionScroll {
			continue
		}
		h.Write([]byte(b.Section))
		h.Write([]byte{0})
		h.Write([]byte(b.Source))
		h.Write([]byte{0})
		h.Write([]byte(b.Text))
		h.Write([]byte{0})
	}
	sum := hex.EncodeToString(h.Sum(nil))
	e.prefixHash = sum
	if cache.PromptCacheKey == "off" {
		e.promptCacheKey = ""
	} else {
		e.promptCacheKey = "cd-" + shortHash(strconv.FormatInt(e.chatID, 10)+"|"+e.identity+"|"+sum)
	}
	if cache.PreviousResponseID == "off" {
		e.previousResponseID = ""
		e.responsePrefixHash = ""
	}
}

func shortHash(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:16])
}

// SetResponseID stores the provider response id on the surface/profile cache
// entry so the next call for the same shape can refresh the provider cache.
// Each profile keeps its own chain; a party or universe reaction never
// overwrites the scene id. The stored main key is the response-id gate: the id
// is only offered back for the exact same newest message.
func (m *Manager) SetResponseID(ctx context.Context, chatID int64, req Window, responseID string) {
	if strings.TrimSpace(responseID) == "" {
		return
	}
	surface := req.Surface
	if surface == "" {
		surface = promptscope.User
	}
	id := m.identityFor(ctx, chatID, req.ConnID)
	e := m.engineFor(chatID, id, surface, m.windowGrouping(ctx, req.Grouping), req.Profile)
	e.mu.Lock()
	e.previousResponseID = responseID
	e.responsePrefixHash = e.prefixHash
	e.responseMainKey = req.Main.Key()
	e.mu.Unlock()
}

// reusableResponseID returns the stored provider response id only when it was
// produced by the cached prefix and the same main message that are about to be
// sent. A rebuild, a prefix change, or a new newest message invalidates the
// id: reusing it would point the provider at a different transcript and can
// only waste or corrupt its cache.
func (e *Engine) reusableResponseID() string {
	if e.previousResponseID == "" || e.responsePrefixHash == "" ||
		e.responsePrefixHash != e.prefixHash ||
		e.responseMainKey != e.mainKey {
		return ""
	}
	return e.previousResponseID
}

// refreshLifecycle applies the cache TTL/death rules and advances the cache
// clocks. TTL is the provider-cache lifetime: an expired entry must drop its
// response id even when the prefix hash still matches, because the provider has
// likely evicted the chain. Death drops the whole derived state.
func (e *Engine) refreshLifecycle(cache defaults.ScrollCache, now int64) {
	if e.cacheActivity > 0 {
		if cache.DeathSecs > 0 &&
			now-e.cacheActivity > int64(cache.DeathSecs)*1000 {
			e.resetCache()
		} else if cache.TTLSecs > 0 &&
			now-e.cacheActivity > int64(cache.TTLSecs)*1000 {
			e.built = false
			e.dirtyFrom = -1
			e.previousResponseID = ""
			e.responsePrefixHash = ""
		}
	}
	e.cacheActivity = now
	if e.createdAt == 0 {
		e.createdAt = now
	}
	if cache.DeathSecs > 0 {
		e.deathAt = now + int64(cache.DeathSecs)*1000
	}
}

// recount recomputes token totals and the scroll turn count.
func (e *Engine) recount() {
	e.totalTokens = 0
	e.scrollTurns = 0
	for _, b := range e.blocks {
		e.totalTokens += b.Tokens
		if b.Section == SectionScroll && b.Source == SourceChatTurn {
			e.scrollTurns++
		}
	}
	for _, b := range e.mainBlocks {
		e.totalTokens += b.Tokens
	}
}

// snapshot returns a defensive copy of the payload.
// snapshot returns the current payload with its budget metadata.
func (e *Engine) snapshot(rb int) Payload {
	blocks := make([]Block, len(e.blocks))
	copy(blocks, e.blocks)
	maxWindow := e.maxWindow
	if maxWindow <= 0 {
		maxWindow = DefaultMaxWindow
	}
	budget := e.budget
	warnings := append([]string(nil), budget.Warnings...)
	if e.loreCapWarning != "" {
		warnings = append(warnings, e.loreCapWarning)
	}
	if e.loreTransientWarning != "" {
		warnings = append(warnings, e.loreTransientWarning)
	}
	if e.loreAppendWarning != "" {
		warnings = append(warnings, e.loreAppendWarning)
	}
	return Payload{
		Kind:               ProfileScene,
		Blocks:             blocks,
		Main:               append([]Block(nil), e.mainBlocks...),
		PrefixHash:         e.prefixHash,
		TotalTokens:        e.totalTokens,
		MaxWindow:          maxWindow,
		Budget:             &budget,
		Warnings:           warnings,
		LoreBakedTokens:    e.loreBakedTokens,
		LoreBudget:         e.loreBudget,
		LoreDropped:        e.loreDropped,
		LoreWarning:        e.loreCapWarning,
		RebuildTurns:       rb,
		TurnsSinceRebuild:  e.turnsSinceRebuild,
		PromptCacheKey:     e.promptCacheKey,
		PreviousResponseID: e.reusableResponseID(),
		MainKey:            e.mainKey,
	}
}

// count tokenizes with the connection counter (rune fallback).
func count(counter tokenizer.Counter, text string) int {
	if counter == nil {
		return len([]rune(text))
	}
	return counter.Count(text)
}

func tokensOf(blocks []Block) int {
	total := 0
	for _, b := range blocks {
		total += b.Tokens
	}
	return total
}

// maxTurnID returns the largest chatlog id (0 when empty).
func maxTurnID(turns []storage.ChatTurn) int64 {
	var max int64
	for _, t := range turns {
		if t.ID > max {
			max = t.ID
		}
	}
	return max
}
