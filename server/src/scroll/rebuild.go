package scroll

import (
	"context"
	"fmt"
	"strconv"
	"time"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/compressor"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/tokenizer"
	"chronicles-decree/server/src/universe"
	"chronicles-decree/server/src/user"
)

// contextWindow refreshes and returns the payload. main is the pull's newest
// message (see Main); it never changes the engine key, but a turn-reference
// pull truncates history and therefore forces a rebuild.
func (e *Engine) contextWindow(ctx context.Context, m *Manager, main Main) (Payload, error) {
	e.mu.Lock()
	defer e.mu.Unlock()

	connScroll := m.connectionScrollAt(ctx, e.connID)
	now := time.Now().UnixMilli()
	e.refreshLifecycle(connScroll.Cache, now)

	activity, err := m.store.LastActivity(ctx, e.chatID)
	if err != nil {
		return Payload{}, err
	}
	e.turnGrouping = e.groupingMode
	if e.turnGrouping == "" {
		e.turnGrouping = m.turnGrouping(ctx)
	}
	turns, err := m.store.ListChatTurns(ctx, e.chatID)
	if err != nil {
		return Payload{}, err
	}
	// A turn-reference pull truncates the history at the referenced row. The
	// append frontier (lastSeenID, groupsAtRebuild) assumes every row is in the
	// prompt, so a changed reference is a delete-shaped rebuild: reset the
	// frontier from the surviving rows instead of rolling an append.
	if e.built && main.Kind == MainTurnRefs && !main.sameRefs(e.main) {
		e.dirtyFrom = -1
	}
	e.main = main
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
	e.lorePending = nil
	e.actionWriter = nil
	e.dirtyFrom = -1
	e.groupsAtRebuild = 0
	e.turnsSinceRebuild = 0
	e.lastSeenID = 0
	e.promptCacheKey = ""
	e.previousResponseID = ""
	e.responsePrefixHash = ""
	e.responseMainKey = ""
	e.prefixHash = ""
	e.mainBlocks = nil
	e.mainKey = ""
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
	connScroll := m.connectionScroll(rc)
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
		surface:       e.surface,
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
	e.budgetCfg = effectiveBudgetFor(
		connScroll, m.profileScrollFromConfig(profile.Config), compressor.ProfileFromConfig(profile.Config))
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
	e.refreshPromptCache(connScroll.Cache, m.requestRulesRevision(ctx, e.chatID))
	e.lastSeenID = maxTurnID(turns)
	e.lastActivity = activity
	e.turnsSinceRebuild = 0
	e.groupsAtRebuild = len(groupTurns(turns, e.turnGrouping))
	e.built = true
	e.dirtyFrom = 0
	return nil
}

// rollAppend pulls new rows, applies pending lorebook changes, appends
// newly triggered references, and recomposes.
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

	// Transient notes re-roll on every pull (regeneration rerolls).
	if err := e.refreshTransient(ctx, m); err != nil {
		return err
	}
	// A deferred append and an over-budget append/transient block are soft
	// outcomes: the reference simply is not in this turn's prompt. It may
	// trigger again next turn, be picked up by the next structural rebuild if
	// it fits there, or never make it. Lore never forces a rebuild; the
	// window check (which includes the new message) and the scheduled triggers
	// remain the only rebuild causes.
	rb := e.rebuildTurns
	if rb <= 0 {
		rb = AutoRebuildTurns(e.maxWindow)
	}
	if err := e.compose(turns, rb); err != nil {
		return err
	}
	connScroll := m.connectionScrollAt(ctx, e.connID)
	e.refreshPromptCache(connScroll.Cache, m.requestRulesRevision(ctx, e.chatID))
	e.turnsSinceRebuild = len(groupTurns(turns, e.turnGrouping)) - e.groupsAtRebuild
	if e.turnsSinceRebuild < 0 {
		e.turnsSinceRebuild = 0
	}
	return nil
}

