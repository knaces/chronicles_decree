package scroll

import (
	"context"
	"fmt"
	"strconv"
	"time"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/tokenizer"
	"chronicles-decree/server/src/universe"
	"chronicles-decree/server/src/user"
)

// contextWindow refreshes and returns the payload.
func (e *Engine) contextWindow(ctx context.Context, m *Manager) (Payload, error) {
	e.mu.Lock()
	defer e.mu.Unlock()

	scrollSettings := m.scrollSettings(ctx)
	now := time.Now().UnixMilli()
	if e.cacheActivity > 0 {
		if scrollSettings.Cache.DeathSecs > 0 &&
			now-e.cacheActivity > int64(scrollSettings.Cache.DeathSecs)*1000 {
			e.resetCache()
		} else if scrollSettings.Cache.TTLSecs > 0 &&
			now-e.cacheActivity > int64(scrollSettings.Cache.TTLSecs)*1000 {
			e.built = false
			e.dirtyFrom = -1
		}
	}
	e.cacheActivity = now
	if e.createdAt == 0 {
		e.createdAt = now
	}
	if scrollSettings.Cache.DeathSecs > 0 {
		e.deathAt = now + int64(scrollSettings.Cache.DeathSecs)*1000
	}

	activity, err := m.store.LastActivity(ctx, e.chatID)
	if err != nil {
		return Payload{}, err
	}
	e.turnGrouping = m.turnGrouping(ctx)
	if e.groupingMode != "" {
		e.turnGrouping = e.groupingMode
	}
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

	rb := e.rebuildTurns
	if rb <= 0 {
		rb = AutoRebuildTurns(e.mcw())
	}
	pending := 0
	if e.built && e.counter != nil {
		for _, t := range turns {
			if t.ID > e.lastSeenID {
				pending += count(e.counter, t.Text)
			}
		}
	}
	needRebuild := !e.built || e.dirtyFrom != 0 || newSession ||
		e.turnsSinceRebuild >= rb ||
		(e.built && e.totalTokens > 0 && e.totalTokens+pending > e.mcw())
	if needRebuild {
		if err := e.rebuild(ctx, m, activity); err != nil {
			return Payload{}, err
		}
		rb = e.rebuildTurns
	} else if err := e.rollAppend(ctx, m); err != nil {
		return Payload{}, err
	}
	return e.snapshot(rb), nil
}

// resetCache drops every derived value so the next pull rebuilds from
// scratch (death TTL or a deleted session).
func (e *Engine) resetCache() {
	e.built = false
	e.static = nil
	e.post = nil
	e.blocks = nil
	e.totalTokens = 0
	e.scrollTurns = 0
	e.loreBaked = nil
	e.loreAppends = nil
	e.loreTransient = nil
	e.loreCooldown = nil
	e.lorePending = nil
	e.stateStaticText = ""
	e.stateVolatile = nil
	e.stateTransient = nil
	e.stateWriter = nil
	e.stateDirty = false
	e.dirtyFrom = -1
	e.groupsAtRebuild = 0
	e.turnsSinceRebuild = 0
	e.lastSeenID = 0
	e.promptCacheKey = ""
	e.previousResponseID = ""
	e.prefixHash = ""
	e.createdAt = 0
}

