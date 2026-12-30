package scroll

import (
	"fmt"
	"strings"

	"chronicles-decree/server/internal/promptscope"
)

// ProfilePlan describes one request shape. Callers fill semantic pieces;
// Blocks owns the exact order.
type ProfilePlan struct {
	Kind     ProfileKind
	Surface  promptscope.Surface
	Grouping Grouping
	ConnID   string

	BasePrefixHash string
	TrimPrefix     int
	HashPrefix     int
	MaxWindow      int

	Prefix           []Block
	ActiveInfo       *Block
	Transient        []Block
	ActionWriter     []Block
	Extension        []Block
	WrappedTurns     []Block
	Turns            []Block
	Lore             []Block
	Profile          []Block
	MemberInfo       *Block
	Example          *Block
	Instructions     []Block // tailInstructions
	PostInstructions []Block
	// Narrator tells the scene call whose lines are not its own.
	Narrator       string
	PromptbookPost []Block

	Notice     string
	PartyPost  string
	Pre        string
	Style      string
	Scenario   string
	Focus      string
	Characters string
	ImagePost  string
	ImageModel string

	Main    []Block
	MainRef Main

	Reactions      string
	ReactionHeader string
	ReactionFooter string
	Pacing         string
	Post           string
	PostName       string
	COT            string
	Final          string
	FinalName      string

	RequestRuleRevision string
}

// Blocks returns the plan's blocks in the profile's exact order.
func (p ProfilePlan) Blocks() []Block {
	switch p.Kind.Normalized() {
	case ProfileScene:
		blocks := append([]Block{}, p.Prefix...)
		blocks = appendOptionalBlock(blocks, p.ActiveInfo)
		blocks = append(blocks, p.WrappedTurns...)
		blocks = append(blocks, p.ActionWriter...)
		blocks = append(blocks, p.Transient...)
		blocks = append(blocks, p.Extension...)
		if strings.TrimSpace(p.Notice) != "" {
			blocks = append(blocks, profileSystemBlock(SourceDeferredParty, "deferred-party", p.Notice))
			if strings.TrimSpace(p.PartyPost) != "" {
				blocks = append(blocks, profileUniverseUserBlock("party-post", p.PartyPost))
			}
		}
		blocks = append(blocks, p.Instructions...)
		blocks = append(blocks, p.PostInstructions...)
		blocks = append(blocks, p.PromptbookPost...)
		if strings.TrimSpace(p.Narrator) != "" {
			blocks = append(blocks, profileSystemBlock(SourcePartyPrompt, "party-narrator", p.Narrator))
		}
		blocks = appendProfileCOT(blocks, p.COT)
		blocks = appendProfileFinal(blocks, p.Final, p.FinalName)
		blocks = appendMainBlocks(blocks, p.Main)
		return blocks
	case ProfilePartyPiggyback:
		blocks := append([]Block{}, p.Prefix...)
		blocks = appendOptionalBlock(blocks, p.ActiveInfo)
		blocks = append(blocks, p.Profile...)
		blocks = append(blocks, p.Turns...)
		blocks = appendMainBlocks(blocks, p.Main)
		blocks = append(blocks, p.ActionWriter...)
		blocks = append(blocks, p.Transient...)
		blocks = append(blocks, p.Extension...)
		blocks = append(blocks, p.Instructions...)
		blocks = appendProfilePartyPre(blocks, p.Pre)
		blocks = appendOptionalBlock(blocks, p.Example)
		blocks = appendOptionalBlock(blocks, p.MemberInfo)
		blocks = append(blocks, p.PostInstructions...)
		blocks = append(blocks, p.PromptbookPost...)
		blocks = appendProfileCOT(blocks, p.COT)
		blocks = appendProfilePartyPost(blocks, p.Post)
		return blocks
	case ProfilePartyShort:
		blocks := appendProfilePartyPre(nil, p.Pre)
		blocks = appendOptionalBlock(blocks, p.Example)
		blocks = append(blocks, p.Lore...)
		blocks = append(blocks, p.Profile...)
		blocks = appendOptionalBlock(blocks, p.MemberInfo)
		blocks = append(blocks, p.Turns...)
		blocks = appendMainBlocks(blocks, p.Main)
		blocks = append(blocks, p.ActionWriter...)
		blocks = append(blocks, p.Transient...)
		blocks = append(blocks, p.Extension...)
		blocks = append(blocks, p.Instructions...)
		blocks = append(blocks, p.PostInstructions...)
		blocks = append(blocks, p.PromptbookPost...)
		blocks = appendProfileCOT(blocks, p.COT)
		blocks = appendProfilePartyPost(blocks, p.Post)
		return blocks
	case ProfileUniverseParty:
		blocks := append([]Block{}, p.Prefix...)
		blocks = append(blocks, p.Turns...)
		blocks = appendMainBlocks(blocks, p.Main)
		blocks = append(blocks, p.ActionWriter...)
		blocks = append(blocks, p.Transient...)
		blocks = append(blocks, p.Extension...)
		blocks = append(blocks, p.Instructions...)
		blocks = appendOptionalBlock(blocks, p.MemberInfo)
		blocks = appendProfileReactions(blocks, p)
		blocks = appendProfilePacing(blocks, p.Pacing)
		if strings.TrimSpace(p.Post) != "" {
			blocks = append(blocks, profileUniverseUserBlock(defaultName(p.PostName, "party"), p.Post))
		}
		blocks = append(blocks, p.PostInstructions...)
		blocks = append(blocks, p.PromptbookPost...)
		blocks = appendProfileCOT(blocks, p.COT)
		blocks = appendProfileFinal(blocks, p.Final, p.FinalName)
		return blocks
	case ProfileUniverseShort:
		blocks := append([]Block{}, p.Lore...)
		blocks = appendOptionalBlock(blocks, p.MemberInfo)
		blocks = append(blocks, p.Turns...)
		blocks = appendMainBlocks(blocks, p.Main)
		blocks = append(blocks, p.ActionWriter...)
		blocks = append(blocks, p.Transient...)
		blocks = append(blocks, p.Extension...)
		blocks = append(blocks, p.Instructions...)
		blocks = appendProfileReactions(blocks, p)
		blocks = appendProfilePacing(blocks, p.Pacing)
		if strings.TrimSpace(p.Post) != "" {
			blocks = append(blocks, profileUniverseUserBlock(defaultName(p.PostName, "party"), p.Post))
		}
		blocks = append(blocks, p.PostInstructions...)
		blocks = append(blocks, p.PromptbookPost...)
		blocks = appendProfileCOT(blocks, p.COT)
		blocks = appendProfileFinal(blocks, p.Final, p.FinalName)
		return blocks
	case ProfileImageTextgen:
		blocks := make([]Block, 0, len(p.Turns)+len(p.Extension)+6)
		blocks = appendProfileImageBlock(blocks, "image-pre", p.Pre)
		blocks = appendProfileImageBlock(blocks, "image-style", p.Style)
		blocks = appendProfileImageBlock(blocks, "image-scenario", p.Scenario)
		blocks = append(blocks, p.Turns...)
		blocks = append(blocks, p.Extension...)
		blocks = appendProfileImageTailBlock(blocks, "image-characters", p.Characters)
		blocks = appendProfileImageTailBlock(blocks, "image-focus", p.Focus)
		blocks = appendProfileImageTailBlock(blocks, "image-post", p.ImagePost)
		return blocks
	case ProfileDraft:
		// Post instructions, the action writer and the final instruction are
		// about the reply, so a draft of the user's message goes without them.
		blocks := append([]Block{}, p.Prefix...)
		blocks = append(blocks, p.Turns...)
		blocks = append(blocks, p.Transient...)
		blocks = append(blocks, p.Extension...)
		return blocks
	default:
		return append([]Block{}, p.Prefix...)
	}
}

