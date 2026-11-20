package scroll

import (
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/tokenizer"
)

// groupingGroup names the four wrapped prompt groups. The names are the
// inspector labels and stay stable.
const (
	groupInstructions = "instructions"
	groupScenario     = "scenario"
	groupCoreRefs     = "core-references"
	groupDynamicRefs  = "dynamic-references"
)

// delimiterBlock renders one header/footer block (nil when empty).
func delimiterBlock(section Section, name, text string, counter tokenizer.Counter) *Block {
	if text == "" {
		return nil
	}
	return &Block{
		Section: section, Source: SourceGrouping, Name: name,
		Role: "system", Text: text, Tokens: count(counter, text),
	}
}

// wrapRuns wraps every contiguous run of blocks whose Source is listed in
// sources with the given header/footer. Non-matching blocks (and the gaps
// between runs) stay in order. With both delimiters empty the input slice
// is returned unchanged.
func wrapRuns(blocks []Block, sources map[Source]bool, section Section,
	name, header, footer string, counter tokenizer.Counter) []Block {
	if header == "" && footer == "" {
		return blocks
	}
	out := make([]Block, 0, len(blocks)+4)
	inRun := false
	closeRun := func() {
		if !inRun {
			return
		}
		if block := delimiterBlock(section, name, footer, counter); block != nil {
			out = append(out, *block)
		}
		inRun = false
	}
	for _, block := range blocks {
		if sources[block.Source] {
			if !inRun {
				if open := delimiterBlock(section, name, header, counter); open != nil {
					out = append(out, *open)
				}
				inRun = true
			}
			out = append(out, block)
			continue
		}
		closeRun()
		out = append(out, block)
	}
	closeRun()
	return out
}

// groupingFor resolves the effective grouping: defaults overlaid with the
// profile's saved object.
func groupingFor(base defaults.User, profileConfig map[string]any) defaults.InstructGrouping {
	return defaults.MergeInstructGrouping(base.InstructGrouping, profileConfig["instruct_grouping"])
}

// applyGrouping wraps the static instruction/scenario/reference runs.
// Chat defines, party cast, state notes, and post instructions stay
// unwrapped (they are not one of the four configured groups).
func (e *Engine) applyGrouping(counter tokenizer.Counter, g defaults.InstructGrouping) {
	system := map[Source]bool{SourceCardInstruction: true, SourceCardExample: true, SourceUserSupplement: true}
	scenario := map[Source]bool{SourceScenarioInstruction: true}
	core := map[Source]bool{SourceLorebookBaked: true}
	// Rebuild from the raw run so a lore re-trim between rebuilds does not
	// wrap an already-grouped block.
	raw := e.staticRaw
	if raw == nil {
		raw = e.static
	}
	e.static = append([]Block(nil), raw...)
	e.static = wrapRuns(e.static, system, SectionStatic, groupInstructions,
		g.SystemHeader, g.SystemFooter, counter)
	e.static = wrapRuns(e.static, scenario, SectionStatic, groupScenario,
		g.ScenarioHeader, g.ScenarioFooter, counter)
	e.static = wrapRuns(e.static, core, SectionStatic, groupCoreRefs,
		g.StaticHeader, g.StaticFooter, counter)
}

// wrapTransient applies the dynamic-reference delimiters to the
// transient block rendered on every pull.
func (e *Engine) wrapTransient(blocks []Block) []Block {
	if len(blocks) == 0 {
		return blocks
	}
	return wrapRuns(blocks, map[Source]bool{SourceLorebookTransient: true},
		SectionTransient, groupDynamicRefs,
		e.grouping.VolatileHeader, e.grouping.VolatileFooter, e.counter)
}