// compose rebuilds the payload: static → scroll (summary head, middle,
// verbatim base, lorebook appends) → transient references → volatile
// (action instruction, turns closest to the model) → post instructions. The
// main is resolved from the same rows and exposed as Payload.Main, so a profile
// builder places it exactly once instead of it riding the block list.
func (e *Engine) compose(turns []storage.ChatTurn, rb int) error {
	maxWindow := e.maxWindow
	if maxWindow <= 0 {
		maxWindow = DefaultMaxWindow
	}
	// The main is resolved here, from the already-loaded rows: history
	// selection, CT charge, MRT end, and the trailing main block.
	plan := resolveMain(turns, e.main, e.counter, e.turnGrouping)
	e.mainBlocks = append([]Block(nil), plan.blocks...)
	e.mainKey = e.main.Key()
	// Hard blocks: fixed prompt text (instructions + post + the optional
	// action instruction) and the actual lore usage.
	instruct := tokensOf(e.static) - e.loreBakedTokens + tokensOf(e.post) +
		tokensOf(e.actionWriter)
	lore := e.loreBakedTokens + tokensOf(e.loreTransient)
	loreOverage := 0
	if e.loreBudget > 0 && lore > e.loreBudget {
		loreOverage = lore - e.loreBudget
	}

	scrollBlocks, volatileTurnBlocks, summaryText, report := allocateBudget(
		plan, e.counter, maxWindow, e.budgetCfg,
		instruct, lore, e.loreBudget, loreOverage)
	if report.HardError != "" {
		e.budget = report
		return fmt.Errorf("%w: %s", apperr.ErrValidation, report.HardError)
	}

	hardBlocks := func(r BudgetReport) int {
		return r.Hard.Instruct + r.Hard.CurrentTurn + r.Hard.Recent + r.Hard.Lore
	}

	// LB is the lowest hard priority: when the hard blocks would exceed MCW,
	// trim lore to the room left after INSTRUCT + CT + MRT. ignore_budget
	// entries are exempt from the lore budget, not from the window: they are
	// never dropped here, so if they are the only lore left the final check
	// below fails. Overage mode relaxes the lore budget, never MCW.
	if hardBlocks(report) > maxWindow {
		// report.Hard.Instruct already excludes the baked lore block; LB is the
		// actual lore usage added below the protected INSTRUCT + CT + MRT.
		available := maxWindow - report.Hard.Instruct - report.Hard.CurrentTurn - report.Hard.Recent
		if available < 0 {
			available = 0
		}
		if lore > available {
			e.rerenderLore(available)
			instruct = tokensOf(e.static) - e.loreBakedTokens + tokensOf(e.post) +
				tokensOf(e.actionWriter)
			lore = e.loreBakedTokens + tokensOf(e.loreTransient)
			loreOverage = 0
			if e.loreBudget > 0 && lore > e.loreBudget {
				loreOverage = lore - e.loreBudget
			}
			scrollBlocks, volatileTurnBlocks, summaryText, report = allocateBudget(
				plan, e.counter, maxWindow, e.budgetCfg,
				instruct, lore, e.loreBudget, loreOverage)
			report.Warnings = append(report.Warnings, fmt.Sprintf(
				"lore trimmed to fit the window: %d of %d tokens available", lore, available))
			if report.HardError != "" {
				e.budget = report
				return fmt.Errorf("%w: %s", apperr.ErrValidation, report.HardError)
			}
		}
	}

	// MRT is a budget too. Once every available lore token is gone, drop the
	// oldest recent rounds, at most half the configured set, and stop as soon
	// as the hard blocks fit. Instructions and the current turn are never
	// sacrificed; the protected-minimum error above covers them.
	cfg := e.budgetCfg
	configuredRounds := cfg.RecentRounds
	floor := configuredRounds - configuredRounds/2
	for cfg.RecentRounds > floor && report.Hard.Recent > 0 && hardBlocks(report) > maxWindow {
		cfg.RecentRounds--
		scrollBlocks, volatileTurnBlocks, summaryText, report = allocateBudget(
			plan, e.counter, maxWindow, cfg,
			instruct, lore, e.loreBudget, loreOverage)
		if report.HardError != "" {
			e.budget = report
			return fmt.Errorf("%w: %s", apperr.ErrValidation, report.HardError)
		}
	}
	if cfg.RecentRounds < configuredRounds {
		report.Warnings = append(report.Warnings, fmt.Sprintf(
			"recent rounds trimmed from %d to %d to fit the window",
			configuredRounds, cfg.RecentRounds))
	}
	// Nothing else can be sacrificed: the protected minimum plus untrimmable
	// lore cannot fit MCW.
	if hardBlocks(report) > maxWindow {
		e.budget = report
		return fmt.Errorf("%w: prompt cannot fit: instructions %d + current turn %d + recent rounds %d + lore %d = %d of %d tokens; raise the window, shorten instructions or the current turn, or shrink ignore_budget lore",
			apperr.ErrValidation,
			report.Hard.Instruct, report.Hard.CurrentTurn, report.Hard.Recent,
			report.Hard.Lore, hardBlocks(report), maxWindow)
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
			len(e.loreTransient)+len(e.actionWriter)+
			len(volatileTurnBlocks)+len(e.post))
	e.blocks = append(e.blocks, e.static...)
	e.blocks = append(e.blocks, scrollBlocks...)
	e.blocks = append(e.blocks, e.loreAppends...)
	e.blocks = append(e.blocks, e.loreTransient...)
	e.blocks = append(e.blocks, e.actionWriter...)
	e.blocks = append(e.blocks, volatileTurnBlocks...)
	e.blocks = append(e.blocks, e.post...)
	_ = summaryText // embedded in scrollBlocks
	e.recount()
	return nil
}
