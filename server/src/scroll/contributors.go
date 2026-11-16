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
	"strings"

	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/lorebooks"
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
	for _, ins := range env.card.Instructions {
		if !enabled(env.instrToggles, ins.Name, ins.DefaultToggle) {
			continue
		}
		e.static = append(e.static, Block{
			Section: SectionStatic, Source: SourceCardInstruction, Name: ins.Name,
			Role: "system", Text: ins.Instructions, Tokens: count(env.counter, ins.Instructions),
		})
	}
	return nil
}

// contributePromptbook adds the resolved instruction supplements
// (universe refs, then profile refs, then chat-scoped refs).
func contributePromptbook(ctx context.Context, m *Manager, e *Engine, env *rebuildEnv) error {
	if m.promptbook == nil {
		return nil
	}
	refs := mergeRefs(env.card.Promptbook, promptbookRefs(env.profile.Config),
		chatPromptRefs(env.settings[chatsettings.PromptbookRefs]))
	if len(refs) == 0 {
		return nil
	}
	entries, err := m.promptbook.Resolve(ctx, refs)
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
	if sc.Instruction != "" {
		e.static = append(e.static, Block{
			Section: SectionStatic, Source: SourceScenarioInstruction, Name: sc.Name,
			Role: "system", Text: sc.Instruction, Tokens: count(env.counter, sc.Instruction),
		})
	}
	if sc.PostInstruction != "" {
		e.post = append(e.post, Block{
			Section: SectionVolatile, Source: SourceScenarioPostInstruction, Name: sc.Name,
			Role: "system", Text: sc.PostInstruction, Tokens: count(env.counter, sc.PostInstruction),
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
	if text := lorebooks.RenderBaked(baked); text != "" {
		e.static = append(e.static, Block{
			Section: SectionStatic, Source: SourceLorebookBaked, Name: "references",
			Role: "system", Text: text, Tokens: count(env.counter, text),
		})
	}
	e.loreBaked = tagsOf(baked)
	e.loreTransient = e.transientBlocks(transient)
	return nil
}

// contributePostInstructions adds the enabled post-instruction sets
// (volatile, closest to generation).
func contributePostInstructions(_ context.Context, _ *Manager, e *Engine, env *rebuildEnv) error {
	if !env.hasCard {
		return nil
	}
	for _, ins := range env.card.PostInstructions {
		if !enabled(env.postToggles, ins.Name, ins.DefaultToggle) {
			continue
		}
		e.post = append(e.post, Block{
			Section: SectionVolatile, Source: SourceCardPostInstruction, Name: ins.Name,
			Role: "system", Text: ins.Instructions, Tokens: count(env.counter, ins.Instructions),
		})
	}
	return nil
}

// contributeState renders the chat's state notes. Static-placed entries
// join the cached prefix; volatile/transient entries are cached on the
// engine and re-rendered cheaply when notes change.
func contributeState(_ context.Context, _ *Manager, e *Engine, env *rebuildEnv) error {
	static, volatile, transient := renderState(env.settings, env.counter)
	e.static = append(e.static, static...)
	e.stateStaticText = stateText(static)
	e.stateVolatile = volatile
	e.stateTransient = transient
	return nil
}

// renderState splits the chat's enabled notes into one block per
// placement (nil slices when a placement has no entries).
func renderState(settings map[string]string, counter tokenizer.Counter) (static, volatile, transient []Block) {
	if !chatsettings.StateEnabled(settings) {
		return nil, nil, nil
	}
	entries := chatsettings.ParseState(settings[chatsettings.State])
	return renderStateBlocks(chatsettings.RenderState(entries, chatsettings.StateSectionStatic), SectionStatic, counter),
		renderStateBlocks(chatsettings.RenderState(entries, chatsettings.StateSectionVolatile), SectionVolatile, counter),
		renderStateBlocks(chatsettings.RenderState(entries, chatsettings.StateSectionTransient), SectionTransient, counter)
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
