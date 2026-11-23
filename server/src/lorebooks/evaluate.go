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
	// Level 0, probability suppressed: this is the deterministic answer only.
	matched, roll := e.trigger(ctx, loreCorpus, nil, false, false)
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

// trigger evaluates the entry's conditions in priority order for one pull:
// turn-count cadence, keyword, score, then probability. Conditions are OR'd,
// and the first satisfied condition triggers, so later methods are never
// consulted for that entry.
//
// recursion asks only for the keyword method. Cadence and probability are
// pull-level facts already resolved at level 0, and score matching is limited
// to level 0 because rescanning a growing corpus with BM25 is the expensive
// path. allowProbability is false once this pull has already rolled the entry,
// so a reference can never be rolled twice.
func (e Entry) trigger(ctx Context, corpus string, cache map[scopeKey]*textmatch.Prepared, recursion, allowProbability bool) (matched, roll bool) {
	if !e.Enabled {
		return false, false
	}
	if recursion {
		if len(e.Keywords) == 0 {
			return false, false
		}
		return e.keywordMatch(ctx, corpus, cache, false), false
	}
	if e.turnCondition(ctx) {
		return true, false
	}
	if len(e.Keywords) > 0 && e.keywordMatch(ctx, corpus, cache, true) {
		return true, false
	}
	if e.ProbabilitySet {
		if !allowProbability {
			// Rolled elsewhere in this pull and did not fire. The method is
			// settled and must not fall through to the always-on default.
			return false, false
		}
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

// keywordMatch applies the keyword method and, when withScore is set, the
// score method as its fallback. Recursion passes call it with withScore false:
// keyword matching is the cheap, chainable method; BM25 over a growing corpus
// is not. Callers only reach it with a keyword list.
func (e Entry) keywordMatch(ctx Context, corpus string, cache map[scopeKey]*textmatch.Prepared, withScore bool) bool {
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
	if prepared.Empty() {
		return false
	}
	if prepared.Keywords(e.Keywords, e.Fuzzy) {
		return true
	}
	return withScore && e.BM25Enabled && prepared.BM25(e.Keywords, e.BM25)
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

// Evaluate triggers entries against the context. Placements: static for normal
// matches (baked on rebuild), transient for entries marked transient or fired
// by probability.
//
// Pass 0 evaluates every configured method. Further passes exist only for
// keyword recursion (SillyTavern-style): the text of entries chosen so far is
// appended to the scanned corpus and entries that may recurse are re-tested on
// keywords alone. Cadence and probability are pull-level facts and are never
// re-evaluated, and a probability roll happens at most once per entry per pull.
func Evaluate(entries []Entry, ctx Context, rand func() float64) []Match {
	if rand == nil {
		rand = mathrand.Float64
	}
	// Only keyword entries can extend the chain, so only they raise the depth.
	maxLevel := 0
	for _, e := range entries {
		if len(e.Keywords) > 0 && e.Scope.RecursionMax > maxLevel {
			maxLevel = e.Scope.RecursionMax
		}
	}
	chosen := make(map[string]Match)
	corpus := ""
	prepared := map[scopeKey]*textmatch.Prepared{}
	rolled := make(map[string]bool) // probability already rolled in this pull
	for level := 0; level <= maxLevel; level++ {
		added := false
		// Text activated in this pass feeds the next one only. Growing the
		// corpus mid-pass would make results depend on entry order and would
		// let a depth-0 evaluation recurse silently.
		var passText strings.Builder
		for _, e := range entries {
			if !e.Enabled {
				continue
			}
			if _, ok := chosen[e.Tag()]; ok {
				continue
			}
			if level == 0 {
				// "Recursion only" entries wait for a pass fed by another
				// reference; they never fire as a first match.
				if e.Scope.RecursionOnly > 0 {
					continue
				}
			} else {
				// An entry only recurses as far as its own scope allows.
				if e.Scope.RecursionMax < level {
					continue
				}
				if e.Scope.RecursionOnly > level {
					continue
				}
				// A recursion pass re-tests only corpus-dependent keyword
				// matches; everything else was settled in pass 0.
				if len(e.Keywords) == 0 {
					continue
				}
			}
			// A transient entry's placement is already volatile, so rolling
			// its probability first cannot change the outcome and skips the
			// keyword/score work when it fires. A failed roll falls through:
			// the methods are OR'd.
			if level == 0 && e.Transient && e.ProbabilitySet && e.Probability > 0 {
				rolled[e.Tag()] = true
				if rand() < e.Probability/100 {
					chosen[e.Tag()] = Match{Entry: e, Placement: PlacementTransient}
					passText.WriteString(e.Description + "\n")
					added = true
					continue
				}
			}
			matched, roll := e.trigger(ctx, corpus, prepared, level > 0, !rolled[e.Tag()])
			if roll {
				rolled[e.Tag()] = true
				// Probability is a trigger path, not an AND gate: it is only
				// rolled when neither the cadence nor a keyword matched, and a
				// probability-fired reference is always transient.
				if rand() >= e.Probability/100 {
					continue
				}
				chosen[e.Tag()] = Match{Entry: e, Placement: PlacementTransient}
				passText.WriteString(e.Description + "\n")
				added = true
				continue
			}
			if !matched {
				continue
			}
			placement := PlacementStatic
			if e.Transient {
				placement = PlacementTransient
			}
			chosen[e.Tag()] = Match{Entry: e, Placement: placement}
			passText.WriteString(e.Description + "\n")
			added = true
		}
		// The next pass scans the text this pass activated.
		corpus += passText.String()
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