func appendOptionalBlock(blocks []Block, block *Block) []Block {
	if block == nil || strings.TrimSpace(block.Text) == "" {
		return blocks
	}
	b := *block
	b.Text = strings.TrimSpace(b.Text)
	return append(blocks, b)
}

func defaultName(name, fallback string) string {
	if strings.TrimSpace(name) == "" {
		return fallback
	}
	return name
}

func profileSystemBlock(source Source, name, text string) Block {
	return Block{
		Section: SectionVolatile, Source: source,
		Name: name, Role: "system", Text: strings.TrimSpace(text),
	}
}

func profileUniverseUserBlock(name, text string) Block {
	return Block{
		Section: SectionVolatile, Source: SourceUniversePrompt,
		Name: name, Role: "user", Text: strings.TrimSpace(text),
	}
}

func appendMainBlocks(blocks []Block, main []Block) []Block {
	for _, block := range main {
		text := strings.TrimSpace(block.Text)
		if text == "" {
			continue
		}
		block.Section = SectionVolatile
		if block.Source != SourceCardExample {
			block.Source = SourceTransientTurn
		}
		block.Text = text
		if block.Name == "" {
			block.Name = "main"
		}
		blocks = append(blocks, block)
	}
	return blocks
}

func appendProfileReactions(blocks []Block, p ProfilePlan) []Block {
	if strings.TrimSpace(p.Reactions) == "" {
		return blocks
	}
	return append(blocks, profileSystemBlock(SourcePartyReaction, "party",
		wrapProfileText(p.Reactions, p.ReactionHeader, p.ReactionFooter)))
}

