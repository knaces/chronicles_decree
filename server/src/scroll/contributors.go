// Prompt contributors: the ordered list of prompt-block sources.
//
// The block order IS the KV-cache contract (static → scroll → transient
// → volatile), so contributors are a fixed, named, ordered slice —
// never sorted at runtime. A new system (retrieval, ...) adds one
// contributor instead of editing rebuild(); the order test in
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
	"chronicles-decree/server/src/promptbook"
	"chronicles-decree/server/src/promptscope"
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
	// surface is the audience this engine payload serves. Scoped card,
	// scenario, and promptbook sources filter on it; unscoped sources stay
	// on every surface.
	surface promptscope.Surface

	instrToggles  map[string]bool
	postToggles   map[string]bool
	promptToggles map[string]bool

	promptbookLoaded bool
	promptbook       []promptbook.Entry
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
	{"promptbook-post", contributePromptbookPost},
	{"action-writer", contributeActionWriter},
}

// contributeCardInstructions adds the enabled instruction sets.
func contributeCardInstructions(_ context.Context, _ *Manager, e *Engine, env *rebuildEnv) error {
	if !env.hasCard {
		return nil
	}
	self := identity.DisplayName(env.card.Name)
	for _, ins := range env.card.Instructions {
		if !ins.Enabled(env.instrToggles) || !ins.Scope.Includes(env.surface) {
			continue
		}
		text := macros.ExpandSelf(ins.Instructions, self)
		e.static = append(e.static, Block{
			Section: SectionStatic, Source: SourceCardInstruction, Name: ins.Name,
			Role: "system", Text: text, Tokens: count(env.counter, text),
			Scope: ins.Scope,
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

// promptbookEntries resolves the attached entries once per rebuild. Both the
// static and post contributors use the same set.
func (m *Manager) promptbookEntries(ctx context.Context, env *rebuildEnv) ([]promptbook.Entry, error) {
	if env.promptbookLoaded {
		return env.promptbook, nil
	}
	env.promptbookLoaded = true
	if m.promptbook == nil {
		return nil, nil
	}
	refsList := refs.Merge(promptbookRefs(env.profile.Config),
		chatPromptRefs(env.settings[chatsettings.PromptbookRefs]))
	if len(refsList) == 0 {
		return nil, nil
	}
	entries, err := m.promptbook.Resolve(ctx, refsList)
	if err != nil {
		return nil, err
	}
	env.promptbook = entries
	return entries, nil
}

// contributePromptbook adds the resolved static instruction supplements
// (profile refs, then chat-scoped refs). Post-placement entries are added by
// contributePromptbookPost.
func contributePromptbook(ctx context.Context, m *Manager, e *Engine, env *rebuildEnv) error {
	entries, err := m.promptbookEntries(ctx, env)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if entry.Placement == promptbook.PlacementPost {
			continue
		}
		if !enabled(env.promptToggles, entry.Name, true) || !entry.Scope.Includes(env.surface) {
			continue
		}
		e.static = append(e.static, Block{
			Section: SectionStatic, Source: SourceUserSupplement, Name: entry.Name,
			Role: "system", Text: entry.Text, Tokens: count(env.counter, entry.Text),
			Scope: entry.Scope,
		})
	}
	return nil
}

// contributePromptbookPost adds post-placement promptbook entries at the
// volatile tail. Scope is already applied by the engine; the block keeps it for
// diagnostics.
func contributePromptbookPost(ctx context.Context, m *Manager, e *Engine, env *rebuildEnv) error {
	entries, err := m.promptbookEntries(ctx, env)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if entry.Placement != promptbook.PlacementPost {
			continue
		}
		if !enabled(env.promptToggles, entry.Name, true) || !entry.Scope.Includes(env.surface) {
			continue
		}
		e.post = append(e.post, Block{
			Section: SectionVolatile, Source: SourceUserPostSupplement, Name: entry.Name,
			Role: "system", Text: entry.Text, Tokens: count(env.counter, entry.Text),
			Scope: entry.Scope,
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
	if !ok || !sc.Scope.Includes(env.surface) {
		return nil
	}
	self := identity.DisplayName(env.card.Name)
	if sc.Instruction != "" {
		text := macros.ExpandSelf(sc.Instruction, self)
		e.static = append(e.static, Block{
			Section: SectionStatic, Source: SourceScenarioInstruction, Name: sc.Name,
			Role: "system", Text: text, Tokens: count(env.counter, text),
			Scope: sc.Scope,
		})
	}
	if sc.PostInstruction != "" {
		text := macros.ExpandSelf(sc.PostInstruction, self)
		e.post = append(e.post, Block{
			Section: SectionVolatile, Source: SourceScenarioPostInstruction, Name: sc.Name,
			Role: "system", Text: text, Tokens: count(env.counter, text),
			Scope: sc.Scope,
		})
	}
	return nil
}

// contributeChatDefine adds the basic user identity that closes the
// static order. The chat's user-row persona names the user when one is
// selected, matching {{user}}; otherwise the profile name is used.
func contributeChatDefine(ctx context.Context, m *Manager, e *Engine, env *rebuildEnv) error {
	name := m.chatUserName(ctx, e.chatID, env.profile.Name)
	if strings.TrimSpace(name) == "" {
		return nil
	}
	text := "The user is " + name + "."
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
	matches := lorebooks.Evaluate(entries, loreCtx, m.lorebookRandFn())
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
		bakedCap -= bakedIgnoreUsed - countFn(lorebooks.BakedHeader)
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
		transientCap -= transientIgnoreUsed - countFn(lorebooks.TransientHeader)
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
		if !ins.Enabled(env.postToggles) || !ins.Scope.Includes(env.surface) {
			continue
		}
		text := macros.ExpandSelf(ins.Instructions, self)
		e.post = append(e.post, Block{
			Section: SectionVolatile, Source: SourceCardPostInstruction, Name: ins.Name,
			Role: "system", Text: text, Tokens: count(env.counter, text),
			Scope: ins.Scope,
		})
	}
	return nil
}

// contributeActionWriter adds the optional model-facing instruction for an
// enabled reply action block (the <db> command format).
func contributeActionWriter(_ context.Context, m *Manager, e *Engine, env *rebuildEnv) error {
	e.actionWriter = renderActionWriter(m.userDefaults.DB, env.settings, env.counter)
	return nil
}

// renderActionWriter wraps an enabled action-block instruction (the <db>
// command format) in one volatile block.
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
