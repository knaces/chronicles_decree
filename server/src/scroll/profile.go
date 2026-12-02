// Profile assembly: one ordered payload shape per call site.
//
// A profile owns the exact block order and the two boundaries trim and the
// provider cache hash need: TrimPrefix protects the leading blocks from
// trimming, HashPrefix selects the stable blocks covered by the prefix hash.
// Chat fills semantic pieces; it never reorders a profile.
package scroll

import (
	"crypto/sha256"
	"encoding/hex"
	"strconv"
	"strings"

	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/promptscope"
)

// ProfileKind names one engine-built request shape.
type ProfileKind string

const (
	// ProfileScene is the main user reply (the layoutUniverseUser shape).
	ProfileScene ProfileKind = "scene"
	// ProfilePartyPiggyback is a party reaction sharing the scene prefix.
	ProfilePartyPiggyback ProfileKind = "party-piggyback"
	// ProfilePartyShort is the party_rows short format.
	ProfilePartyShort ProfileKind = "party-short"
	// ProfileUniverseParty is a universe reaction on the universe surface.
	ProfileUniverseParty ProfileKind = "universe-party"
	// ProfileUniverseShort is the party_rows universe short format.
	ProfileUniverseShort ProfileKind = "universe-short"
	// ProfileImageTextgen is the image prompt-writing call. It stays on the
	// user surface; it is not a dedicated image surface.
	ProfileImageTextgen ProfileKind = "image-textgen"
)

// NormalizedScene treats an empty kind as the scene shape. Specialized shapes
// must always name their kind explicitly.
func (k ProfileKind) Normalized() ProfileKind {
	if k == "" {
		return ProfileScene
	}
	return k
}

// SurfaceForProfile maps a profile to its audience surface. The image
// textgen call reads the scene's user surface.
func SurfaceForProfile(kind ProfileKind) promptscope.Surface {
	switch kind.Normalized() {
	case ProfilePartyPiggyback, ProfilePartyShort:
		return promptscope.Party
	case ProfileUniverseParty, ProfileUniverseShort:
		return promptscope.Universe
	default:
		return promptscope.User
	}
}

// ProfilePlan is the one description of a request shape. Callers fill the
// semantic pieces; Blocks owns the order.
type ProfilePlan struct {
	Kind     ProfileKind
	Surface  promptscope.Surface
	Grouping string
	ConnID   int64

	// BasePrefixHash is the engine payload prefix for profiles that reuse it
	// (scene, party piggyback, universe party). HashPrefix > 0 recomputes the
	// hash from the leading blocks instead.
	BasePrefixHash string
	// TrimPrefix is the number of leading blocks protected from trimming.
	TrimPrefix int
	// HashPrefix is the number of leading blocks covered by PrefixHash. Zero
	// means BasePrefixHash is the prefix.
	HashPrefix int
	MaxWindow  int

	Prefix           []Block
	ActiveInfo       *Block
	WrappedTurns     []Block
	Turns            []Block
	Lore             []Block
	Profile          []Block
	MemberInfo       *Block
	Example          *Block
	PostInstructions []Block
	PromptbookPost   []Block

	Notice    string
	PartyPost string
	Pre       string
	Style     string
	Scenario  string
	Focus     string
	// ImageModel expands {{image_model}} in the image-textgen profile.
	ImageModel string

	MainReply      string
	Reactions      string
	ReactionHeader string
	ReactionFooter string
	Pacing         string
	Post           string
	PostName       string
	Final          string
	FinalName      string
}

