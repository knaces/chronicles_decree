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

	var rawCommands []string
	if rt.Regex != nil {
		visible, rawCommands = applyRegexResponse(rt.Regex, visible, in.Target, in.Final)
	}

	expand := in.ExpandCommandMacros
	var commands []string
	appendCommand := func(text string) {
		if expand != nil {
			text = expand(text)
		}
		text = strings.TrimSpace(text)
		if text != "" {
			commands = append(commands, text)
		}
	}
	for _, text := range rawCommands {
		appendCommand(text)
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
				appendCommand(body)
			}
		}
	}
	if len(commands) > 0 {
		out.Commands = commands
	}
	out.Text = strings.TrimSpace(visible)
	return out
}

func applyRegexResponse(engine *regex.Engine, text, target string, final bool) (string, []string) {
	var (
		out  string
		cmds []regex.Command
	)
	if final {
		out, cmds = engine.ApplyResponse(text, target)
	} else {
		out, cmds = engine.ApplyResponsePartial(text, target)
	}
	if len(cmds) == 0 {
		return out, nil
	}
	texts := make([]string, 0, len(cmds))
	for _, cmd := range cmds {
		texts = append(texts, cmd.Text)
	}
	return out, texts
}
