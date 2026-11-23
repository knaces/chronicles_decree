package chat

import (
	"context"
	"strings"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/regex"
	"chronicles-decree/server/src/scroll"
)

// reactionLayout selects the block order for one reaction prompt. The layouts
// differ only in where the shared pieces sit (cached prefix vs short lore,
// party profile vs reacting cast), not in how a piece is rendered.
type reactionLayout int

const (
	layoutUniverseUser reactionLayout = iota
	layoutUniverseParty
	layoutUniverseShort
	layoutPartyPiggyback
	layoutPartyShort
)

// reactionPlan is the one description of a reaction prompt. Callers fill the
// pieces and the layout; blocks() owns the ordering.
type reactionPlan struct {
	layout reactionLayout

	prefix  []scroll.Block
	turns   []scroll.Block
	lore    []scroll.Block
	profile []scroll.Block

	// activeInfo is the whole active roster (scene/user payload); memberInfo
	// is the reacting cast for this call.
	activeInfo *scroll.Block
	memberInfo *scroll.Block
	example    *scroll.Block

	wrappedTurns     []scroll.Block
	postInstructions []scroll.Block
	promptbookPost   []scroll.Block
	notice           string
	partyPost        string
	pre              string

	mainReply      string
	reactions      string
	reactionHeader string
	reactionFooter string
	pacing         string
	post           string
	postName       string
	final          string
	finalName      string

	prefixLen int
	maxWindow int
}

// reactionMessages renders one plan through the shared prepared-prompt path.
func (m *Manager) reactionMessages(ctx context.Context, chatID int64, plan reactionPlan) []api.Message {
	return m.renderMessages(ctx, chatID, plan.blocks(), plan.prefixLen, plan.maxWindow, plan.requestTarget()).Messages
}

// requestTarget maps the prompt layout to its request-side rule target.
func (p reactionPlan) requestTarget() string {
	switch p.layout {
	case layoutUniverseParty, layoutUniverseShort:
		return regex.TargetPartyMessage
	case layoutPartyPiggyback, layoutPartyShort:
		return regex.TargetPartyGenerationRequest
	default:
		return regex.TargetUserMessage
	}
}

// blocks assembles the prompt in the layout's exact order. The common pieces
// are appended through the same helpers so a change to the main-reply,
// reaction, pacing, post, or final shape applies to every layout that uses it.
func (p reactionPlan) blocks() []scroll.Block {
	blocks := make([]scroll.Block, 0, len(p.prefix)+len(p.turns)+len(p.lore)+len(p.profile)+12)
	switch p.layout {
	case layoutUniverseUser:
		blocks = append(blocks, p.prefix...)
		blocks = appendOptional(blocks, p.activeInfo)
		blocks = append(blocks, p.wrappedTurns...)
		if p.notice != "" {
			blocks = append(blocks, universeSystemBlock(scroll.SourceDeferredParty, "deferred-party", p.notice))
			if p.partyPost != "" {
				blocks = append(blocks, universeUserBlock("party-post", p.partyPost))
			}
		}
		blocks = append(blocks, p.postInstructions...)
		blocks = append(blocks, p.promptbookPost...)
		blocks = appendFinal(blocks, p.final, p.finalName)
	case layoutUniverseParty:
		blocks = append(blocks, p.prefix...)
		blocks = appendOptional(blocks, p.memberInfo)
		blocks = append(blocks, p.turns...)
		blocks = appendMainReply(blocks, p.mainReply)
		blocks = appendReactions(blocks, p)
		blocks = appendPacing(blocks, p.pacing)
		blocks = append(blocks, universeUserBlock(p.postName, p.post))
		blocks = append(blocks, p.promptbookPost...)
		blocks = appendFinal(blocks, p.final, p.finalName)
	case layoutUniverseShort:
		blocks = append(blocks, p.lore...)
		blocks = appendOptional(blocks, p.memberInfo)
		blocks = append(blocks, p.turns...)
		blocks = appendMainReply(blocks, p.mainReply)
		blocks = appendReactions(blocks, p)
		blocks = appendPacing(blocks, p.pacing)
		blocks = append(blocks, universeUserBlock(p.postName, p.post))
		blocks = append(blocks, p.promptbookPost...)
		blocks = appendFinal(blocks, p.final, p.finalName)
	case layoutPartyPiggyback:
		blocks = append(blocks, p.prefix...)
		blocks = appendOptional(blocks, p.activeInfo)
		blocks = append(blocks, p.profile...)
		blocks = append(blocks, p.turns...)
		blocks = appendMainReply(blocks, p.mainReply)
		blocks = appendPartyPre(blocks, p.pre)
		blocks = appendOptional(blocks, p.example)
		blocks = appendOptional(blocks, p.memberInfo)
		blocks = append(blocks, p.promptbookPost...)
		blocks = appendPartyPost(blocks, p.post)
	case layoutPartyShort:
		blocks = appendPartyPre(blocks, p.pre)
		blocks = appendOptional(blocks, p.example)
		blocks = append(blocks, p.lore...)
		blocks = append(blocks, p.profile...)
		blocks = appendOptional(blocks, p.memberInfo)
		blocks = append(blocks, p.turns...)
		blocks = appendMainReply(blocks, p.mainReply)
		blocks = append(blocks, p.promptbookPost...)
		blocks = appendPartyPost(blocks, p.post)
	}
	return blocks
}

func appendOptional(blocks []scroll.Block, block *scroll.Block) []scroll.Block {
	if block == nil {
		return blocks
	}
	return append(blocks, *block)
}

func appendMainReply(blocks []scroll.Block, reply string) []scroll.Block {
	reply = strings.TrimSpace(reply)
	if reply == "" {
		return blocks
	}
	return append(blocks, scroll.Block{
		Section: scroll.SectionVolatile, Source: scroll.SourceTransientTurn,
		Name: "main", Role: "assistant", Text: reply,
	})
}

func appendReactions(blocks []scroll.Block, p reactionPlan) []scroll.Block {
	if p.reactions == "" {
		return blocks
	}
	return append(blocks, universeSystemBlock(scroll.SourcePartyReaction, "party",
		wrapText(p.reactions, p.reactionHeader, p.reactionFooter)))
}

func appendPacing(blocks []scroll.Block, pacing string) []scroll.Block {
	if pacing == "" {
		return blocks
	}
	return append(blocks, universeSystemBlock(scroll.SourceUniversePrompt, "party-pacing", pacing))
}

func appendFinal(blocks []scroll.Block, final, name string) []scroll.Block {
	if final == "" {
		return blocks
	}
	return append(blocks, universeSystemBlock(scroll.SourceFinalInstruction, name, final))
}

func appendPartyPre(blocks []scroll.Block, pre string) []scroll.Block {
	if strings.TrimSpace(pre) == "" {
		return blocks
	}
	return append(blocks, partyPromptBlock("party-pre", "system", pre))
}

func appendPartyPost(blocks []scroll.Block, post string) []scroll.Block {
	if strings.TrimSpace(post) == "" {
		return blocks
	}
	return append(blocks, partyPromptBlock("party-post", "user", post))
}
