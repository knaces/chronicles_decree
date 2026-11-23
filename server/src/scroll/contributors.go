// Prompt contributors: the ordered list of prompt-block sources.
//
// The block order IS the KV-cache contract (static → scroll → transient
// → volatile), so contributors are a fixed, named, ordered slice —
// never sorted at runtime. A new system (state notes, retrieval, ...)
// adds one contributor instead of editing rebuild(); the order test in
// scroll_test.go guards against accidental reordering.
package scroll

import (
	"context"
	"strconv"
	"strings"

	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/macros"
	"chronicles-decree/server/src/refs"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/tokenizer"
	"chronicles-decree/server/src/universe"
	"chronicles-decree/server/src/user"
)

// rebuildEnv carries the shared inputs every contributor may read. It
// is built once per rebuild; contributors append to e.static/e.post or
// set their own engine fields (lorebook/state caches).
type rebuildEnv struct {
	chatID   int64
	settings map[string]string
	counter  tokenizer.Counter
	profile  user.Profile
	card     universe.Universe
	hasCard  bool
	turns    []storage.ChatTurn

	instrToggles  map[string]bool
	postToggles   map[string]bool
	promptToggles map[string]bool
}

// contributor is one prompt-block source. contribute must only append
// to e.static/e.post in registration order or set its own cache fields.
type contributor struct {
	name       string
	contribute func(ctx context.Context, m *Manager, e *Engine, env *rebuildEnv) error
}

// rebuildContributors is the static-block build order. This list is the
// prompt order; append new systems at the end unless the spec says
// otherwise.
var rebuildContributors = []contributor{
	{"card-instructions", contributeCardInstructions},
	{"card-example", contributeCardExample},
	{"promptbook", contributePromptbook},
	{"scenario", contributeScenario},
	{"chat-define", contributeChatDefine},
	{"party-cast", contributePartyCast},
	{"lorebook", contributeLorebook},
	{"post-instructions", contributePostInstructions},
	{"state", contributeState},
}

// contributeCardInstructions adds the enabled instruction sets.
func contributeCardInstructions(_ context.Context, _ *Manager, e *Engine, env *rebuildEnv) error {
	if !env.hasCard {
		return nil
	}
	self := identity.DisplayName(env.card.Name)
	for _, ins := range env.card.Instructions {
		if !ins.Enabled(env.instrToggles) {
			continue
		}
		text := macros.ExpandSelf(ins.Instructions, self)
		e.static = append(e.static, Block{
			Section: SectionStatic, Source: SourceCardInstruction, Name: ins.Name,
			Role: "system", Text: text, Tokens: count(env.counter, text),
		})
	}
	return nil
}

// contributeCardExample adds the optional universe example text.
func contributeCardExample(_ context.Context, _ *Manager, e *Engine, env *rebuildEnv) error {
	if !env.hasCard {
		return nil
	}
	text := strings.TrimSpace(macros.ExpandSelf(env.card.Example, identity.DisplayName(env.card.Name)))
	if text == "" {
		return nil
	}
	e.static = append(e.static, Block{
		Section: SectionStatic, Source: SourceCardExample, Name: "example",
		Role: "system", Text: text, Tokens: count(env.counter, text),
	})
	return nil
}

// contributePromptbook adds the resolved instruction supplements
// (profile refs, then chat-scoped refs).
func contributePromptbook(ctx context.Context, m *Manager, e *Engine, env *rebuildEnv) error {
	if m.promptbook == nil {
		return nil
	}
	refsList := refs.Merge(promptbookRefs(env.profile.Config),
		chatPromptRefs(env.settings[chatsettings.PromptbookRefs]))
	if len(refsList) == 0 {
		return nil
	}
	entries, err := m.promptbook.Resolve(ctx, refsList)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if !enabled(env.promptToggles, entry.Name, true) {
			continue
		}
		e.static = append(e.static, Block{
			Section: SectionStatic, Source: SourceUserSupplement, Name: entry.Name,
			Role: "system", Text: entry.Text, Tokens: count(env.counter, entry.Text),
		})
	}
	return nil
}

