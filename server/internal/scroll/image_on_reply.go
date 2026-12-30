package scroll

import (
	"context"
	"strings"
)

// ImageOnReply is an image prompt that starts with the prompt the chat's last
// reply sent, so the provider reads that part from its cache.
type ImageOnReply struct {
	Blocks         []Block
	Rules          RenderRules
	PromptCacheKey string
	Breakpoints    BreakpointPolicy
	CachedTokens   int   // sent with the last reply
	NewTokens      int   // everything after it
	LastActivityAt int64 // when the provider last saw the cached part
}

// ImagePromptOnReply puts the image instructions after the reply's own prompt:
// its static section, history, and living appends, then the newest turns. It
// reads the stored entry and changes nothing. ok is false when there is no
// current reply prompt to build on or the result would not fit the window.
func (e *ScrollEngine) ImagePromptOnReply(ctx context.Context, source PromptSource, chatID, connID string, conn ConnectionSnapshot) (out ImageOnReply, ok bool, err error) {
	res, err := e.resolvePullContext(ctx, source, PullRequest{
		Window: Window{ChatID: chatID, ConnID: connID, Profile: ProfileScene}, Connection: conn,
	})
	if err != nil {
		return ImageOnReply{}, false, err
	}
	rows := orderedRows(res.snap.Rows)
	e.mu.Lock()
	entry := e.entries[res.key]
	if entry != nil {
		entry = cloneEntry(entry)
	}
	e.mu.Unlock()
	if entry == nil || !entry.built || entry.dirty || !entry.leadsRows(rows) ||
		!entry.sameStatic(buildStaticBeforeLore(res.snap, res.surface, res.count)) {
		return ImageOnReply{}, false, nil
	}

	prompts := res.snap.ImagePrompts
	var tail []Block
	for _, piece := range []struct{ name, text string }{
		{"image-pre", prompts.Pre}, {"image-style", prompts.Style}, {"image-scenario", prompts.Scenario},
		{"image-characters", prompts.Characters}, {"image-focus", prompts.Focus}, {"image-post", prompts.Post},
	} {
		tail = appendProfileImageTailBlock(tail, piece.name, expandImageModel(piece.text, res.snap.ImageModel))
	}
	if len(tail) == 0 {
		return ImageOnReply{}, false, nil
	}
	history := ResolvedMain{History: rows}
	history.examples = planExamples(res.snap, res.profile, res.grouping, res.mcw, history, res.count)
	if !sameExamples(entry.examples, history.examples.examples) || entry.exampleSettings != res.snap.Scroll.Examples {
		return ImageOnReply{}, false, nil
	}
	blocks := entry.cacheablePrefixBlocks()
	sent := len(blocks) // the last reply sent its user message after other text
	for _, block := range markCacheBreak(buildVolatileTurnBlocks(entry, history, res.profile, res.count)) {
		if block.Source == SourceChatTurn && strings.EqualFold(block.Role, "user") {
			sent = len(blocks)
		}
		blocks = append(blocks, block)
	}
	rules := RuntimeRenderRules(res.snap, res.profile)
	// The final-role setting is meant for the reply's own last instruction.
	rules.FinalRole = ""
	all := measureBlockTokens(append(blocks[:len(blocks):len(blocks)], tail...), rules, res.count)
	out = ImageOnReply{
		Blocks: all, Rules: rules, Breakpoints: res.cacheCfg.Breakpoints,
		CachedTokens:   tokensOfBlocks(measureBlockTokens(blocks[:sent], rules, res.count)),
		LastActivityAt: entry.cacheActivity,
	}
	out.NewTokens = tokensOfBlocks(all) - out.CachedTokens
	if out.CachedTokens+out.NewTokens > res.mcw {
		return ImageOnReply{}, false, nil
	}
	if hintModeEnabled(res.cacheCfg.PromptCacheKey) && identityResolved(conn) {
		out.PromptCacheKey = PromptCacheKey(res.key.ChatID, res.key.ProviderIdentity)
	}
	return out, true, nil
}
