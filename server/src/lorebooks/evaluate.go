package lorebooks

import (
	mathrand "math/rand/v2"
	"sort"
	"strings"

	"chronicles-decree/server/src/textmatch"
)

// Triggered reports whether an entry's deterministic conditions (turn
// count or keyword/BM25) match the context. Probability is a separate
// trigger path evaluated by Evaluate (callers that skip probability
// entries use this to keep them out of the baked/append paths).
func (e Entry) Triggered(ctx Context, loreCorpus string) bool {
	matched, roll := e.trigger(ctx, loreCorpus, nil)
	if roll {
		// Probability is the last trigger path and needs a roll; the
		// deterministic answer here is "no".
		return false
	}
	return matched
}

// scopeKey identifies the context text an entry scans. Entries sharing a
// scope shape (the common case) share one prepared text per evaluation.
type scopeKey struct {
	chat, instructions, activeParty, lorebooks bool
	matchTurns, matchTokenWindow               int
	turnType                                   string
	corpus                                     string
}

func (e Entry) scopeKey(corpus string) scopeKey {
	key := scopeKey{
		chat: e.Scope.Chat, instructions: e.Scope.Instructions,
		activeParty: e.Scope.ActiveParty, lorebooks: e.Scope.Lorebooks,
		matchTurns: e.MatchTurns, matchTokenWindow: e.MatchTokenWindow,
		turnType: e.TurnType,
	}
	if e.Scope.Lorebooks {
		key.corpus = corpus
	}
	return key
}

// trigger evaluates the entry's conditions in priority order: turn-count
// cadence, keyword/BM25, then probability. Conditions are OR'd — the first
// satisfied condition triggers. roll reports that only the probability
// path remains (the caller supplies the random source). With no configured
// condition the entry is always-on (the deliberate default).
func (e Entry) trigger(ctx Context, corpus string, cache map[scopeKey]*textmatch.Prepared) (matched, roll bool) {
	if !e.Enabled {
		return false, false
	}
	if e.turnCondition(ctx) {
		return true, false
	}
	if len(e.Keywords) > 0 {
		var prepared *textmatch.Prepared
		if cache == nil {
			p := textmatch.Prepare(e.scopedText(ctx, corpus))
			prepared = &p
		} else {
			key := e.scopeKey(corpus)
			cached, ok := cache[key]
			if !ok {
				p := textmatch.Prepare(e.scopedText(ctx, corpus))
				cache[key] = &p
				cached = &p
			}
			prepared = cached
		}
		// The window/scope text only matters to the keyword matcher.
		if !prepared.Empty() && e.keywordGate(prepared) {
			return true, false
		}
	}
	if e.ProbabilitySet {
		if e.Probability > 0 {
			return false, true
		}
		// An explicit 0 disables the probability method. It is a configured
		// method, so it must not fall through to the always-on default.
		return false, false
	}
	// No method configured at all: always-on (the deliberate default).
	// A configured method that missed must not fall through to here.
	return e.TurnCount <= 0 && len(e.Keywords) == 0, false
}

// turnCondition reports whether the on_turn_count cadence fires. CurrentTurn
// is the zero-based universe-main-response index, so a turn count of 1 fires
// on turn 0 (the greeting/first reply), 2 fires on 0, 2, 4, and so on.
func (e Entry) turnCondition(ctx Context) bool {
	if e.TurnCount <= 0 {
		return false
	}
	return ctx.CurrentTurn%e.TurnCount == 0
}

// keywordGate applies the keyword/BM25 methods (passes when no keyword
// method is configured; callers only reach it with a list).
func (e Entry) keywordGate(prepared *textmatch.Prepared) bool {
	if len(e.Keywords) == 0 {
		return true
	}
	if prepared.Keywords(e.Keywords, e.Fuzzy) {
		return true
	}
	return e.BM25Enabled && prepared.BM25(e.Keywords, e.BM25)
}

