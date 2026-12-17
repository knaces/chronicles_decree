package generation

// gate.go owns the reply stream gate: it turns raw provider text into the one
// provisional visible string, withholds incomplete markup, and emits
// delta/retract events whose rune counts exactly match the flushed event log.

import (
	"strings"

	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/regex"
)

type deltaSink interface {
	emitDelta(stage, text string)
	emitRetract(stage string, runes int)
	flushDeltas()
}

// streamGate tracks one stage's provisional text. emitted is the logical text
// already handed to the sink; every change is applied as a rune-prefix diff so
// retract counts equal the runes removed from the provisional rollup.
type streamGate struct {
	engine       *regex.Engine
	actions      *commands.ActionRegistry
	target       string
	hideWrappers bool
	sink         deltaSink
	stage        string
	emitted      string
}

func newStreamGate(engine *regex.Engine, actions *commands.ActionRegistry, target string, hideWrappers bool, sink deltaSink, stage string) *streamGate {
	return &streamGate{
		engine:       engine,
		actions:      actions,
		target:       target,
		hideWrappers: hideWrappers,
		sink:         sink,
		stage:        stage,
	}
}

// desired computes the provisional visible text for raw: party wrappers,
// registered action tags, and response-rule spans are hidden; a trailing
// partial registered tag or wrapper tag is withheld until decidable.
func (g *streamGate) desired(raw string) string {
	text := raw
	if g.hideWrappers {
		text = stripPartyWrappersPartial(text)
	}
	if g.actions != nil {
		text, _ = g.actions.StreamGate(text)
		text = g.withholdPartialActionTag(text)
	}
	if g.engine != nil {
		text, _ = g.engine.ResponseStream(text, g.target)
	}
	return strings.TrimSpace(text)
}

func (g *streamGate) withholdPartialActionTag(text string) string {
	idx := strings.LastIndex(text, "<")
	if idx < 0 || idx < strings.LastIndex(text, ">") {
		return text
	}
	suffix := strings.ToLower(text[idx:])
	for _, tag := range g.actions.Tags() {
		if strings.HasPrefix("<"+tag+">", suffix) {
			return text[:idx]
		}
	}
	return text
}

// Update recomputes the desired visible text for the current raw text and
// emits the rune-exact delta/retract diff.
func (g *streamGate) Update(raw string) {
	g.setVisible(g.desired(raw))
}

// FinalSync overwrites the provisional text with the authoritative final
// visible text (trimmed), emitting any needed retraction/delta diff.
func (g *streamGate) FinalSync(finalVisible string) {
	g.setVisible(strings.TrimSpace(finalVisible))
}

// Flush flushes coalesced tail deltas before commit/stage terminal events.
func (g *streamGate) Flush() {
	if g.sink != nil {
		g.sink.flushDeltas()
	}
}

func (g *streamGate) setVisible(desired string) {
	if g.sink == nil || desired == g.emitted {
		return
	}
	prev := []rune(g.emitted)
	next := []rune(desired)
	prefix := 0
	for prefix < len(prev) && prefix < len(next) && prev[prefix] == next[prefix] {
		prefix++
	}
	if prefix < len(prev) {
		g.sink.emitRetract(g.stage, len(prev)-prefix)
	}
	if prefix < len(next) {
		g.sink.emitDelta(g.stage, string(next[prefix:]))
	}
	g.emitted = desired
}
