package scroll

import (
	"context"
	"math/rand/v2"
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
	for _, entry := range entries {
		tag := entry.Tag()
		if e.loreBaked[tag] || e.hasAppend(tag) {
			continue
		}
		if entry.Transient {
			continue // re-rendered in the transient section every pull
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
		if entry.Transient {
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
	return e.wrapTransient([]Block{{
		Section: SectionTransient, Source: SourceLorebookTransient, Name: "transient",
		Role: "system", Text: text, Tokens: tokens,
	}})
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