// rebuild re-derives everything from the DB: shared inputs first, then
// the ordered contributor list (see contributors.go), then allocation.
func (e *Engine) rebuild(ctx context.Context, m *Manager, activity int64) error {
	settings, err := m.store.GetUniverseSettings(ctx, e.chatID)
	if err != nil {
		return err
	}
	connRaw := settings[chatsettings.Connection]
	if e.connID > 0 {
		connRaw = strconv.FormatInt(e.connID, 10)
	}
	rc := resolveConnection(ctx, m, connRaw)
	var counter tokenizer.Counter
	var contextSize int
	if rc != nil {
		counter = counterFor(rc)
		contextSize = contextSizeOf(rc)
	}
	maxWindow := m.MaxWindow
	if maxWindow <= 0 {
		maxWindow = DefaultMaxWindow
	}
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
	chatContext := chatsettings.ParseContextSettings(settings[chatsettings.Context])
	if chatContext.MaxTokens > 0 {
		e.maxWindow = chatContext.MaxTokens
	}
	e.budgetCfg = m.scrollSettings(ctx).Budget
	rb := chatContext.RebuildTurns
	if rb <= 0 {
		rb = e.budgetCfg.RebuildTurns
	}
	if rb <= 0 {
		rb = AutoRebuildTurns(e.maxWindow)
	}
	e.rebuildTurns = rb
	e.grouping = groupingFor(m.userDefaults, profile.Config)
	e.static = nil
	e.post = nil
	e.loreAppends = nil
	e.loreAppendDeferred = nil
	e.loreAppendWarning = ""
	e.lorePending = nil
	e.stateDirty = false
	for _, c := range rebuildContributors {
		if err := c.contribute(ctx, m, e, env); err != nil {
			return err
		}
	}
	e.staticRaw = append([]Block(nil), e.static...)
	e.applyGrouping(counter, e.grouping)
	if err := e.compose(turns, e.rebuildTurns); err != nil {
		return err
	}
	e.refreshPromptCache(m.scrollSettings(ctx), m.requestRulesRevision(ctx, e.chatID))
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
		entries, err := loadStateEntries(ctx, m, e.chatID, settings)
		if err != nil {
			return err
		}
		static, volatile, transient, writer := renderState(entries, e.counter)
		if stateText(static) != e.stateStaticText {
			activity, err := m.store.LastActivity(ctx, e.chatID)
			if err != nil {
				return err
			}
			return e.rebuild(ctx, m, activity)
		}
		e.stateVolatile = volatile
		e.stateTransient = transient
		e.stateWriter = append(writer, renderActionWriter(m.userDefaults.DB, settings, e.counter)...)
	}

	// Transient notes re-roll on every pull (regeneration rerolls).
	if err := e.refreshTransient(ctx, m); err != nil {
		return err
	}
	// A new append that did not fit, or live lore that grew past the ceiling,
	// means the allocation is stale: rebuild early so the larger lore set is
	// re-planned instead of silently eating the append headroom.
	if len(e.loreAppendDeferred) > 0 || e.loreOverBudget(m.allowLoreOverage(ctx)) {
		activity, err := m.store.LastActivity(ctx, e.chatID)
		if err != nil {
			return err
		}
		return e.rebuild(ctx, m, activity)
	}
	rb := e.rebuildTurns
	if rb <= 0 {
		rb = AutoRebuildTurns(e.maxWindow)
	}
	if err := e.compose(turns, rb); err != nil {
		return err
	}
	e.refreshPromptCache(m.scrollSettings(ctx), m.requestRulesRevision(ctx, e.chatID))
	e.turnsSinceRebuild = len(groupTurns(turns, e.turnGrouping)) - e.groupsAtRebuild
	if e.turnsSinceRebuild < 0 {
		e.turnsSinceRebuild = 0
	}
	return nil
}