func appendProfilePacing(blocks []Block, pacing string) []Block {
	if strings.TrimSpace(pacing) == "" {
		return blocks
	}
	return append(blocks, profileSystemBlock(SourceUniversePrompt, "party-pacing", pacing))
}

func appendProfileCOT(blocks []Block, cot string) []Block {
	if strings.TrimSpace(cot) == "" {
		return blocks
	}
	return append(blocks, profileSystemBlock(SourceCOTInstruction, "cot", cot))
}

func appendProfileFinal(blocks []Block, final, name string) []Block {
	if strings.TrimSpace(final) == "" {
		return blocks
	}
	if strings.TrimSpace(name) == "" {
		name = "final"
	}
	return append(blocks, profileSystemBlock(SourceFinalInstruction, name, final))
}

func appendProfilePartyPre(blocks []Block, pre string) []Block {
	if strings.TrimSpace(pre) == "" {
		return blocks
	}
	return append(blocks, profilePartyBlock("party-pre", "system", pre))
}

func appendProfilePartyPost(blocks []Block, post string) []Block {
	if strings.TrimSpace(post) == "" {
		return blocks
	}
	return append(blocks, profilePartyBlock("party-post", "user", post))
}

func profilePartyBlock(name, role, text string) Block {
	return Block{
		Section: SectionVolatile, Source: SourcePartyPrompt,
		Name: name, Role: role, Text: strings.TrimSpace(text),
	}
}

func appendProfileImageBlock(blocks []Block, name, text string) []Block {
	text = strings.TrimSpace(text)
	if text == "" {
		return blocks
	}
	return append(blocks, Block{
		Section: SectionStatic, Source: SourceImagePrompt,
		Name: name, Role: "system", Text: text,
	})
}

func appendProfileImageTailBlock(blocks []Block, name, text string) []Block {
	text = strings.TrimSpace(text)
	if text == "" {
		return blocks
	}
	return append(blocks, Block{
		Section: SectionVolatile, Source: SourceImagePrompt,
		Name: name, Role: "user", Text: text,
	})
}

func wrapProfileText(text, header, footer string) string {
	text = strings.TrimSpace(text)
	if text == "" {
		return ""
	}
	parts := make([]string, 0, 3)
	if header = strings.TrimSpace(header); header != "" {
		parts = append(parts, header)
	}
	parts = append(parts, text)
	if footer = strings.TrimSpace(footer); footer != "" {
		parts = append(parts, footer)
	}
	return strings.Join(parts, "\n")
}

// ProfileOptions carries request-scoped inputs for BuildProfile.
type ProfileOptions struct {
	ChatID           string
	Identity         string
	Count            func(string) int
	Render           *RenderRules
	Cache            ScrollCacheConfig
	StoredPrefixHash string
	StoredResponseID string
	StoredMainKey    string
}

