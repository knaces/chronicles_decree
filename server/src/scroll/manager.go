// Manager + Engine: the ScrollCache Engine state machine.
//
// Ownership: chat writes raw rows; the background compressor writes
// compressed_text; this engine is READ-ONLY — it pulls chatlog rows,
// settings, and the universe card itself.
//
// Allocation follows spec §2/§3 walking back from the newest turn:
//
//	volatile tail   last 4 turns, verbatim
//	verbatim base   up to 8 turns / 12k tokens (floor 4k tokens)
//	middle buffer   up to RB turns / 12k tokens, compressed text preferred
//	summary head    everything older, joined chatlog.summary blocks
//
// Fill priority: verbatim → compressed middle → summaries. When over
// the window, the oldest middle/verbatim turns collapse into the
// summary head instead of being dropped.
package scroll

import (
	"context"
	"encoding/json"
	"errors"
	"math/rand/v2"
	"sort"
	"strconv"
	"strings"
	"sync"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/lorebookmgr"
	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/promptbook"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/tokenizer"
	"chronicles-decree/server/src/universe"
	"chronicles-decree/server/src/user"
)

// Allocation thresholds (spec §2 defaults).
const (
	// volatileTurns is the verbatim tail ("Latest Verbatim chat 4 turns").
	volatileTurns = 4
	// verbatimMaxTurns / verbatimMaxTokens bound the base window.
	verbatimMaxTurns  = 8
	verbatimMaxTokens = 12000
	// verbatimFloorTokens guarantees at least 4k tokens when enough
	// history exists (floor turns = 4).
	verbatimFloorTokens = 4000
	// middleMaxTokens bounds the LLMLingua-2 middle buffer.
	middleMaxTokens = 12000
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

	// Seams for recalculated material (no-op until the background
	// compressor / preplan summarizer land).
	Compressor Compressor
	Summarizer Summarizer

	// LorebookRand drives probability rolls. nil = math/rand/v2;
	// tests inject a deterministic source.
	LorebookRand func() float64

	// RebuildTurns (RB) and MaxWindow are the envelope defaults.
	RebuildTurns int
	MaxWindow    int

	mu      sync.Mutex
	engines map[int64]*Engine
}

// New builds the scroll manager. promptbooks/characters may be nil
// (references then resolve to nothing).
func New(store *storage.Manager, universes *universe.Manager, apis *api.Manager, users *user.Manager, promptbooks *promptbook.Manager, characters *character.Manager) *Manager {
	return &Manager{
		store: store, universes: universes, apis: apis, users: users,
		promptbook: promptbooks, characters: characters,
		Compressor: NoopCompressor{}, Summarizer: NoopSummarizer{},
		RebuildTurns: DefaultRebuildTurns, MaxWindow: DefaultMaxWindow,
		engines: map[int64]*Engine{},
	}
}

// SetLorebooks wires the unified lorebook manager. Without it, engines
// have no lorebook entries.
func (m *Manager) SetLorebooks(l *lorebookmgr.Manager) { m.lorebooks = l }

// Open links a session to a fresh scroll engine.
func (m *Manager) Open(chatID int64) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.engines[chatID] = &Engine{chatID: chatID}
	return nil
}

// ContextWindow pulls the stitched payload (refreshes first).
func (m *Manager) ContextWindow(ctx context.Context, chatID int64) (Payload, error) {
	return m.engine(chatID).contextWindow(ctx, m)
}

// Notify records a persisted chat change; the next pull applies it.
func (m *Manager) Notify(chatID int64, change Change) {
	m.engine(chatID).noteChange(change)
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

// Forget drops a deleted session's engine.
func (m *Manager) Forget(chatID int64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.engines, chatID)
}

// RefreshActivity advances the engine's same-session clock without a
// rebuild. Used by chat keepalives so an idle-but-open chat does not
// look like a new session.
func (m *Manager) RefreshActivity(chatID, ts int64) {
	m.mu.Lock()
	e := m.engines[chatID]
	m.mu.Unlock()
	if e == nil {
		return
	}
	e.mu.Lock()
	e.lastActivity = ts
	e.mu.Unlock()
}

func (m *Manager) engine(chatID int64) *Engine {
	m.mu.Lock()
	defer m.mu.Unlock()
	e, ok := m.engines[chatID]
	if !ok {
		e = &Engine{chatID: chatID}
		m.engines[chatID] = e
	}
	return e
}

