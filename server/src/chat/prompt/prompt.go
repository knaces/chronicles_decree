// Package prompt converts ordered Scroll blocks into provider messages.
//
// It is the ONE place that expands macros, applies inbound regex, tags
// speakers, clamps roles, merges consecutive same-role runs, and enforces
// the final-message role. Scene, party, universe-reaction, image-prompt, and
// debug-preview builders all call Messages, so a rule added here applies to
// every LLM surface instead of one of them.
package prompt

import (
	"strings"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/macros"
	"chronicles-decree/server/src/regex"
	"chronicles-decree/server/src/scroll"
)

// Rules carries the per-request transform context.
type Rules struct {
	// User expands {{user}} (profile name; empty uses the macros default).
	User string
	// Universe expands {{universe}} (active card display name); empty
	// leaves the token literal.
	Universe string
	// ImageModel expands {{image_model}} inside the image-textgen profile.
	ImageModel string
	// Names maps party member ids to display names for speaker tags. It
	// should cover the whole roster (including disabled/offstage members)
	// so historical speakers stay attributable.
	Names map[int64]string
	// Roster is the ordered display-name list for {{allparty}} /
	// {{allnotuser}}. RosterHasUser says roster[0] is the user row (id 0),
	// so {{allnotuser}} can exclude it positionally. Empty leaves the
	// tokens literal.
	Roster        []string
	RosterHasUser bool
	// PartyPrefix/PartySuffix wrap member-attributed history posts in
	// multi-party prompts. {{self}} expands to the post owner. When both
	// are empty the historical "Name: text" speaker tag is used.
	PartyPrefix string
	PartySuffix string
	// Regex applies request-side transforms to every block for the selected
	// target.
	Regex *regex.Engine
	// Target selects which request the rules apply to (user_message,
	// party_message, or party_generation_request). Empty uses user_message.
	Target string
	// FinalRole forces the last message's role ("user" default, "system"
	// for providers that need the instruction as a system message). Empty
	// leaves the block role unchanged. Applied after merging.
	FinalRole string
}

// BlockGroup classifies one Scroll block for request-side rule matching.
// Empty means the block is structural (grouping delimiters) and is never
// matched.
func BlockGroup(source scroll.Source) string {
	switch source {
	case scroll.SourceGrouping:
		return ""
	case scroll.SourceScenarioInstruction, scroll.SourceScenarioPostInstruction:
		return regex.GroupScenario
	case scroll.SourceLorebookBaked, scroll.SourceLorebookAppend,
		scroll.SourceLorebookTransient, scroll.SourcePartyCast,
		scroll.SourceDynamicNote, scroll.SourceCharacterInfo:
		return regex.GroupLore
	case scroll.SourceChatTurn, scroll.SourceSummaryHead:
		return regex.GroupHistory
	default:
		return regex.GroupInstruction
	}
}

// Messages flattens blocks into provider messages in order:
//   - {{user}} expansion, then request rules, then trim; empty blocks drop
//   - speaker tags for member-attributed blocks when the roster has >1 name
//   - role clamp (anything not user/assistant/system becomes system)
//   - consecutive same-role runs merged with a blank line
//   - FinalRole moves the trailing instruction block's role, never a chat
//     turn: the user's current prompt stays a user message
func Messages(blocks []scroll.Block, r Rules) []api.Message {
	blocks = applyFinalRoleBlocks(blocks, r.FinalRole)
	historyTotal := 0
	for _, b := range blocks {
		if b.Source == scroll.SourceChatTurn {
			historyTotal++
		}
	}
	historySeen := 0
	target := r.Target
	if target == "" {
		target = regex.TargetUserMessage
	}
	msgs := make([]api.Message, 0, len(blocks))
	for _, b := range blocks {
		text := macros.ExpandAll(b.Text, r.User, r.Roster, r.RosterHasUser)
		text = macros.ExpandUniverse(text, r.Universe)
		text = macros.ExpandImageModel(text, r.ImageModel)
		group, age := BlockGroup(b.Source), 0
		switch b.Source {
		case scroll.SourceChatTurn:
			// Newest-first: 0 is the last reply.
			age = historyTotal - 1 - historySeen
			historySeen++
		case scroll.SourceSummaryHead:
			// The summary head is older than every kept turn.
			age = historyTotal
		}
		if group != "" {
			text = r.Regex.ApplyRequest(text, target, group, age)
		}
		text = strings.TrimSpace(text)
		if text == "" {
			continue
		}
		if b.Member != nil && *b.Member > 0 && len(r.Names) > 1 {
			if name := identity.DisplayName(r.Names[*b.Member]); name != "" {
				text = WrapMemberPost(text, name, r.PartyPrefix, r.PartySuffix)
			}
		}
		role := b.Role
		switch role {
		case "user", "assistant", "system":
		default:
			role = "system"
		}
		if n := len(msgs); n > 0 && msgs[n-1].Role == role {
			msgs[n-1].Content += "\n\n" + text
			continue
		}
		msgs = append(msgs, api.Message{Role: role, Content: text})
	}
	return msgs
}

// WrapMemberPost labels a party-authored post. The configurable wrap wins;
// empty prefix+suffix keep the historical "Name: text" speaker tag.
func WrapMemberPost(text, self, prefix, suffix string) string {
	prefix = strings.TrimSpace(macros.ExpandSelf(prefix, self))
	suffix = strings.TrimSpace(macros.ExpandSelf(suffix, self))
	if prefix == "" && suffix == "" {
		return self + ": " + text
	}
	var b strings.Builder
	if prefix != "" {
		b.WriteString(prefix)
		b.WriteString("\n")
	}
	b.WriteString(text)
	if suffix != "" {
		b.WriteString("\n")
		b.WriteString(suffix)
	}
	return b.String()
}

// applyFinalRoleBlocks rewrites the role of the trailing instruction block
// (universe prompt, party prompt, or a card/scenario post instruction).
// A trailing chat turn is the user's current prompt and is never rewritten;
// neither is an assistant tail.
func applyFinalRoleBlocks(blocks []scroll.Block, role string) []scroll.Block {
	if role == "" {
		return blocks
	}
	for i := len(blocks) - 1; i >= 0; i-- {
		if strings.TrimSpace(blocks[i].Text) == "" {
			continue
		}
		if !isInstructionSource(blocks[i].Source) {
			return blocks
		}
		out := append([]scroll.Block(nil), blocks...)
		out[i].Role = role
		return out
	}
	return blocks
}

func isInstructionSource(source scroll.Source) bool {
	switch source {
	case scroll.SourceUniversePrompt, scroll.SourcePartyPrompt,
		scroll.SourceCardPostInstruction, scroll.SourceScenarioPostInstruction,
		scroll.SourceUserPostSupplement, scroll.SourceActionWriter:
		return true
	default:
		return false
	}
}

// BudgetInfo reports one Budget outcome for the debug view. It is the scroll
// trim contract; prompt keeps the name for existing callers.
type BudgetInfo = scroll.TrimInfo

// Budget fits blocks into maxWindow through the one scroll trim
// implementation. The cached prefix (prefixLen blocks) and every
// instruction/tail block are protected: a reaction tail is never silently
// truncated into incoherence. maxWindow <= 0 disables trimming.
func Budget(blocks []scroll.Block, prefixLen, maxWindow int, count func(string) int) ([]scroll.Block, BudgetInfo) {
	return scroll.TrimBlocks(blocks, prefixLen, maxWindow, count)
}