// compose rebuilds the payload: static → scroll (summary head, middle,
// verbatim base, lorebook appends) → transient references → state notes
// → volatile (turns closest to the model) → post instructions.
func (e *Engine) compose(turns []storage.ChatTurn, rb int) error {
	maxWindow := e.maxWindow
	if maxWindow <= 0 {
		maxWindow = DefaultMaxWindow
	}
	// Hard blocks: fixed prompt text (instructions + state + post) and the
	// actual lore usage. Static state is inside e.static; volatile/transient
	// state and the writer instruction are separate blocks.
	instruct := tokensOf(e.static) - e.loreBakedTokens + tokensOf(e.post) +
		tokensOf(e.stateVolatile) + tokensOf(e.stateTransient) + tokensOf(e.stateWriter)
	state := e.stateStaticTokens + tokensOf(e.stateVolatile) +
		tokensOf(e.stateTransient) + tokensOf(e.stateWriter)
	lore := e.loreBakedTokens + tokensOf(e.loreTransient)
	loreOverage := 0
	if e.loreBudget > 0 && lore > e.loreBudget {
		loreOverage = lore - e.loreBudget
	}

	scrollBlocks, volatileTurnBlocks, summaryText, report := allocateBudget(
		turns, e.counter, maxWindow, e.turnGrouping, e.budgetCfg,
		instruct, state, lore, e.loreBudget, loreOverage)
	if report.HardError != "" {
		e.budget = report
		return fmt.Errorf("%w: %s", apperr.ErrValidation, report.HardError)
	}

	// LB is the lowest hard priority: if CT/MRT leave less room than the lore
	// ceiling, re-render lore down to the available room and re-plan once.
	if !e.budgetCfg.AllowLoreOverage {
		// report.Hard.Instruct already excludes the baked lore block; LB is the
		// actual lore usage added below the protected INSTRUCT + CT + MRT.
		hardNoLore := report.Hard.Instruct
		available := maxWindow - hardNoLore - report.Hard.CurrentTurn - report.Hard.Recent
		if available < 0 {
			available = 0
		}
		if lore > available {
			e.rerenderLore(available)
			instruct = tokensOf(e.static) - e.loreBakedTokens + tokensOf(e.post) +
				tokensOf(e.stateVolatile) + tokensOf(e.stateTransient) + tokensOf(e.stateWriter)
			lore = e.loreBakedTokens + tokensOf(e.loreTransient)
			loreOverage = 0
			if e.loreBudget > 0 && lore > e.loreBudget {
				loreOverage = lore - e.loreBudget
			}
			scrollBlocks, volatileTurnBlocks, summaryText, report = allocateBudget(
				turns, e.counter, maxWindow, e.turnGrouping, e.budgetCfg,
				instruct, state, lore, e.loreBudget, loreOverage)
			report.Warnings = append(report.Warnings, fmt.Sprintf(
				"lore trimmed to fit the window: %d of %d tokens available", lore, available))
			if report.HardError != "" {
				e.budget = report
				return fmt.Errorf("%w: %s", apperr.ErrValidation, report.HardError)
			}
		}
	}
	// Hard inserts (instructions, CT, MRT, ignore-budget lore) cannot be
	// trimmed. If they alone exceed MCW, fail loudly instead of returning a
	// payload the provider will reject.
	hardTotal := report.Hard.Instruct + report.Hard.CurrentTurn + report.Hard.Recent + report.Hard.Lore
	if hardTotal > maxWindow {
		e.budget = report
		return fmt.Errorf("%w: hard requirements use %d of %d tokens; trim instructions, recent rounds, or ignore_budget lore",
			apperr.ErrValidation, hardTotal, maxWindow)
	}
	e.budget = report
	e.budget.Hard.LoreBaked = e.loreBakedTokens
	e.budget.Hard.LoreTransient = tokensOf(e.loreTransient)
	e.budget.Used.TransientLore = tokensOf(e.loreTransient)
	e.budget.Used.Appends = tokensOf(e.loreAppends)
	liveLore := e.loreBakedTokens + tokensOf(e.loreTransient) + tokensOf(e.loreAppends)
	e.budget.LoreLive = liveLore
	if e.loreBudget > 0 && liveLore > e.loreBudget {
		e.budget.LoreLiveOverage = liveLore - e.loreBudget
	}

	e.blocks = make([]Block, 0,
		len(e.static)+len(scrollBlocks)+len(e.loreAppends)+
			len(e.loreTransient)+len(e.stateTransient)+len(e.stateWriter)+
			len(e.stateVolatile)+len(volatileTurnBlocks)+len(e.post))
	e.blocks = append(e.blocks, e.static...)
	e.blocks = append(e.blocks, scrollBlocks...)
	e.blocks = append(e.blocks, e.loreAppends...)
	e.blocks = append(e.blocks, e.loreTransient...)
	e.blocks = append(e.blocks, e.stateTransient...)
	e.blocks = append(e.blocks, e.stateWriter...)
	e.blocks = append(e.blocks, e.stateVolatile...)
	e.blocks = append(e.blocks, volatileTurnBlocks...)
	e.blocks = append(e.blocks, e.post...)
	_ = summaryText // embedded in scrollBlocks
	e.recount()
	return nil
}