// Blocks returns the plan's blocks in the profile's exact order.
func (p ProfilePlan) Blocks() []Block {
	switch p.Kind.Normalized() {
	case ProfileScene:
		blocks := append([]Block{}, p.Prefix...)
		blocks = appendOptionalBlock(blocks, p.ActiveInfo)
		blocks = append(blocks, p.WrappedTurns...)
		if strings.TrimSpace(p.Notice) != "" {
			blocks = append(blocks, profileSystemBlock(SourceDeferredParty, "deferred-party", p.Notice))
			if strings.TrimSpace(p.PartyPost) != "" {
				blocks = append(blocks, profileUserBlock("party-post", p.PartyPost))
			}
		}
		blocks = append(blocks, p.PostInstructions...)
		blocks = append(blocks, p.PromptbookPost...)
		return appendProfileFinal(blocks, p.Final, p.FinalName)
	case ProfilePartyPiggyback:
		blocks := append([]Block{}, p.Prefix...)
		blocks = appendOptionalBlock(blocks, p.ActiveInfo)
		blocks = append(blocks, p.Profile...)
		blocks = append(blocks, p.Turns...)
		blocks = appendProfileMainReply(blocks, p.MainReply)
		blocks = appendProfilePartyPre(blocks, p.Pre)
		blocks = appendOptionalBlock(blocks, p.Example)
		blocks = appendOptionalBlock(blocks, p.MemberInfo)
		blocks = append(blocks, p.PromptbookPost...)
		return appendProfilePartyPost(blocks, p.Post)
	case ProfilePartyShort:
		blocks := appendProfilePartyPre(nil, p.Pre)
		blocks = appendOptionalBlock(blocks, p.Example)
		blocks = append(blocks, p.Lore...)
		blocks = append(blocks, p.Profile...)
		blocks = appendOptionalBlock(blocks, p.MemberInfo)
		blocks = append(blocks, p.Turns...)
		blocks = appendProfileMainReply(blocks, p.MainReply)
		blocks = append(blocks, p.PromptbookPost...)
		return appendProfilePartyPost(blocks, p.Post)
	case ProfileUniverseParty:
		blocks := append([]Block{}, p.Prefix...)
		blocks = appendOptionalBlock(blocks, p.MemberInfo)
		blocks = append(blocks, p.Turns...)
		blocks = appendProfileMainReply(blocks, p.MainReply)
		blocks = appendProfileReactions(blocks, p)
		blocks = appendProfilePacing(blocks, p.Pacing)
		blocks = append(blocks, profileUserBlock(p.PostName, p.Post))
		blocks = append(blocks, p.PromptbookPost...)
		return appendProfileFinal(blocks, p.Final, p.FinalName)
	case ProfileUniverseShort:
		blocks := append([]Block{}, p.Lore...)
		blocks = appendOptionalBlock(blocks, p.MemberInfo)
		blocks = append(blocks, p.Turns...)
		blocks = appendProfileMainReply(blocks, p.MainReply)
		blocks = appendProfileReactions(blocks, p)
		blocks = appendProfilePacing(blocks, p.Pacing)
		blocks = append(blocks, profileUserBlock(p.PostName, p.Post))
		blocks = append(blocks, p.PromptbookPost...)
		return appendProfileFinal(blocks, p.Final, p.FinalName)
	case ProfileImageTextgen:
		blocks := make([]Block, 0, len(p.Turns)+4)
		blocks = appendProfileImageBlock(blocks, "image-pre", p.Pre)
		blocks = appendProfileImageBlock(blocks, "image-style", p.Style)
		blocks = appendProfileImageBlock(blocks, "image-scenario", p.Scenario)
		blocks = append(blocks, p.Turns...)
		if focus := strings.TrimSpace(p.Focus); focus != "" {
			blocks = append(blocks, Block{
				Section: SectionVolatile, Source: SourceImagePrompt,
				Name: "image-focus", Role: "user", Text: focus,
			})
		}
		return blocks
	default:
		return append([]Block{}, p.Prefix...)
	}
}

func appendOptionalBlock(blocks []Block, block *Block) []Block {
	if block == nil {
		return blocks
	}
	return append(blocks, *block)
}

func profileSystemBlock(source Source, name, text string) Block {
	return Block{
		Section: SectionVolatile, Source: source,
		Name: name, Role: "system", Text: strings.TrimSpace(text),
	}
}

func profileUserBlock(name, text string) Block {
	return Block{
		Section: SectionVolatile, Source: SourceUniversePrompt,
		Name: name, Role: "user", Text: strings.TrimSpace(text),
	}
}

