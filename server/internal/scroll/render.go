package scroll

import (
	"strings"

	"chronicles-decree/server/internal/macros"
	"chronicles-decree/server/internal/regex"
)

// Message is one provider-agnostic prompt message.
type Message struct {
	Role    string
	Content string
}

// RenderRules carries the per-request transform context for RenderMessages.
type RenderRules struct {
	User       string
	Universe   string
	Self       string
	Party      string
	ImageModel string
	Roster     []string
	HasUser    bool
	FinalRole  string
	Regex      *regex.Engine
	Target     string

	// Optional speaker-tag configuration for member-attributed history posts.
	Names       map[string]string
	PartyPrefix string
	PartySuffix string
}

// BlockGroup classifies one block for request-side regex group matching.
func BlockGroup(source Source) string {
	switch source {
	case SourceScenarioInstruction, SourceScenarioPostInstruction:
		return regex.GroupScenario
	case SourceLorebookBaked, SourceLorebookAppend, SourceLorebookTransient,
		SourcePartyCast, SourceCharacterInfo, SourceDeferredParty:
		return regex.GroupLore
	case SourceChatTurn, SourceSummaryHead:
		return regex.GroupHistory
	default:
		return regex.GroupInstruction
	}
}

func isInstructionSource(source Source) bool {
	switch source {
	case SourceUniversePrompt, SourcePartyPrompt,
		SourceCardPostInstruction, SourceScenarioPostInstruction,
		SourceUserPostSupplement, SourceActionWriter, SourceFinalInstruction:
		return true
	default:
		return false
	}
}

func applyFinalRoleBlocks(blocks []Block, role string) []Block {
	if strings.TrimSpace(role) == "" {
		return blocks
	}
	for i := len(blocks) - 1; i >= 0; i-- {
		if strings.TrimSpace(blocks[i].Text) == "" {
			continue
		}
		if !isInstructionSource(blocks[i].Source) {
			return blocks
		}
		out := append([]Block(nil), blocks...)
		out[i].Role = strings.TrimSpace(role)
		return out
	}
	return blocks
}

// WrapMemberPost labels a member-attributed post. Empty prefix+suffix keep the
// historical "Name: text" speaker tag.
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

// RenderMessages is the sole block-to-message renderer. It expands runtime
// macros in one pass, applies request regex to each block, rewrites the
// trailing instruction role when FinalRole is set, drops empty blocks, adds
// speaker tags, clamps roles (empty -> user), and merges consecutive same-role
// messages with a blank line.
func RenderMessages(blocks []Block, rules RenderRules) []Message {
	work := applyFinalRoleBlocks(blocks, rules.FinalRole)

	historyTotal := 0
	for _, b := range work {
		if b.Source == SourceChatTurn {
			historyTotal++
		}
	}
	historySeen := 0
	target := strings.TrimSpace(rules.Target)
	if target == "" {
		target = regex.TargetUserMessage
	}
	ctx := macros.Context{
		User:       rules.User,
		Universe:   rules.Universe,
		Self:       rules.Self,
		Party:      rules.Party,
		ImageModel: rules.ImageModel,
		Roster:     rules.Roster,
		HasUser:    rules.HasUser,
	}
	msgs := make([]Message, 0, len(work))
	for _, b := range work {
		text := macros.Expand(b.Text, ctx)
		group, age := BlockGroup(b.Source), 0
		switch b.Source {
		case SourceChatTurn:
			age = historyTotal - 1 - historySeen
			historySeen++
		case SourceSummaryHead:
			age = historyTotal
		}
		if group != "" && rules.Regex != nil {
			text = rules.Regex.ApplyRequest(text, target, group, age)
		}
		text = strings.TrimSpace(text)
		if text == "" {
			continue
		}
		if member := strings.TrimSpace(b.Member); member != "" && member != "0" && len(rules.Names) > 1 {
			if name := strings.TrimSpace(rules.Names[member]); name != "" {
				text = WrapMemberPost(text, name, rules.PartyPrefix, rules.PartySuffix)
			}
		}
		role := strings.ToLower(strings.TrimSpace(b.Role))
		switch role {
		case "":
			role = "user"
		case "user", "assistant", "system":
		default:
			role = "system"
		}
		if n := len(msgs); n > 0 && msgs[n-1].Role == role {
			msgs[n-1].Content += "\n\n" + text
			continue
		}
		msgs = append(msgs, Message{Role: role, Content: text})
	}
	return msgs
}