// BuildProfile assembles, trims, token-counts, and hashes one profile.
// When Render is set, macro expansion and request regex run over the blocks
// before trimming and token counting so budgets reflect rendered text.
func BuildProfile(plan ProfilePlan, opt ProfileOptions) Payload {
	count := opt.Count
	if count == nil {
		count = func(s string) int { return len([]rune(s)) }
	}
	blocks := plan.Blocks()
	trimPrefix, hashPrefix := plan.TrimPrefix, plan.HashPrefix
	if opt.Render != nil {
		// Macro expansion and request regex run before trimming/token counting,
		// but the structured blocks keep their authored text (RenderMessages is
		// the sole block-to-message transform); only measured token counts and
		// empty-block drops come from the prepared pass.
		prepared := PrepareBlocks(blocks, *opt.Render, count)
		kept := make([]Block, 0, len(blocks))
		newTrimPrefix, newHashPrefix := 0, 0
		for i, b := range blocks {
			p := prepared[i]
			if strings.TrimSpace(p.Text) == "" {
				if n := len(kept); b.cacheBreak && n > 0 {
					kept[n-1].cacheBreak = true
				}
				continue
			}
			b.Tokens = p.Tokens
			kept = append(kept, b)
			if i < trimPrefix {
				newTrimPrefix++
			}
			if i < hashPrefix {
				newHashPrefix++
			}
		}
		blocks = kept
		trimPrefix = newTrimPrefix
		if hashPrefix > 0 {
			hashPrefix = newHashPrefix
		}
	} else {
		for i := range blocks {
			if blocks[i].Tokens <= 0 && strings.TrimSpace(blocks[i].Text) != "" {
				blocks[i].Tokens = count(blocks[i].Text)
			}
		}
	}
	untrimmed := tokensOfBlocks(blocks)
	trimmed, trimInfo := TrimBlocks(blocks, trimPrefix, plan.MaxWindow, count)
	if trimInfo.Trimmed > 0 {
		// Window trimming drops the oldest turns, so the history start moves
		// every turn and a break behind it would write a cache nobody reads.
		for i := trimPrefix; i < len(trimmed); i++ {
			trimmed[i].cacheBreak = false
		}
	}
	total := 0
	for _, b := range trimmed {
		total += b.Tokens
	}

	prefixHash := plan.BasePrefixHash
	if hashPrefix > 0 {
		end := hashPrefix
		if end > len(trimmed) {
			end = len(trimmed)
		}
		prefixHash = hashBlockSequence(trimmed[:end], plan.RequestRuleRevision)
		if end > 0 {
			trimmed[end-1].cacheBreak = true
		}
	}

	promptCacheKey := ""
	if hintModeEnabled(normalizeHintMode(opt.Cache.PromptCacheKey)) && prefixHash != "" {
		promptCacheKey = PromptCacheKey(opt.ChatID, opt.Identity)
	}
	mainKey := plan.MainRef.Key()
	previousResponseID := ""
	if responseChainEnabled(opt.Cache.PreviousResponseID) &&
		opt.StoredResponseID != "" && opt.StoredPrefixHash != "" &&
		opt.StoredPrefixHash == prefixHash && opt.StoredMainKey == mainKey {
		previousResponseID = opt.StoredResponseID
	}

	trimInfoWarnings := []string(nil)
	if trimInfo.Over {
		trimInfoWarnings = append(trimInfoWarnings, fmt.Sprintf(
			"prompt blocks exceed context window after trimming: %d of %d tokens", total, plan.MaxWindow))
	}
	return Payload{
		Profile:            plan.Kind.Normalized(),
		Surface:            NormalizeSurface(plan.Surface, plan.Kind),
		Grouping:           plan.Grouping,
		Blocks:             trimmed,
		TotalTokens:        total,
		MaxWindow:          plan.MaxWindow,
		PrefixHash:         prefixHash,
		PromptCacheKey:     promptCacheKey,
		PreviousResponseID: previousResponseID,
		MainKey:            mainKey,
		Warnings:           trimInfoWarnings,
		trimOver:           trimInfo.Over,
		trimmed:            trimInfo.Trimmed,
		trimmedTokens:      untrimmed - total,
	}
}

// TrimInfo reports one trim outcome for the debug view.
type TrimInfo struct {
	TailTokens int
	Total      int
	Trimmed    int
	Over       bool
}

// TrimBlocks fits blocks into maxWindow by dropping the oldest volatile turn
// blocks first, then the oldest summary-head blocks. The protected prefix
// (prefixLen blocks) and instruction/tail blocks are kept. maxWindow <= 0
// disables trimming.
func TrimBlocks(blocks []Block, prefixLen, maxWindow int, count func(string) int) ([]Block, TrimInfo) {
	info := TrimInfo{}
	if len(blocks) == 0 {
		return blocks, info
	}
	if prefixLen < 0 || prefixLen > len(blocks) {
		prefixLen = len(blocks)
	}
	estimate := func(b Block) int {
		if b.Tokens > 0 {
			return b.Tokens
		}
		if count == nil {
			return len([]rune(b.Text))
		}
		return count(b.Text)
	}
	size := make([]int, len(blocks))
	total := 0
	for i, b := range blocks {
		size[i] = estimate(b)
		total += size[i]
	}
	dropped := make([]bool, len(blocks))
	trimmed := 0
	newestTurn := -1
	for i, b := range blocks {
		if b.Source == SourceChatTurn {
			newestTurn = i
		}
	}
	if maxWindow > 0 && total > maxWindow {
		for _, source := range []Source{SourceChatTurn, SourceSummaryHead} {
			for i := prefixLen; i < len(blocks) && total > maxWindow; i++ {
				if dropped[i] || blocks[i].Source != source || i == newestTurn {
					continue
				}
				dropped[i] = true
				total -= size[i]
				trimmed++
			}
			if total <= maxWindow {
				break
			}
		}
	}
	kept := make([]Block, 0, len(blocks)-trimmed)
	for i, b := range blocks {
		if !dropped[i] {
			kept = append(kept, b)
		}
	}
	tail := 0
	for i := prefixLen; i < len(blocks); i++ {
		if !dropped[i] {
			tail += size[i]
		}
	}
	info = TrimInfo{TailTokens: tail, Total: total, Trimmed: trimmed, Over: total > maxWindow && maxWindow > 0}
	return kept, info
}
