package scroll

import (
	"slices"
	"strings"

	"chronicles-decree/server/internal/macros"
	"chronicles-decree/server/internal/regex"
)

// Message is one provider-agnostic prompt message.
type Message struct {
	Role    string
	Content string
	// CacheBreaks are ascending byte offsets into Content where a reusable
	// prompt prefix ends.
	CacheBreaks []int
}

// markCacheBreak records a break at the current end of the message.
func (m *Message) markCacheBreak() {
	end := len(m.Content)
	if n := len(m.CacheBreaks); n > 0 && m.CacheBreaks[n-1] == end {
		return
	}
	m.CacheBreaks = append(m.CacheBreaks, end)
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

// blockGroup classifies one block for request-side regex group matching. A
// main that is a chat message is history (age 0), so it reads the same when it
// is sent and when it is a past turn; a continue directive is an instruction.
func blockGroup(b Block) string {
	switch b.Source {
	case SourceTransientTurn:
		if b.directive {
			return regex.GroupInstruction
		}
		return regex.GroupHistory
	case SourceScenarioInstruction, SourceScenarioPostInstruction:
		return regex.GroupScenario
	case SourceLorebookBaked, SourceLorebookAppend, SourceLorebookTransient,
		SourcePartyCast, SourceCharacterInfo, SourceDeferredParty:
		return regex.GroupLore
	case SourceChatTurn, SourceSummaryHead, SourceChatRecall:
		return regex.GroupHistory
	default:
		return regex.GroupInstruction
	}
}

func isInstructionSource(source Source) bool {
	switch source {
	case SourceUniversePrompt, SourcePartyPrompt,
		SourceCardPostInstruction, SourceScenarioPostInstruction,
		SourceUserPostSupplement, SourceActionWriter, SourceCOTInstruction, SourceFinalInstruction:
		return true
	default:
		return false
	}
}

func applyFinalRoleBlocks(blocks []Block, role string) []Block {
	if strings.TrimSpace(role) == "" {
		return blocks
	}
	// Main blocks are appended after profile tail blocks (post/final) and are
	// volatile tail content, not instruction blocks. Skip them so the trailing
	// instruction role rewrite still reaches the final instruction when a main
	// exists; any other non-instruction tail still stops the rewrite.
	//
	// A closing system instruction with no main after it is the request itself
	// (party and reaction calls), so it is sent as the user: a request ending
	// on system text after a reply reads as a reply to continue.
	role = strings.TrimSpace(role)
	closing := true
	for i := len(blocks) - 1; i >= 0; i-- {
		if strings.TrimSpace(blocks[i].Text) == "" {
			continue
		}
		if blocks[i].Source == SourceTransientTurn {
			closing = false
			continue
		}
		if !isInstructionSource(blocks[i].Source) {
			return blocks
		}
		out := append([]Block(nil), blocks...)
		if closing && role == "system" {
			role = "user"
		}
		out[i].Role = role
		// The COT instruction and the final one after it speak as one.
		if i > 0 && out[i].Source == SourceFinalInstruction && out[i-1].Source == SourceCOTInstruction {
			out[i-1].Role = role
		}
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

// CompileRules compiles the snapshot's scoped regex rule sets: card rules
// expand {{self}} with the card/universe name and profile rules keep it
// literal. It returns nil when both sections are empty.
func CompileRules(snap Snapshot, user, universe string) *regex.Engine {
	if snap.CardRules.Len() == 0 && snap.ProfileRules.Len() == 0 {
		return nil
	}
	engine, _ := regex.CompileScoped(snap.CardRules, snap.ProfileRules, user, universe)
	return engine.For(speakingCharacters(snap)...)
}

// speakingCharacters are the characters a party call writes for, or whose
// replies a call of the universe answers.
func speakingCharacters(snap Snapshot) []string {
	var out []string
	for _, member := range snap.Party.Members {
		if member.CharacterID != "" && slices.Contains(snap.PartyPrompts.Speakers, member.ID) {
			out = append(out, member.CharacterID)
		}
	}
	return out
}

// RuntimeRenderRules resolves the snapshot's macro/regex context for payload
// block preparation (macros + request regex run before trimming/token count).
// Profile kind selects the request target: party/universe shapes use the party
// generation request target, scene/image textgen use the user message target.
func RuntimeRenderRules(snap Snapshot, profile ProfileKind) RenderRules {
	user := strings.TrimSpace(snap.Settings.UserDisplayName)
	universe := strings.TrimSpace(snap.Settings.UniverseDisplayName)
	if universe == "" && snap.Card != nil {
		universe = strings.TrimSpace(snap.Card.Name)
	}
	roster := make([]string, 0, len(snap.Party.Members))
	hasUser := false
	for i, member := range snap.Party.Members {
		name := strings.TrimSpace(member.Name)
		if snap.Party.Names != nil {
			if n := strings.TrimSpace(snap.Party.Names[member.ID]); n != "" {
				name = n
			}
		}
		roster = append(roster, name)
		if i == 0 && member.IsUser {
			hasUser = true
		}
	}
	engine := CompileRules(snap, user, universe)
	target := regex.TargetUserMessage
	switch profile.Normalized() {
	case ProfilePartyPiggyback, ProfilePartyShort, ProfileUniverseParty, ProfileUniverseShort:
		target = regex.TargetPartyGenerationRequest
	}
	names := map[string]string(nil)
	if len(snap.Party.Names) > 0 {
		names = make(map[string]string, len(snap.Party.Names))
		for k, v := range snap.Party.Names {
			names[k] = v
		}
	}
	return RenderRules{
		User:       user,
		Universe:   universe,
		Self:       "",
		Party:      strings.TrimSpace(snap.PartyText),
		ImageModel: snap.ImageModel,
		Roster:     roster,
		HasUser:    hasUser,
		FinalRole:  snap.FinalRole,
		Regex:      engine,
		Target:     target,
		Names:      names,
	}
}

func (r RenderRules) macros() macros.Context {
	return macros.Context{
		User:       r.User,
		Universe:   r.Universe,
		Self:       r.Self,
		Party:      r.Party,
		ImageModel: r.ImageModel,
		Roster:     r.Roster,
		HasUser:    r.HasUser,
	}
}

// expandedCount counts text as it reads once its macros are filled in.
func (r RenderRules) expandedCount(count func(string) int) func(string) int {
	ctx := r.macros()
	return func(text string) int {
		if strings.Contains(text, "{{") {
			text = macros.Expand(text, ctx)
		}
		return countText(count, text)
	}
}

// PrepareBlocks runs the macro expansion and request-regex pass over blocks
// before trimming/token counting (design order: macros -> request rules ->
// trim/token count). Blocks are marked rendered so RenderMessages does not
// re-apply the transform; the returned copy carries updated text and tokens,
// and blocks that become empty are dropped.
func PrepareBlocks(blocks []Block, rules RenderRules, count func(string) int) []Block {
	if count == nil {
		count = func(s string) int { return len([]rune(s)) }
	}
	historyTotal := 0
	for _, b := range blocks {
		if b.Source == SourceChatTurn {
			historyTotal++
		}
	}
	historySeen := 0
	target := strings.TrimSpace(rules.Target)
	if target == "" {
		target = regex.TargetUserMessage
	}
	ctx := rules.macros()
	out := make([]Block, 0, len(blocks))
	for _, b := range blocks {
		group, age := blockGroup(b), 0
		switch b.Source {
		case SourceChatTurn:
			age = historyTotal - 1 - historySeen
			historySeen++
		case SourceSummaryHead, SourceChatRecall:
			age = historyTotal
		}
		text := macros.Expand(b.Text, ctx)
		if group != "" && rules.Regex != nil {
			text = rules.Regex.ApplyRequest(text, target, group, age)
		}
		text = strings.TrimSpace(text)
		b.Text = text
		if text == "" {
			b.Tokens = 0
		} else {
			b.Tokens = countText(count, text)
		}
		b.rendered = true
		out = append(out, b)
	}
	return out
}

// RenderMessages is the sole block-to-message renderer. It expands runtime
// macros in one pass, applies request regex to each block, rewrites the
// trailing instruction role when FinalRole is set, drops empty blocks, adds
// speaker tags, clamps roles (empty -> user), and merges consecutive same-role
// messages with a blank line. Blocks already prepared by payload assembly skip
// the macro/regex pass so each transform runs once.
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
		group, age := blockGroup(b), 0
		switch b.Source {
		case SourceChatTurn:
			age = historyTotal - 1 - historySeen
			historySeen++
		case SourceSummaryHead, SourceChatRecall:
			age = historyTotal
		}
		text := b.Text
		if !b.rendered {
			text = macros.Expand(b.Text, ctx)
			if group != "" && rules.Regex != nil {
				text = rules.Regex.ApplyRequest(text, target, group, age)
			}
		}
		text = strings.TrimSpace(text)
		if text == "" {
			// The prefix still ends here: keep the break on the text before it.
			if n := len(msgs); b.cacheBreak && n > 0 {
				msgs[n-1].markCacheBreak()
			}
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
		} else {
			msgs = append(msgs, Message{Role: role, Content: text})
		}
		if b.cacheBreak {
			msgs[len(msgs)-1].markCacheBreak()
		}
	}
	return msgs
}
