package scroll

import (
	"context"
	"math/rand/v2"
	"sort"
	"strconv"
	"strings"

	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/tokenizer"
)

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
	appendCap := m.loreAppendCap(ctx, e.mcw(), e.loreBakedTokens+tokensOf(e.loreTransient))
	// Deferrals are per-pull: an entry that did not fit this turn is retried
	// when it triggers again, and may be picked up by the next rebuild.
	e.loreAppendDeferred = nil
	e.loreAppendWarning = ""
	used := tokensOf(e.loreAppends)
	// Ignore-budget references are inserted first (they may exceed the append
	// budget by design); the remainder fills the budget in priority order so
	// the scarce append space goes to the most important references.
	ordered := make([]lorebooks.Entry, 0, len(entries))
	for _, entry := range entries {
		if entry.IgnoreBudget {
			ordered = append(ordered, entry)
		}
	}
	for _, entry := range entries {
		if !entry.IgnoreBudget {
			ordered = append(ordered, entry)
		}
	}
	sort.SliceStable(ordered, func(i, j int) bool {
		a, b := ordered[i], ordered[j]
		if a.IgnoreBudget != b.IgnoreBudget {
			return a.IgnoreBudget
		}
		if a.Priority != b.Priority {
			return a.Priority < b.Priority
		}
		return a.Tag() < b.Tag()
	})
	// Recursion-only entries match against the references already in the
	// prompt, so the append path must supply the same growing corpus the
	// rebuild evaluator builds.
	corpus := e.loreCorpus()
	for _, entry := range ordered {
		tag := entry.Tag()
		if e.loreBaked[tag] || e.hasAppend(tag) {
			continue
		}
		if entry.Transient {
			continue // re-rendered in the transient section every pull
		}
		if !entry.Triggered(loreCtx, corpus) {
			continue
		}
		block := e.loreAppendBlock(entry, lorebooks.RenderAppend(entry))
		if appendCap >= 0 && !entry.IgnoreBudget && used+block.Tokens > appendCap {
			e.deferAppend(entry)
			continue
		}
		e.loreAppends = append(e.loreAppends, block)
		corpus += "\n" + entry.EffectiveText()
		if !entry.IgnoreBudget {
			used += block.Tokens
		}
	}
	return nil
}