func appendProfileMainReply(blocks []Block, reply string) []Block {
	reply = strings.TrimSpace(reply)
	if reply == "" {
		return blocks
	}
	return append(blocks, Block{
		Section: SectionVolatile, Source: SourceTransientTurn,
		Name: "main", Role: "assistant", Text: reply,
	})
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

func appendProfileFinal(blocks []Block, final, name string) []Block {
	if strings.TrimSpace(final) == "" {
		return blocks
	}
	if name == "" {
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

// ProfileOptions carries the request-scoped inputs for BuildProfile.
type ProfileOptions struct {
	// ChatID and Identity derive the provider prompt cache key.
	ChatID   int64
	Identity string
	// Count tokenizes a block; nil counts runes.
	Count func(string) int
	// Cache controls the two provider cache hints.
	Cache defaults.ScrollCache
	// StoredPrefixHash/StoredResponseID are the entry's last stored id.
	StoredPrefixHash string
	StoredResponseID string
}

// BuildProfile assembles, trims, token-counts, and hashes one profile. It is
// pure so the manager and chat test doubles share one implementation.
func BuildProfile(plan ProfilePlan, opt ProfileOptions) Payload {
	count := opt.Count
	if count == nil {
		count = func(s string) int { return len([]rune(s)) }
	}
	blocks := plan.Blocks()
	for i := range blocks {
		if blocks[i].Tokens <= 0 && strings.TrimSpace(blocks[i].Text) != "" {
			blocks[i].Tokens = count(blocks[i].Text)
		}
	}
	trimmed, _ := TrimBlocks(blocks, plan.TrimPrefix, plan.MaxWindow, count)
	total := 0
	for _, b := range trimmed {
		total += b.Tokens
	}

	prefixHash := plan.BasePrefixHash
	if plan.HashPrefix > 0 {
		end := plan.HashPrefix
		if end > len(trimmed) {
			end = len(trimmed)
		}
		prefixHash = hashProfileBlocks(trimmed[:end])
	}

	promptCacheKey := ""
	if !strings.EqualFold(strings.TrimSpace(opt.Cache.PromptCacheKey), "off") && prefixHash != "" {
		promptCacheKey = "cd-" + shortHash(strconv.FormatInt(opt.ChatID, 10)+"|"+opt.Identity+"|"+prefixHash)
	}
	previousResponseID := ""
	if !strings.EqualFold(strings.TrimSpace(opt.Cache.PreviousResponseID), "off") &&
		opt.StoredResponseID != "" && opt.StoredPrefixHash != "" &&
		opt.StoredPrefixHash == prefixHash {
		previousResponseID = opt.StoredResponseID
	}

	return Payload{
		Kind:               plan.Kind.Normalized(),
		Blocks:             trimmed,
		TotalTokens:        total,
		MaxWindow:          plan.MaxWindow,
		PrefixHash:         prefixHash,
		PromptCacheKey:     promptCacheKey,
		PreviousResponseID: previousResponseID,
	}
}

// hashProfileBlocks hashes the stable leading block text. It mirrors the
// engine's static/scroll hash shape (section, source, text) so two profiles
// with the same prefix share the provider cache key.
func hashProfileBlocks(blocks []Block) string {
	h := sha256.New()
	for _, b := range blocks {
		h.Write([]byte(b.Section))
		h.Write([]byte{0})
		h.Write([]byte(b.Source))
		h.Write([]byte{0})
		h.Write([]byte(b.Text))
		h.Write([]byte{0})
	}
	return hex.EncodeToString(h.Sum(nil))
}

// TrimInfo reports one trim outcome for the debug view.
type TrimInfo struct {
	// TailTokens is the estimated size of the blocks after the protected
	// prefix.
	TailTokens int
	// Total is the estimated whole-prompt size after trimming.
	Total int
	// Trimmed is the number of history blocks dropped.
	Trimmed int
	// Over reports that the prompt still exceeds MaxWindow after trimming
	// every droppable block (instructions and the tail are never dropped).
	Over bool
}

// TrimBlocks fits blocks into maxWindow by dropping the oldest volatile turn
// blocks first, then the oldest summary-head blocks. The protected prefix
// (prefixLen blocks) and every instruction/tail block are kept: a reaction
// tail is never silently truncated into incoherence. maxWindow <= 0 disables
// trimming.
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
	// The newest chat turn is the current user prompt: never trim it, even
	// when the prompt is over budget (the model must receive the prompt).
	newestTurn := -1
	for i, b := range blocks {
		if b.Source == SourceChatTurn {
			newestTurn = i
		}
	}
	if maxWindow > 0 && total > maxWindow {
		// Volatile history first (oldest first), then summary head.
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