// contributeScenario adds the active scenario's instruction (static)
// and its scenario-scoped post instruction (volatile).
func contributeScenario(_ context.Context, _ *Manager, e *Engine, env *rebuildEnv) error {
	if !env.hasCard {
		return nil
	}
	scenarioName := env.settings[chatsettings.Scenario]
	if scenarioName == "" {
		return nil
	}
	sc, ok := env.card.Scenario(scenarioName)
	if !ok {
		return nil
	}
	self := identity.DisplayName(env.card.Name)
	if sc.Instruction != "" {
		text := macros.ExpandSelf(sc.Instruction, self)
		e.static = append(e.static, Block{
			Section: SectionStatic, Source: SourceScenarioInstruction, Name: sc.Name,
			Role: "system", Text: text, Tokens: count(env.counter, text),
		})
	}
	if sc.PostInstruction != "" {
		text := macros.ExpandSelf(sc.PostInstruction, self)
		e.post = append(e.post, Block{
			Section: SectionVolatile, Source: SourceScenarioPostInstruction, Name: sc.Name,
			Role: "system", Text: text, Tokens: count(env.counter, text),
		})
	}
	return nil
}

// contributeChatDefine adds the basic user identity that closes the
// static order.
func contributeChatDefine(_ context.Context, _ *Manager, e *Engine, env *rebuildEnv) error {
	if env.profile.Name == "" {
		return nil
	}
	text := "The user is " + env.profile.Name + "."
	e.static = append(e.static, Block{
		Section: SectionStatic, Source: SourceChatDefine, Name: "user",
		Role: "system", Text: text, Tokens: count(env.counter, text),
	})
	return nil
}

// contributePartyCast adds the consolidated participant block.
func contributePartyCast(ctx context.Context, m *Manager, e *Engine, env *rebuildEnv) error {
	party, err := m.partyCastBlock(ctx, e.chatID, env.counter)
	if err != nil {
		return err
	}
	if party != nil {
		e.static = append(e.static, *party)
	}
	return nil
}