// Engine is the per-session tracker (in-memory; rebuilt from the DB).
// It never writes to the DB.
type Engine struct {
	chatID int64
	mu     sync.Mutex

	built       bool
	counter     tokenizer.Counter
	maxWindow   int // connection context size override; 0 = use manager envelope
	static      []Block
	post        []Block
	blocks      []Block
	totalTokens int
	scrollTurns int

	// Living lorebook state: tags baked into the consolidated static
	// block, append directives added since the last rebuild, transient
	// references refreshed every pull, cooldown state, and pending chat
	// entry ids awaiting re-evaluation.
	loreBaked     map[string]bool
	loreAppends   []Block
	loreTransient []Block
	loreCooldown  map[string]int64
	lorePending   map[int64]bool

	// Chat state notes: the rendered static prefix is compared to detect
	// a rebuild, while volatile/transient notes refresh without one.
	stateStaticText string
	stateVolatile   []Block
	stateTransient  []Block
	stateDirty      bool

	lastSeenID        int64
	lastActivity      int64
	turnsSinceRebuild int
	groupsAtRebuild   int
	turnGrouping      string
	dirtyFrom         int64 // 0 clean; >0 invalidate at id; -1 full
}

// noteChange records a notification (no DB work).
func (e *Engine) noteChange(change Change) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if change.Kind == ChangeAppended {
		return // rolling append
	}
	if change.Kind == ChangeLorebook {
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
	if change.Kind == ChangeState {
		// State notes re-render in place; a static-placement edit is
		// detected on the next pull and rebuilds then.
		e.stateDirty = true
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

// contextWindow refreshes and returns the payload.
func (e *Engine) contextWindow(ctx context.Context, m *Manager) (Payload, error) {
	e.mu.Lock()
	defer e.mu.Unlock()

	activity, err := m.store.LastActivity(ctx, e.chatID)
	if err != nil {
		return Payload{}, err
	}
	e.turnGrouping = m.turnGrouping(ctx)
	turns, err := m.store.ListChatTurns(ctx, e.chatID)
	if err != nil {
		return Payload{}, err
	}
	groups := len(groupTurns(turns, e.turnGrouping))
	e.turnsSinceRebuild = groups - e.groupsAtRebuild
	if e.turnsSinceRebuild < 0 {
		e.turnsSinceRebuild = 0
	}
	newSession := e.built && activity > 0 && e.lastActivity > 0 &&
		activity-e.lastActivity > sessionGapSeconds

	needRebuild := !e.built || e.dirtyFrom != 0 || newSession ||
		e.turnsSinceRebuild >= m.RebuildTurns
	if needRebuild {
		if err := e.rebuild(ctx, m, activity); err != nil {
			return Payload{}, err
		}
	} else if err := e.rollAppend(ctx, m); err != nil {
		return Payload{}, err
	}
	return e.snapshot(m.RebuildTurns), nil
}

// rebuild re-derives everything from the DB: shared inputs first, then
// the ordered contributor list (see contributors.go), then allocation.
func (e *Engine) rebuild(ctx context.Context, m *Manager, activity int64) error {
	settings, err := m.store.GetUniverseSettings(ctx, e.chatID)
	if err != nil {
		return err
	}
	rc := resolveConnection(ctx, m, settings[chatsettings.Connection])
	var counter tokenizer.Counter
	var contextSize int
	if rc != nil {
		counter = counterFor(rc)
		contextSize = contextSizeOf(rc)
	}
	maxWindow := m.MaxWindow
	if contextSize > 0 {
		maxWindow = contextSize
	}

	// The profile feeds two static inputs: the chat-define block and the
	// user's promptbook references. Read it once.
	var profile user.Profile
	if m.users != nil {
		profile, err = m.users.Get(ctx)
		if err != nil {
			return err
		}
	}

	var card universe.Universe
	hasCard := false
	if m.universes != nil {
		card, hasCard = m.universes.Get(settings[chatsettings.Universe])
	}

	turns, err := m.store.ListChatTurns(ctx, e.chatID)
	if err != nil {
		return err
	}

	env := &rebuildEnv{
		chatID: e.chatID, settings: settings, counter: counter,
		profile: profile, card: card, hasCard: hasCard, turns: turns,
		instrToggles:  parseToggles(settings[SettingTogglesKey]),
		postToggles:   parseToggles(settings[SettingPostTogglesKey]),
		promptToggles: parseToggles(settings[SettingPromptbookTogglesKey]),
	}

	e.counter = counter
	e.maxWindow = maxWindow
	e.static = nil
	e.post = nil
	e.loreAppends = nil
	e.lorePending = nil
	e.stateDirty = false
	for _, c := range rebuildContributors {
		if err := c.contribute(ctx, m, e, env); err != nil {
			return err
		}
	}
	e.compose(turns, m.RebuildTurns)
	e.lastSeenID = maxTurnID(turns)
	e.lastActivity = activity
	e.turnsSinceRebuild = 0
	e.groupsAtRebuild = len(groupTurns(turns, e.turnGrouping))
	e.built = true
	e.dirtyFrom = 0
	return nil
}

// rollAppend pulls new rows, applies pending lorebook changes, appends
// newly triggered references, re-renders state notes, and recomposes.
func (e *Engine) rollAppend(ctx context.Context, m *Manager) error {
	turns, err := m.store.ListChatTurns(ctx, e.chatID)
	if err != nil {
		return err
	}

	// Pending lorebook edits: updates append a directive; deleting or
	// disabling a BAKED reference is the only path that rebuilds.
	if len(e.lorePending) > 0 {
		needRebuild, err := e.applyLoreChanges(ctx, m, turns)
		if err != nil {
			return err
		}
		if needRebuild {
			activity, err := m.store.LastActivity(ctx, e.chatID)
			if err != nil {
				return err
			}
			return e.rebuild(ctx, m, activity)
		}
	}

	latest := maxTurnID(turns)
	if latest > e.lastSeenID {
		newTurns := make([]storage.ChatTurn, 0, len(turns))
		for _, t := range turns {
			if t.ID > e.lastSeenID {
				newTurns = append(newTurns, t)
			}
		}
		if err := e.appendTriggers(ctx, m, newTurns); err != nil {
			return err
		}
		e.lastSeenID = latest
		if activity, err := m.store.LastActivity(ctx, e.chatID); err == nil {
			e.lastActivity = activity
		}
	}

	// State notes: a volatile-only edit re-renders in place; a
	// static-placement edit changes the cached prefix and rebuilds.
	if e.stateDirty {
		e.stateDirty = false
		settings, err := m.store.GetUniverseSettings(ctx, e.chatID)
		if err != nil {
			return err
		}
		static, volatile, transient := renderState(settings, e.counter)
		if stateText(static) != e.stateStaticText {
			activity, err := m.store.LastActivity(ctx, e.chatID)
			if err != nil {
				return err
			}
			return e.rebuild(ctx, m, activity)
		}
		e.stateVolatile = volatile
		e.stateTransient = transient
	}

	// Transient notes re-roll on every pull (regeneration rerolls).
	if err := e.refreshTransient(ctx, m); err != nil {
		return err
	}
	e.compose(turns, m.RebuildTurns)
	e.turnsSinceRebuild = len(groupTurns(turns, e.turnGrouping)) - e.groupsAtRebuild
	if e.turnsSinceRebuild < 0 {
		e.turnsSinceRebuild = 0
	}
	return nil
}

// appendTriggers adds references newly triggered by the appended turns.
// Only non-transient references that are not already baked and not
// already appended are inserted (spec: "new appends").
func (e *Engine) appendTriggers(ctx context.Context, m *Manager, newTurns []storage.ChatTurn) error {
	if len(newTurns) == 0 {
		return nil
	}
	entries, err := m.loadLoreEntries(ctx, e.chatID)
	if err != nil {
		return err
	}
	all, err := m.store.ListChatTurns(ctx, e.chatID)
	if err != nil {
		return err
	}
	loreCtx, err := m.loreContext(ctx, e.chatID, all, e.counter)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		tag := entry.Tag()
		if e.loreBaked[tag] || e.hasAppend(tag) {
			continue
		}
		if entry.Transient || entry.Probability > 0 {
			continue // refreshed in the transient section every pull
		}
		if !entry.Triggered(loreCtx, "") {
			continue
		}
		e.loreAppends = append(e.loreAppends, e.loreAppendBlock(entry, lorebooks.RenderAppend(entry)))
	}
	return nil
}

// applyLoreChanges consumes pending chat lorebook mutations. It returns
// true when the change requires a full rebuild (a baked reference was
// deleted or disabled). Edits of active references append an (Updated)
// directive instead of rebuilding.
func (e *Engine) applyLoreChanges(ctx context.Context, m *Manager, turns []storage.ChatTurn) (bool, error) {
	entries, err := m.loadLoreEntries(ctx, e.chatID)
	if err != nil {
		return false, err
	}
	byID := make(map[int64]lorebooks.Entry, len(entries))
	for _, entry := range entries {
		if entry.Home == lorebooks.HomeChat {
			byID[entry.ID] = entry
		}
	}
	loreCtx, err := m.loreContext(ctx, e.chatID, turns, e.counter)
	if err != nil {
		return false, err
	}
	for id := range e.lorePending {
		entry, ok := byID[id]
		tag := lorebooks.Tag(lorebooks.HomeChat, id)
		if !ok || !entry.Enabled {
			if e.loreBaked[tag] {
				e.lorePending = nil
				return true, nil
			}
			e.loreAppends = removeLoreTag(e.loreAppends, tag)
			continue
		}
		if entry.Transient || entry.Probability > 0 {
			continue // refreshed in the transient section every pull
		}
		switch {
		case e.loreBaked[tag] || e.hasAppend(tag):
			e.loreAppends = append(e.loreAppends,
				e.loreAppendBlock(entry, lorebooks.RenderUpdate(entry)))
		case entry.Triggered(loreCtx, ""):
			// Newly added/enabled while inactive: treat as a fresh trigger.
			e.loreAppends = append(e.loreAppends,
				e.loreAppendBlock(entry, lorebooks.RenderAppend(entry)))
		}
	}
	e.lorePending = nil
	return false, nil
}

// refreshTransient re-evaluates transient and probability references on
// every pull (regeneration re-rolls probability).
func (e *Engine) refreshTransient(ctx context.Context, m *Manager) error {
	entries, err := m.loadLoreEntries(ctx, e.chatID)
	if err != nil {
		return err
	}
	turns, err := m.store.ListChatTurns(ctx, e.chatID)
	if err != nil {
		return err
	}
	loreCtx, err := m.loreContext(ctx, e.chatID, turns, e.counter)
	if err != nil {
		return err
	}
	if e.loreCooldown == nil {
		e.loreCooldown = map[string]int64{}
	}
	var transient []lorebooks.Entry
	for _, match := range lorebooks.Evaluate(entries, loreCtx, m.lorebookRandFn(), e.loreCooldown) {
		if match.Placement == lorebooks.PlacementTransient {
			transient = append(transient, match.Entry)
		}
	}
	e.loreTransient = e.transientBlocks(transient)
	return nil
}

// transientBlocks renders the late transient section, ordered by
// priority (lorebooks.RenderTransient owns the order).
func (e *Engine) transientBlocks(entries []lorebooks.Entry) []Block {
	if len(entries) == 0 {
		return nil
	}
	text := lorebooks.RenderTransient(entries)
	if text == "" {
		return nil
	}
	tokens := count(e.counter, text)
	for _, entry := range entries {
		if entry.IgnoreBudget {
			tokens = 0
			break
		}
	}
	return []Block{{
		Section: SectionTransient, Source: SourceLorebookTransient, Name: "transient",
		Role: "system", Text: text, Tokens: tokens,
	}}
}

// loreAppendBlock renders a living reference append (scroll block).
func (e *Engine) loreAppendBlock(entry lorebooks.Entry, text string) Block {
	tokens := count(e.counter, text)
	if entry.IgnoreBudget {
		tokens = 0
	}
	return Block{
		Section: SectionScroll, Source: SourceLorebookAppend, Name: entry.Tag(),
		Role: "system", Text: text, Tokens: tokens,
	}
}

func (e *Engine) hasAppend(tag string) bool {
	for _, b := range e.loreAppends {
		if b.Name == tag {
			return true
		}
	}
	return false
}

// compose rebuilds the payload: static → scroll (summary head, middle,
// verbatim base, lorebook appends) → transient references → state notes
// → volatile (turns closest to the model) → post instructions.
func (e *Engine) compose(turns []storage.ChatTurn, rb int) {
	maxWindow := e.maxWindow
	if maxWindow <= 0 {
		maxWindow = DefaultMaxWindow
	}
	overhead := tokensOf(e.static) + tokensOf(e.post) +
		tokensOf(e.loreTransient) + tokensOf(e.loreAppends) +
		tokensOf(e.stateVolatile) + tokensOf(e.stateTransient)

	scrollBlocks, volatileTurnBlocks, summaryText := allocateTurnsFor(
		turns, e.counter, maxWindow, rb, overhead, e.turnGrouping)

	e.blocks = make([]Block, 0,
		len(e.static)+len(scrollBlocks)+len(e.loreAppends)+
			len(e.loreTransient)+len(e.stateVolatile)+len(e.stateTransient)+
			len(volatileTurnBlocks)+len(e.post))
	e.blocks = append(e.blocks, e.static...)
	e.blocks = append(e.blocks, scrollBlocks...)
	e.blocks = append(e.blocks, e.loreAppends...)
	e.blocks = append(e.blocks, e.loreTransient...)
	e.blocks = append(e.blocks, e.stateTransient...)
	e.blocks = append(e.blocks, e.stateVolatile...)
	e.blocks = append(e.blocks, volatileTurnBlocks...)
	e.blocks = append(e.blocks, e.post...)
	_ = summaryText // embedded in scrollBlocks
	e.recount()
}

// Logical turn grouping modes for ScrollCache allocation.
const (
	GroupFullRound = "full_round"
	GroupPartyRows = "party_rows"
)

func (m *Manager) turnGrouping(ctx context.Context) string {
	if m.users == nil {
		return GroupFullRound
	}
	profile, err := m.users.Get(ctx)
	if err != nil || profile.Config == nil {
		return GroupFullRound
	}
	section, ok := profile.Config["scroll"].(map[string]any)
	if !ok {
		return GroupFullRound
	}
	if mode, _ := section["turn_grouping"].(string); mode == GroupPartyRows {
		return GroupPartyRows
	}
	return GroupFullRound
}

// groupTurns collapses chatlog rows into logical turns. In full_round
// mode a logical turn is one user prompt plus all replies until the next
// user prompt. In party_rows mode consecutive user/party rows group
// together and main/system rows form singleton groups.
func groupTurns(turns []storage.ChatTurn, mode string) [][]storage.ChatTurn {
	if len(turns) == 0 {
		return nil
	}
	var groups [][]storage.ChatTurn
	var current []storage.ChatTurn
	flush := func() {
		if len(current) > 0 {
			groups = append(groups, current)
			current = nil
		}
	}
	if mode == GroupPartyRows {
		for _, t := range turns {
			isPartyOrUser := t.Role == "user" || (t.Member != nil && *t.Member > 0)
			if isPartyOrUser {
				current = append(current, t)
			} else {
				flush()
				groups = append(groups, []storage.ChatTurn{t})
			}
		}
		flush()
		return groups
	}
	for _, t := range turns {
		if t.Role == "user" && len(current) > 0 {
			flush()
		}
		current = append(current, t)
	}
	flush()
	return groups
}

func groupTokens(group []storage.ChatTurn, counter tokenizer.Counter, compressed bool) int {
	total := 0
	for _, t := range group {
		if compressed {
			total += count(counter, middleText(t))
		} else {
			total += count(counter, t.Text)
		}
	}
	return total
}

func flattenGroups(groups [][]storage.ChatTurn) []storage.ChatTurn {
	out := make([]storage.ChatTurn, 0)
	for _, group := range groups {
		out = append(out, group...)
	}
	return out
}

// allocateTurns applies the spec allocation to the history.
//
// Returns scroll-section blocks (summary head → middle → verbatim base),
// volatile-section turn blocks (last 4), and the summary text used.
func allocateTurns(turns []storage.ChatTurn, counter tokenizer.Counter, maxWindow, rb, overhead int) ([]Block, []Block, string) {
	return allocateTurnsFor(turns, counter, maxWindow, rb, overhead, GroupFullRound)
}

// allocateTurnsFor applies allocation over logical turns. The last four
// logical turns are volatile; verbatim/middle limits count groups, not
// raw chatlog rows.
func allocateTurnsFor(turns []storage.ChatTurn, counter tokenizer.Counter, maxWindow, rb, overhead int, mode string) ([]Block, []Block, string) {
	groups := groupTurns(turns, mode)
	n := len(groups)
	volStart := n - volatileTurns
	if volStart < 0 {
		volStart = 0
	}
	older := groups[:volStart]
	volatile := flattenGroups(groups[volStart:])

	// 1. Verbatim base from the end of the older history.
	var verbatim [][]storage.ChatTurn // chronological
	vbTokens := 0
	for i := len(older) - 1; i >= 0 && len(verbatim) < verbatimMaxTurns; i-- {
		group := older[i]
		tok := groupTokens(group, counter, false)
		if vbTokens+tok > verbatimMaxTokens {
			break
		}
		verbatim = append(verbatim, group)
		vbTokens += tok
	}
	// Floor: keep pulling older groups until the 4k floor is met.
	verbatimStart := len(older) - len(verbatim)
	for i := verbatimStart - 1; i >= 0 && vbTokens < verbatimFloorTokens; i-- {
		group := older[i]
		tok := groupTokens(group, counter, false)
		if vbTokens+tok > verbatimMaxTokens {
			break
		}
		verbatim = append(verbatim, group)
		vbTokens += tok
	}
	reverseGroups(verbatim)

	// 2. Middle buffer directly older than the verbatim base.
	middleEnd := len(older) - len(verbatim) // exclusive
	var middle [][]storage.ChatTurn
	middleTokens := 0
	for i := middleEnd - 1; i >= 0 && len(middle) < rb; i-- {
		group := older[i]
		tok := groupTokens(group, counter, true)
		if middleTokens+tok > middleMaxTokens {
			break
		}
		middle = append(middle, group)
		middleTokens += tok
	}
	reverseGroups(middle)
	middleStart := middleEnd - len(middle)

	// 3. Everything older (and overflow) becomes the summary head.
	summaryGroups := append([][]storage.ChatTurn{}, older[:middleStart]...)

	// Budget: collapse oldest middle → verbatim → summary while over.
	total := func() int {
		return overhead + groupListTokens(middle, counter, true) +
			groupListTokens(verbatim, counter, false) +
			count(counter, joinSummaries(flattenGroups(summaryGroups))) +
			countVolatile(volatile, counter)
	}
	for total() > maxWindow {
		switch {
		case len(middle) > 0:
			summaryGroups = append(summaryGroups, middle[0])
			middle = middle[1:]
		case len(verbatim) > 0:
			summaryGroups = append(summaryGroups, verbatim[0])
			verbatim = verbatim[1:]
		default:
			// Nothing left to trim (static/post/volatile exceed the
			// window). Keep the payload as-is.
			maxWindow = 0
		}
		if maxWindow == 0 && len(middle) == 0 && len(verbatim) == 0 {
			break
		}
	}

	summaryText := joinSummaries(flattenGroups(summaryGroups))
	var blocks []Block
	if summaryText != "" {
		blocks = append(blocks, Block{
			Section: SectionScroll, Source: SourceSummaryHead, Name: "summary",
			Role: "system", Text: summaryText, Tokens: count(counter, summaryText),
		})
	}
	for _, group := range middle {
		for _, t := range group {
			text := middleText(t)
			block := turnBlock(t, text, count(counter, text), SectionScroll)
			block.Compressed = turnCompressed(t)
			blocks = append(blocks, block)
		}
	}
	for _, group := range verbatim {
		for _, t := range group {
			blocks = append(blocks, turnBlock(t, t.Text, count(counter, t.Text), SectionScroll))
		}
	}

	volBlocks := make([]Block, 0, len(volatile))
	for _, t := range volatile {
		volBlocks = append(volBlocks, turnBlock(t, t.Text, count(counter, t.Text), SectionVolatile))
	}
	return blocks, volBlocks, summaryText
}

func reverseGroups(groups [][]storage.ChatTurn) {
	for i, j := 0, len(groups)-1; i < j; i, j = i+1, j-1 {
		groups[i], groups[j] = groups[j], groups[i]
	}
}

func groupListTokens(groups [][]storage.ChatTurn, counter tokenizer.Counter, compressed bool) int {
	total := 0
	for _, group := range groups {
		total += groupTokens(group, counter, compressed)
	}
	return total
}

func turnBlock(t storage.ChatTurn, text string, tok int, section Section) Block {
	return Block{
		Section: section, Source: SourceChatTurn,
		Role: t.Role, TurnID: t.ID, Member: t.Member,
		Text: text, Tokens: tok,
	}
}

// middleText prefers the background compressor's output.
func middleText(t storage.ChatTurn) string {
	if turnCompressed(t) {
		return *t.CompressedText
	}
	return t.Text
}

// turnCompressed reports whether the middle buffer used compressed text.
func turnCompressed(t storage.ChatTurn) bool {
	return t.Compressed && t.CompressedText != nil && *t.CompressedText != ""
}

func joinSummaries(turns []storage.ChatTurn) string {
	var parts []string
	for _, t := range turns {
		if t.Summary != nil {
			if s := strings.TrimSpace(*t.Summary); s != "" {
				parts = append(parts, s)
			}
		}
	}
	return strings.Join(parts, "\n")
}

func countVolatile(turns []storage.ChatTurn, counter tokenizer.Counter) int {
	total := 0
	for _, t := range turns {
		total += count(counter, t.Text)
	}
	return total
}

func tokensOf(blocks []Block) int {
	total := 0
	for _, b := range blocks {
		total += b.Tokens
	}
	return total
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
}

// snapshot returns a defensive copy of the payload.
// snapshot returns the current payload with its window budget metadata.
func (e *Engine) snapshot(rb int) Payload {
	blocks := make([]Block, len(e.blocks))
	copy(blocks, e.blocks)
	maxWindow := e.maxWindow
	if maxWindow <= 0 {
		maxWindow = DefaultMaxWindow
	}
	return Payload{
		Blocks:            blocks,
		TotalTokens:       e.totalTokens,
		MaxWindow:         maxWindow,
		RebuildTurns:      rb,
		TurnsSinceRebuild: e.turnsSinceRebuild,
	}
}

// count tokenizes with the connection counter (rune fallback).
func count(counter tokenizer.Counter, text string) int {
	if counter == nil {
		return len([]rune(text))
	}
	return counter.Count(text)
}

// resolveConnection resolves a connection id from settings (nil when
// unset/unresolvable).
func resolveConnection(ctx context.Context, m *Manager, connRaw string) *api.ResolvedConnection {
	if m.apis == nil {
		return nil
	}
	id, err := strconv.ParseInt(connRaw, 10, 64)
	if err != nil || id < 1 {
		return nil
	}
	rc, err := m.apis.ResolveConnection(ctx, id)
	if err != nil {
		return nil
	}
	return &rc
}

// counterFor builds the tokenizer for a resolved connection.
func counterFor(rc *api.ResolvedConnection) tokenizer.Counter {
	counter, err := tokenizer.ForConnection(*rc)
	if err != nil {
		return nil
	}
	return counter
}

// contextSizeOf reads ChatOptions.context_size (0 = unset/unlimited).
func contextSizeOf(rc *api.ResolvedConnection) int {
	raw, ok := rc.Params[api.SectionChat]
	if !ok || raw == nil {
		return 0
	}
	b, err := json.Marshal(raw)
	if err != nil {
		return 0
	}
	var opts api.ChatOptions
	if err := json.Unmarshal(b, &opts); err != nil {
		return 0
	}
	return opts.ContextSize
}

// parseToggles decodes a stored toggle map.
func parseToggles(raw string) map[string]bool {
	out := map[string]bool{}
	if strings.TrimSpace(raw) == "" {
		return out
	}
	_ = json.Unmarshal([]byte(raw), &out)
	return out
}

// enabled resolves a toggle override against the default.
func enabled(overrides map[string]bool, name string, def bool) bool {
	if v, ok := overrides[name]; ok {
		return v
	}
	return def
}

// promptbookRefs extracts user-supplied promptbook references from the
// profile config (config.promptbook: ["name", ...]). Tolerant of junk.
func promptbookRefs(config map[string]any) []string {
	raw, ok := config["promptbook"]
	if !ok || raw == nil {
		return nil
	}
	switch v := raw.(type) {
	case []string:
		return v
	case []any:
		out := make([]string, 0, len(v))
		for _, item := range v {
			if s, ok := item.(string); ok {
				out = append(out, s)
			}
		}
		return out
	default:
		return nil
	}
}

// chatPromptRefs reads the chat-scoped promptbook refs JSON array
// stored by the chat session manager. Malformed values are ignored.
func chatPromptRefs(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var refs []string
	if err := json.Unmarshal([]byte(raw), &refs); err != nil {
		return nil
	}
	return refs
}

// mergeRefs concatenates reference lists, trimming and deduping by name
// (first occurrence wins).
func mergeRefs(groups ...[]string) []string {
	var out []string
	seen := map[string]bool{}
	for _, group := range groups {
		for _, raw := range group {
			name := strings.TrimSpace(raw)
			if name == "" || seen[name] {
				continue
			}
			seen[name] = true
			out = append(out, name)
		}
	}
	return out
}

// partyConfigView is the subset of party.config the payload needs
// (scroll cannot import chat).
type partyConfigView struct {
	Enabled *bool `json:"enabled"`
}

// partyParticipants loads enabled, resolvable NPC members in id order.
func (m *Manager) partyParticipants(ctx context.Context, chatID int64) ([]character.Participant, error) {
	if m.characters == nil {
		return nil, nil
	}
	roster, err := m.store.ListPartyMembers(ctx, chatID)
	if err != nil {
		return nil, err
	}
	participants := make([]character.Participant, 0, len(roster))
	for _, p := range roster {
		if p.ID == 0 || p.Persona < 1 {
			continue
		}
		var cfg partyConfigView
		if strings.TrimSpace(p.Config) != "" {
			_ = json.Unmarshal([]byte(p.Config), &cfg) // tolerate bad blobs
		}
		if cfg.Enabled != nil && !*cfg.Enabled {
			continue
		}
		ch, err := m.characters.Get(ctx, p.Persona)
		if errors.Is(err, storage.ErrNotFound) {
			continue // dangling persona: skip
		}
		if err != nil {
			return nil, err
		}
		participants = append(participants, character.Participant{Character: ch})
	}
	return participants, nil
}

// partyCastBlock renders the consolidated "# Party" participant block.
// Normal generation uses names only; descriptions/notes are character
// lorebook entries in the reference blocks.
func (m *Manager) partyCastBlock(ctx context.Context, chatID int64, counter tokenizer.Counter) (*Block, error) {
	participants, err := m.partyParticipants(ctx, chatID)
	if err != nil || len(participants) == 0 {
		return nil, err
	}
	text := character.RenderPartyNames(participants)
	if text == "" {
		return nil, nil
	}
	return &Block{
		Section: SectionStatic, Source: SourcePartyCast, Name: "party",
		Role: "system", Text: text, Tokens: count(counter, text),
	}, nil
}

// loadLoreEntries assembles the engine's entry set through the unified
// manager: chat + universe + global + user + character sheets.
func (m *Manager) loadLoreEntries(ctx context.Context, chatID int64) ([]lorebooks.Entry, error) {
	var entries []lorebooks.Entry
	if m.lorebooks != nil {
		resolved, err := m.lorebooks.ResolveChat(ctx, chatID)
		if err != nil {
			return nil, err
		}
		entries = resolved
	}
	notes, err := m.characterNoteEntries(ctx, chatID)
	if err != nil {
		return nil, err
	}
	return append(entries, notes...), nil
}

// characterNoteEntries turns each active character sheet into its required
// description/notes entries plus optional extra entries. They use the normal
// lorebook home/tag/placement pipeline (G5).
func (m *Manager) characterNoteEntries(ctx context.Context, chatID int64) ([]lorebooks.Entry, error) {
	if m.characters == nil {
		return nil, nil
	}
	rows, err := m.store.ListPartyMembers(ctx, chatID)
	if err != nil {
		return nil, err
	}
	sources := make([]character.Character, 0, len(rows))
	seen := make(map[int64]bool, len(rows))
	for _, row := range rows {
		if row.Persona < 1 || seen[row.Persona] {
			continue
		}
		if row.ID > 0 {
			var cfg partyConfigView
			if strings.TrimSpace(row.Config) != "" {
				_ = json.Unmarshal([]byte(row.Config), &cfg)
			}
			if cfg.Enabled != nil && !*cfg.Enabled {
				continue
			}
		}
		ch, err := m.characters.Get(ctx, row.Persona)
		if errors.Is(err, storage.ErrNotFound) {
			continue // dangling persona
		}
		if err != nil {
			return nil, err
		}
		seen[row.Persona] = true
		sources = append(sources, ch)
	}
	sort.SliceStable(sources, func(i, j int) bool { return sources[i].ID < sources[j].ID })

	var entries []lorebooks.Entry
	var nextID int64 = 1
	add := func(name string, spec lorebooks.Spec) {
		if strings.TrimSpace(spec.Description) == "" {
			return
		}
		if spec.Keyword == nil {
			spec.Keyword = &lorebooks.Keyword{}
		}
		entry, err := spec.Normalize(name)
		if err != nil {
			return // bad stored data must not break a prompt
		}
		entry.Home = lorebooks.HomeCharacter
		entry.ID = nextID
		nextID++
		entries = append(entries, entry)
	}
	for _, ch := range sources {
		display := identity.DisplayName(ch.Name)
		if strings.TrimSpace(ch.Description) != "" {
			spec := lorebooks.Spec{}
			if ch.DescriptionTrigger != nil {
				spec = *ch.DescriptionTrigger
			}
			spec.Description = display + ":\n" + strings.TrimSpace(ch.Description)
			if spec.Keyword == nil {
				spec.Keyword = &lorebooks.Keyword{}
			}
			if spec.OnTurnCount == nil {
				spec.OnTurnCount = intPtr(1)
			}
			add(display+" description", spec)
		}
		if strings.TrimSpace(ch.Notes) != "" {
			spec := lorebooks.Spec{}
			if ch.NotesTrigger != nil {
				spec = *ch.NotesTrigger
			} else {
				spec.Transient = true
				spec.Keyword = &lorebooks.Keyword{List: []string{display}, Fuzzy: boolPtr(true)}
			}
			spec.Description = display + ":\n" + strings.TrimSpace(ch.Notes)
			if spec.Keyword == nil {
				spec.Keyword = &lorebooks.Keyword{}
			}
			add(display+" notes", spec)
		}
		names := make([]string, 0, len(ch.Entries))
		for name := range ch.Entries {
			names = append(names, name)
		}
		sort.Strings(names)
		for _, name := range names {
			spec := ch.Entries[name]
			if spec.Keyword == nil {
				spec.Keyword = &lorebooks.Keyword{}
			}
			if body := strings.TrimSpace(spec.Description); body != "" {
				spec.Description = display + " / " + name + ":\n" + body
			}
			add(display+": "+name, spec)
		}
	}
	return entries, nil
}

func boolPtr(v bool) *bool { return &v }
func intPtr(v int) *int    { return &v }

// lorebookRandFn returns the probability source (tests inject one).
func (m *Manager) lorebookRandFn() func() float64 {
	if m.LorebookRand != nil {
		return m.LorebookRand
	}
	return rand.Float64
}

// loreTurns converts storage turns to the engine's minimal view.
func loreTurns(turns []storage.ChatTurn, counter tokenizer.Counter) []lorebooks.Turn {
	out := make([]lorebooks.Turn, len(turns))
	for i, t := range turns {
		out[i] = lorebooks.Turn{
			ID: t.ID, Text: t.Text, Role: t.Role, Member: t.Member,
			Origin: t.Origin, Tokens: count(counter, t.Text),
		}
	}
	return out
}

// loreContext builds the scannable text around a chat: filtered turns,
// active instructions, and the active party cast.
func (m *Manager) loreContext(ctx context.Context, chatID int64, turns []storage.ChatTurn, counter tokenizer.Counter) (lorebooks.Context, error) {
	out := lorebooks.Context{
		Chat:        loreTurns(turns, counter),
		CurrentTurn: len(turns),
	}
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return out, err
	}
	if m.universes != nil {
		if card, ok := m.universes.Get(settings[chatsettings.Universe]); ok {
			instToggles := parseToggles(settings[SettingTogglesKey])
			var b strings.Builder
			for _, ins := range card.Instructions {
				if !enabled(instToggles, ins.Name, ins.DefaultToggle) {
					continue
				}
				b.WriteString(ins.Instructions)
				b.WriteString("\n")
			}
			if sc, ok := card.Scenario(settings[chatsettings.Scenario]); ok {
				b.WriteString(sc.Instruction)
				b.WriteString("\n")
			}
			out.Instructions = strings.TrimSpace(b.String())
		}
	}
	if m.characters != nil && m.users != nil {
		participants, err := m.partyParticipants(ctx, chatID)
		if err != nil {
			return out, err
		}
		if len(participants) > 0 {
			out.ActiveParty = character.RenderParty(participants)
		}
	}
	return out, nil
}

// tagsOf indexes entries by their LLM anchor.
func tagsOf(entries []lorebooks.Entry) map[string]bool {
	out := make(map[string]bool, len(entries))
	for _, e := range entries {
		out[e.Tag()] = true
	}
	return out
}

// removeLoreTag drops a reference's appends/update directives.
func removeLoreTag(blocks []Block, tag string) []Block {
	out := blocks[:0]
	for _, b := range blocks {
		if b.Name != tag {
			out = append(out, b)
		}
	}
	return out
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

// Setting keys shared with chat through chatsettings (scroll cannot
// import chat).
const (
	SettingTogglesKey           = chatsettings.TogglesInstructions
	SettingPostTogglesKey       = chatsettings.TogglesPostInstructions
	SettingPromptbookTogglesKey = chatsettings.TogglesPromptbook
	SettingPromptbookRefsKey    = chatsettings.PromptbookRefs
)