// loreCorpus is the reference text already present in the payload (baked
// entries plus living appends), used by recursion-scoped triggers.
func (e *Engine) loreCorpus() string {
	var b strings.Builder
	for _, entry := range e.loreBakedEntries {
		b.WriteString(entry.EffectiveText())
		b.WriteString("\n")
	}
	for _, block := range e.loreAppends {
		b.WriteString(block.Text)
		b.WriteString("\n")
	}
	return b.String()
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
	appendCap := m.loreAppendCap(ctx, e.mcw(), e.loreBakedTokens+tokensOf(e.loreTransient))
	used := tokensOf(e.loreAppends)
	corpus := e.loreCorpus()
	// A pull can consume several pending edits; ascending ids keep the append
	// order stable so identical inputs produce identical prompt text (and
	// therefore the same prompt-cache key).
	ids := make([]int64, 0, len(e.lorePending))
	for id := range e.lorePending {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	for _, id := range ids {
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
		if entry.Transient {
			continue // refreshed in the transient section every pull
		}
		switch {
		case e.loreBaked[tag] || e.hasAppend(tag):
			// Updates are corrections: always append, even over the cap.
			block := e.loreAppendBlock(entry, lorebooks.RenderUpdate(entry))
			e.loreAppends = append(e.loreAppends, block)
			if !entry.IgnoreBudget {
				used += block.Tokens
			}
		case entry.Triggered(loreCtx, corpus):
			// Newly added/enabled while inactive: treat as a fresh trigger.
			block := e.loreAppendBlock(entry, lorebooks.RenderAppend(entry))
			if appendCap >= 0 && !entry.IgnoreBudget && used+block.Tokens > appendCap {
				e.deferAppend(entry)
				continue
			}
			e.loreAppends = append(e.loreAppends, block)
			corpus += "\n" + entry.EffectiveText()
			if !entry.IgnoreBudget {
				used += block.Tokens
			}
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
	var transient []lorebooks.Entry
	for _, match := range lorebooks.Evaluate(entries, loreCtx, m.lorebookRandFn()) {
		if match.Placement != lorebooks.PlacementTransient {
			continue
		}
		// Never repeat a reference that is already baked or appended for
		// this scroll: probability re-rolls must not duplicate a static
		// insertion that happened on rebuild or a previous pull.
		tag := match.Entry.Tag()
		if e.loreBaked[tag] || e.hasAppend(tag) {
			continue
		}
		transient = append(transient, match.Entry)
	}
	e.loreTransientEntries = transient
	e.loreTransient = e.transientBlocks(transient, m.loreTransientCap(ctx, e.mcw(), e.loreBakedTokens, tokensOf(e.loreAppends)))
	return nil
}

// mcw is the effective max context window for this engine.
func (e *Engine) mcw() int {
	if e.maxWindow > 0 {
		return e.maxWindow
	}
	return DefaultMaxWindow
}

// transientBlocks renders the late transient section, ordered by priority.
// IgnoreBudget entries are pulled first and always kept; regular entries fit
// the remaining cap. The transient percentage is a soft split, not a hard cap.
func (e *Engine) transientBlocks(entries []lorebooks.Entry, cap int) []Block {
	if len(entries) == 0 {
		return e.transientBlockFrom("", 0, nil)
	}
	text, tokens, dropped := lorebooks.RenderTransientLimit(entries, func(s string) int {
		return count(e.counter, s)
	}, cap)
	return e.transientBlockFrom(text, tokens, dropped)
}

// transientBlocksSelected renders an already-selected transient list.
func (e *Engine) transientBlocksSelected(selected []lorebooks.Entry, dropped []string) []Block {
	if len(selected) == 0 {
		return e.transientBlockFrom("", 0, dropped)
	}
	text := lorebooks.RenderTransient(selected)
	return e.transientBlockFrom(text, count(e.counter, text), dropped)
}

func (e *Engine) transientBlockFrom(text string, tokens int, dropped []string) []Block {
	e.loreTransientWarning = ""
	e.loreTransientDropped = dropped
	if len(dropped) > 0 {
		e.loreTransientWarning = "transient reference budget dropped " + strconv.Itoa(len(dropped)) + " entr"
		if len(dropped) == 1 {
			e.loreTransientWarning += "y"
		} else {
			e.loreTransientWarning += "ies"
		}
		e.loreTransientWarning += ": " + strings.Join(dropped, ", ")
	}
	if text == "" {
		return nil
	}
	return e.wrapTransient([]Block{{
		Section: SectionTransient, Source: SourceLorebookTransient, Name: "transient",
		Role: "system", Text: text, Tokens: tokens,
	}})
}

// rerenderLore trims baked and transient references to fit the room left after
// INSTRUCT + CT + MRT. LB is the lowest hard priority, so this is the starvation
// pass: baked entries are resolved first, then transient takes the remainder of
// its configured sub-cap. ignore_budget entries are always kept.
func (e *Engine) rerenderLore(available int) {
	if available < 0 {
		available = 0
	}
	bakedText, bakedUsed, bakedDropped := lorebooks.RenderBakedLimit(
		e.loreBakedEntries,
		func(s string) int { return count(e.counter, s) },
		available,
	)
	replaced := false
	for i := range e.staticRaw {
		if e.staticRaw[i].Source != SourceLorebookBaked {
			continue
		}
		if bakedText == "" {
			e.staticRaw = append(e.staticRaw[:i], e.staticRaw[i+1:]...)
		} else {
			e.staticRaw[i].Text = bakedText
			e.staticRaw[i].Tokens = bakedUsed
		}
		replaced = true
		break
	}
	if !replaced && bakedText != "" {
		e.staticRaw = append(e.staticRaw, Block{
			Section: SectionStatic, Source: SourceLorebookBaked, Name: "references",
			Role: "system", Text: bakedText, Tokens: bakedUsed,
		})
	}
	e.loreBakedTokens = bakedUsed
	e.loreDropped = bakedDropped
	e.loreCapWarning = ""
	if len(bakedDropped) > 0 {
		e.loreCapWarning = "baked reference budget dropped " + strconv.Itoa(len(bakedDropped)) + " entr"
		if len(bakedDropped) == 1 {
			e.loreCapWarning += "y"
		} else {
			e.loreCapWarning += "ies"
		}
		e.loreCapWarning += ": " + strings.Join(bakedDropped, ", ")
	}

	transientCap := available - bakedUsed
	if transientCap < 0 {
		transientCap = 0
	}
	e.loreTransient = e.transientBlocks(e.loreTransientEntries, transientCap)
	e.applyGrouping(e.counter, e.grouping)
}

// deferAppend records an over-cap living append (it will be reconsidered at
// the next rebuild) and refreshes the payload warning.
func (e *Engine) deferAppend(entry lorebooks.Entry) {
	for _, name := range e.loreAppendDeferred {
		if name == entry.Name {
			return
		}
	}
	e.loreAppendDeferred = append(e.loreAppendDeferred, entry.Name)
	n := len(e.loreAppendDeferred)
	e.loreAppendWarning = "living lore append budget deferred " + strconv.Itoa(n) + " entr"
	if n == 1 {
		e.loreAppendWarning += "y"
	} else {
		e.loreAppendWarning += "ies"
	}
	e.loreAppendWarning += ": " + strings.Join(e.loreAppendDeferred, ", ")
}

// loreAppendBlock renders a living reference append (scroll block). Tokens are
// always counted so totals and the rebuild predicate see the real size;
// IgnoreBudget only exempts the entry from the append cap (the caller skips
// charging it to `used`).
func (e *Engine) loreAppendBlock(entry lorebooks.Entry, text string) Block {
	return Block{
		Section: SectionScroll, Source: SourceLorebookAppend, Name: entry.Tag(),
		Role: "system", Text: text, Tokens: count(e.counter, text),
	}
}

// loreOverBudget reports whether living lore grew past the ceiling since the
// last compose. A forced ignore-budget overage already reflected in the last
// budget report does not re-trigger; only new growth does.
func (e *Engine) hasAppend(tag string) bool {
	for _, b := range e.loreAppends {
		if b.Name == tag {
			return true
		}
	}
	return false
}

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
	chat := loreTurns(turns, counter)
	out := lorebooks.Context{
		Chat:        chat,
		CurrentTurn: lorebooks.UniverseTurnIndex(chat),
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
				if !ins.Enabled(instToggles) {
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