func (e Entry) scopedText(ctx Context, loreCorpus string) string {
	var b strings.Builder
	if e.Scope.Chat {
		window := windowTurns(ctx.Chat, e.MatchTurns, e.MatchTokenWindow)
		for _, t := range window {
			if !turnMatches(t, e.TurnType) {
				continue
			}
			b.WriteString(t.Text)
			b.WriteString("\n")
		}
	}
	if e.Scope.Instructions {
		b.WriteString(ctx.Instructions)
		b.WriteString("\n")
	}
	if e.Scope.ActiveParty {
		b.WriteString(ctx.ActiveParty)
		b.WriteString("\n")
	}
	if e.Scope.Lorebooks {
		b.WriteString(loreCorpus)
	}
	return strings.TrimSpace(b.String())
}

func turnMatches(t Turn, turnType string) bool {
	switch turnType {
	case TurnUser:
		return t.Role == "user"
	case TurnUniverse:
		// Universe main responses are assistant replies to the user. The
		// greeting is one (origin "greeting"), and party replies are not.
		return t.Role == "assistant" && (t.Member == nil || *t.Member == 0) && t.Origin != "party"
	default:
		return true
	}
}

// UniverseTurnIndex is the zero-based count of universe main responses
// (assistant replies to the user, excluding party). The greeting counts as
// turn 0; a chat with no universe response yet is also turn 0.
func UniverseTurnIndex(chat []Turn) int {
	count := 0
	for _, t := range chat {
		if turnMatches(t, TurnUniverse) {
			count++
		}
	}
	if count <= 1 {
		return 0
	}
	return count - 1
}

// windowTurns returns the trailing turns selected by the match window:
// at least matchTurns turns and at least tokenWindow tokens (walking
// further back only while older text exists).
func windowTurns(turns []Turn, matchTurns, tokenWindow int) []Turn {
	if len(turns) == 0 {
		return nil
	}
	start := len(turns) - matchTurns
	if matchTurns <= 0 {
		start = len(turns)
	}
	if start < 0 {
		start = 0
	}
	tokens := 0
	for i := start; i < len(turns); i++ {
		tokens += turns[i].Tokens
	}
	for start > 0 && tokens < tokenWindow {
		start--
		tokens += turns[start].Tokens
	}
	return turns[start:]
}

// Evaluate triggers entries against the context. Placements:
// static for normal matches (baked on rebuild), transient for entries
// marked transient or fired by probability.
func Evaluate(entries []Entry, ctx Context, rand func() float64) []Match {
	if rand == nil {
		rand = mathrand.Float64
	}
	maxLevel := 0
	for _, e := range entries {
		if e.Scope.RecursionMax > maxLevel {
			maxLevel = e.Scope.RecursionMax
		}
	}
	chosen := make(map[string]Match)
	corpus := ""
	prepared := map[scopeKey]*textmatch.Prepared{}
	for level := 0; level <= maxLevel; level++ {
		added := false
		for _, e := range entries {
			if !e.Enabled {
				continue
			}
			if _, ok := chosen[e.Tag()]; ok {
				continue
			}
			if e.Scope.RecursionOnly > level {
				continue
			}
			if e.Scope.RecursionOnly > 0 && level == 0 {
				continue
			}
			matched, roll := e.trigger(ctx, corpus, prepared)
			if !matched && !roll {
				continue
			}
			// Probability is a trigger path, not an AND gate: it is only
			// rolled when neither the turn cadence nor a keyword matched,
			// and a probability-fired reference is always transient.
			placement := PlacementStatic
			if e.Transient {
				placement = PlacementTransient
			}
			if roll {
				if rand() >= e.Probability/100 {
					continue
				}
				placement = PlacementTransient
			}
			chosen[e.Tag()] = Match{Entry: e, Placement: placement}
			corpus += e.Description + "\n"
			added = true
		}
		if !added {
			break
		}
	}
	out := make([]Match, 0, len(chosen))
	for _, m := range chosen {
		out = append(out, m)
	}
	sort.SliceStable(out, func(i, j int) bool {
		pi, pj := out[i].Entry.Priority, out[j].Entry.Priority
		if pi != pj {
			return pi < pj
		}
		return out[i].Entry.Tag() < out[j].Entry.Tag()
	})
	return out
}