// contributeLorebook evaluates references: static matches consolidate
// into one baked block and transient/probability matches land in the
// transient section.
func contributeLorebook(ctx context.Context, m *Manager, e *Engine, env *rebuildEnv) error {
	entries, err := m.loadLoreEntries(ctx, e.chatID)
	if err != nil {
		return err
	}
	loreCtx, err := m.loreContext(ctx, e.chatID, env.turns, env.counter)
	if err != nil {
		return err
	}
	if e.loreCooldown == nil {
		e.loreCooldown = map[string]int64{}
	}
	matches := lorebooks.Evaluate(entries, loreCtx, m.lorebookRandFn(), e.loreCooldown)
	baked := make([]lorebooks.Entry, 0, len(matches))
	transient := make([]lorebooks.Entry, 0, len(matches))
	for _, match := range matches {
		switch match.Placement {
		case lorebooks.PlacementStatic:
			baked = append(baked, match.Entry)
		case lorebooks.PlacementTransient:
			transient = append(transient, match.Entry)
		}
	}
	ceiling := m.loreBudget(ctx, e.mcw())
	e.loreBudget = ceiling
	countFn := func(s string) int {
		return count(env.counter, s)
	}
	overage := m.allowLoreOverage(ctx)

	// IgnoreBudget entries are hard inserts. Pull them first on both sides;
	// regular entries share what remains.
	bakedIgnore, bakedRegular := splitIgnoreBudget(baked)
	transientIgnore, transientRegular := splitIgnoreBudget(transient)
	bakedIgnoreSel, bakedIgnoreUsed, _ := lorebooks.SelectBaked(bakedIgnore, countFn, -1)
	transientIgnoreSel, transientIgnoreUsed, _ := lorebooks.SelectTransient(transientIgnore, countFn, -1)

	// The placement split is a soft guide: static gets its share first,
	// transient may use the whole remainder, and any leftover goes back to
	// static. IgnoreBudget entries are not limited by the shares.
	staticShare := -1
	if !overage && ceiling > 0 {
		pct := clampInt(m.scrollSettings(ctx).Budget.LoreTransientPercent, 0, 100)
		if pct <= 0 {
			pct = 40
		}
		staticShare = ceiling * (100 - pct) / 100
	}
	bakedCap := staticShare
	if bakedCap >= 0 {
		bakedCap -= bakedIgnoreUsed - countFn("# References\n")
		if bakedCap < 0 {
			bakedCap = 0
		}
	}
	bakedSel, _, _ := lorebooks.SelectBaked(bakedRegular, countFn, bakedCap)
	bakedAll := append(append([]lorebooks.Entry{}, bakedIgnoreSel...), bakedSel...)
	bakedText := lorebooks.RenderBaked(bakedAll)
	bakedUsed := countFn(bakedText)

	transientCap := -1
	if !overage && ceiling > 0 {
		transientCap = ceiling - bakedUsed
		if transientCap < 0 {
			transientCap = 0
		}
		transientCap -= transientIgnoreUsed - countFn("# Transient References\n")
		if transientCap < 0 {
			transientCap = 0
		}
	}
	transientSel, _, transientDropped := lorebooks.SelectTransient(transientRegular, countFn, transientCap)
	transientAll := append(append([]lorebooks.Entry{}, transientIgnoreSel...), transientSel...)
	transientText := lorebooks.RenderTransient(transientAll)
	transientUsed := countFn(transientText)

	// Give unused capacity back to regular static entries (transient already
	// had first refusal on the remainder).
	if !overage && ceiling > 0 {
		leftover := ceiling - bakedUsed - transientUsed
		if leftover > 0 && len(bakedRegular) > len(bakedSel) {
			selected := make(map[string]bool, len(bakedSel))
			for _, entry := range bakedSel {
				selected[entry.Tag()] = true
			}
			remaining := make([]lorebooks.Entry, 0, len(bakedRegular)-len(bakedSel))
			for _, entry := range bakedRegular {
				if !selected[entry.Tag()] {
					remaining = append(remaining, entry)
				}
			}
			if extra, _, _ := lorebooks.SelectBaked(remaining, countFn, leftover); len(extra) > 0 {
				bakedSel = append(bakedSel, extra...)
				bakedAll = append(append([]lorebooks.Entry{}, bakedIgnoreSel...), bakedSel...)
				bakedText = lorebooks.RenderBaked(bakedAll)
				bakedUsed = countFn(bakedText)
			}
		}
	}

	bakedDropped := droppedNames(bakedRegular, bakedSel)
	if bakedText != "" {
		e.static = append(e.static, Block{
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
	} else if ceiling > 0 && bakedUsed > ceiling {
		e.loreCapWarning = "baked references exceed the budget because of ignore_budget entries"
	}
	e.loreBaked = tagsOf(baked)
	e.loreBakedEntries = baked
	e.loreTransientEntries = transient
	e.loreTransient = e.transientBlocksSelected(transientAll, transientDropped)
	return nil
}

// splitIgnoreBudget separates absolute-keep entries from regular ones.
func splitIgnoreBudget(entries []lorebooks.Entry) (ignore, regular []lorebooks.Entry) {
	for _, entry := range entries {
		if entry.IgnoreBudget {
			ignore = append(ignore, entry)
		} else {
			regular = append(regular, entry)
		}
	}
	return ignore, regular
}

// droppedNames reports the regular entries that were not selected.
func droppedNames(regular, selected []lorebooks.Entry) []string {
	kept := make(map[string]bool, len(selected))
	for _, entry := range selected {
		kept[entry.Tag()] = true
	}
	var dropped []string
	for _, entry := range regular {
		if !kept[entry.Tag()] {
			dropped = append(dropped, entry.Name)
		}
	}
	return dropped
}

// contributePostInstructions adds the enabled post-instruction sets
// (volatile, closest to generation).
func contributePostInstructions(_ context.Context, _ *Manager, e *Engine, env *rebuildEnv) error {
	if !env.hasCard {
		return nil
	}
	self := identity.DisplayName(env.card.Name)
	for _, ins := range env.card.PostInstructions {
		if !ins.Enabled(env.postToggles) {
			continue
		}
		text := macros.ExpandSelf(ins.Instructions, self)
		e.post = append(e.post, Block{
			Section: SectionVolatile, Source: SourceCardPostInstruction, Name: ins.Name,
			Role: "system", Text: text, Tokens: count(env.counter, text),
		})
	}
	return nil
}

// contributeState renders the chat's state notes. Static-placed entries
// join the cached prefix; volatile/transient entries are cached on the
// engine and re-rendered cheaply when notes change. The writer
// instruction is volatile and only appears when a note is writable.
func contributeState(ctx context.Context, m *Manager, e *Engine, env *rebuildEnv) error {
	entries, err := loadStateEntries(ctx, m, e.chatID, env.settings)
	if err != nil {
		return err
	}
	static, volatile, transient, writer := renderState(entries, env.counter)
	e.static = append(e.static, static...)
	e.stateStaticText = stateText(static)
	e.stateStaticTokens = tokensOf(static)
	e.stateVolatile = volatile
	e.stateTransient = transient
	e.stateWriter = append(writer, renderActionWriter(m.userDefaults.DB, env.settings, env.counter)...)
	return nil
}

// loadStateEntries reads the state table (nil when the chat toggle is off).
func loadStateEntries(ctx context.Context, m *Manager, chatID int64, settings map[string]string) ([]chatsettings.StateEntry, error) {
	if !chatsettings.StateEnabled(settings) {
		return nil, nil
	}
	records, err := m.store.ListChatState(ctx, chatID)
	if err != nil {
		return nil, err
	}
	return chatsettings.FromRecords(records), nil
}

// renderState splits the chat's enabled notes into one block per
// placement (nil slices when a placement has no entries) plus the
// model-writer instruction block.
func renderState(entries []chatsettings.StateEntry, counter tokenizer.Counter) (static, volatile, transient, writer []Block) {
	return renderStateBlocks(chatsettings.RenderState(entries, chatsettings.StateSectionStatic), SectionStatic, counter),
		renderStateBlocks(chatsettings.RenderState(entries, chatsettings.StateSectionVolatile), SectionVolatile, counter),
		renderStateBlocks(chatsettings.RenderState(entries, chatsettings.StateSectionTransient), SectionTransient, counter),
		renderStateWriter(chatsettings.StateWriteInstruction(entries), counter)
}

// renderStateWriter wraps the writer instruction in one volatile block.
func renderStateWriter(text string, counter tokenizer.Counter) []Block {
	if strings.TrimSpace(text) == "" {
		return nil
	}
	return []Block{{
		Section: SectionVolatile, Source: SourceStateWriter, Name: "state-writer",
		Role: "system", Text: text, Tokens: count(counter, text),
	}}
}

// renderActionWriter wraps an enabled action-block instruction (the <db>
// command format) in one volatile block. It shares the state-writer slot so
// token accounting and regeneration stay in one place.
func renderActionWriter(dbText string, settings map[string]string, counter tokenizer.Counter) []Block {
	if !chatsettings.ActionEnabled(settings, chatsettings.ActionDB) {
		return nil
	}
	text := strings.TrimSpace(dbText)
	if text == "" {
		return nil
	}
	return []Block{{
		Section: SectionVolatile, Source: SourceActionWriter, Name: "action-writer",
		Role: "system", Text: text, Tokens: count(counter, text),
	}}
}

// renderStateBlocks wraps rendered state text in one block (nil when
// the section is empty).
func renderStateBlocks(text string, section Section, counter tokenizer.Counter) []Block {
	if strings.TrimSpace(text) == "" {
		return nil
	}
	return []Block{{
		Section: section, Source: SourceState, Name: "state",
		Role: "system", Text: text, Tokens: count(counter, text),
	}}
}

// stateText returns the rendered static state text ("" when no
// static-placed notes exist).
func stateText(static []Block) string {
	if len(static) == 0 {
		return ""
	}
	return static[0].Text
}
