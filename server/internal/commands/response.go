package commands

import (
	"strings"

	"chronicles-decree/server/internal/regex"
)

// TransformResponse orchestrates one reply's response transform:
//
//  1. Registered action tags are stripped from the text (authoritative: final
//     visible text never contains registered tags; unknown tags stay visible).
//     When in.Final, the number of stripped spans is reported as Retractions.
//  2. Response regex rules run on the tag-free visible text: the full pass on
//     final text, the partial pass while streaming. Response rules therefore
//     never see action tag markup, and the rewritten visible text replaces the
//     provider text once.
//  3. Command texts from response regex rules, followed by the bodies of
//     registered action tags with Commands=true in registration/block order,
//     are macro-expanded once (via in.ExpandCommandMacros when non-nil),
//     trimmed, blank-dropped, and returned in stable order.
//
// TransformResponse never dispatches action handlers and never returns
// handler/parse errors: Blocks are returned as post-commit dispatch input for
// ActionRegistry.Process/owning managers, and regex invalid rules were already
// skipped at compile time.
func TransformResponse(rt ResponseTransform, in ResponseInput) ResponseOutput {
	var out ResponseOutput
	visible := in.Text
	var blocks []ActionBlock
	if rt.Actions != nil {
		var spans int
		visible, blocks, spans = rt.Actions.Extract(in.Text)
		out.Blocks = blocks
		if in.Final {
			out.Retractions = spans
		}
	}

	var rawCommands []regex.Command
	if rt.Regex != nil {
		visible, rawCommands = applyRegexResponse(rt.Regex, visible, in.Target, in.Final)
	}

	expand := in.ExpandCommandMacros
	var commands []GeneratedCommand
	appendCommand := func(text, character string, ownRule bool) {
		if expand != nil {
			text = expand(text)
		}
		text = strings.TrimSpace(text)
		if text != "" {
			commands = append(commands, GeneratedCommand{Text: text, Character: character, OwnRule: ownRule})
		}
	}
	for _, cmd := range rawCommands {
		appendCommand(cmd.Text, cmd.Owner, cmd.Own)
	}
	if rt.Actions != nil {
		tags := rt.Actions.tagMap()
		for _, block := range blocks {
			tag, ok := tags[block.Tag]
			if !ok || !tag.Commands {
				continue
			}
			if in.AllowBlockCommands != nil && !in.AllowBlockCommands(block.Tag) {
				continue
			}
			for _, body := range block.Bodies {
				if tag.Command != "" {
					body = "/" + tag.Command + " " + body
				}
				appendCommand(body, "", false)
			}
		}
	}
	if len(commands) > 0 {
		out.Commands = commands
	}
	out.Text = strings.TrimSpace(visible)
	return out
}

func applyRegexResponse(engine *regex.Engine, text, target string, final bool) (string, []regex.Command) {
	if final {
		return engine.ApplyResponse(text, target)
	}
	return engine.ApplyResponsePartial(text, target)
}
