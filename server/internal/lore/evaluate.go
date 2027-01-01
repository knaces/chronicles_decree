package lore

import (
	mathrand "math/rand/v2"
	"sort"
	"strings"

	"chronicles-decree/server/internal/promptscope"
)

// scopeKey identifies the context text an entry scans. Entries sharing a
// scope shape share one prepared text per evaluation pass.
type scopeKey struct {
	chat, instructions, activeParty, lorebooks bool
	matchTurns, matchTokenWindow               int
	turnType                                   string
	joined                                     int // entries scanned so far
	usedThrough                                int
}

func (e Entry) scopeKey(ctx Context, corpus []string) scopeKey {
	key := scopeKey{
		chat: e.Scope.Chat, instructions: e.Scope.Instructions,
		activeParty: e.Scope.ActiveParty, lorebooks: e.Scope.Lorebooks,
		matchTurns: e.MatchTurns, matchTokenWindow: e.MatchTokenWindow,
		turnType: e.TurnType, usedThrough: e.usedThrough(ctx),
	}
	if e.Scope.Lorebooks {
		key.joined = len(corpus)
	}
	return key
}

// trigger evaluates the entry's conditions in order for one pull: cadence,
// keyword, then probability. Relevance comes after all of them, in Evaluate. Conditions are OR'd and the first
// satisfied condition triggers, so later methods are never consulted.
//
// recursion asks only for the keyword method. Cadence and probability are
// pull-level facts settled in pass 0.
// allowProbability is false once this pull has already rolled the entry or in
// a recursion pass, so probability is never duplicated.
func (e Entry) trigger(ctx Context, corpus []string, cache map[scopeKey]*preparedText, recursion, allowProbability bool) (matched, roll bool) {
	if !e.Enabled {
		return false, false
	}
	if recursion {
		if len(e.Keywords) == 0 {
			return false, false
		}
		return e.throughOthers().keywordMatch(ctx, corpus, cache, true), false
	}
	if e.turnCondition(ctx) {
		return true, false
	}
	if len(e.Keywords) > 0 && e.keywordMatch(ctx, corpus, cache, false) {
		return true, false
	}
	if e.ProbabilitySet {
		if !allowProbability {
			// Rolled elsewhere in this pull and did not fire, or probability
			// is suppressed by the caller.
			return false, false
		}
		if e.Probability > 0 {
			return false, true
		}
		// An explicit 0 disables the probability method.
		return false, false
	}
	// Without a trigger an entry never joins by itself: "always" is a cadence of
	// 1. A roll at the start that passed is the trigger when there is no other.
	return e.ProbabilityGate && e.TurnCount <= 0 && len(e.Keywords) == 0 && !e.Relevance, false
}

// throughOthers is the entry as a recursion pass scans it. One that joins only
// through others reads nothing but the entries that joined, whatever else its
// scope names: a keyword in the chat is not another entry.
func (e Entry) throughOthers() Entry {
	if e.Scope.RecursionOnly > 0 {
		e.Scope.Chat, e.Scope.Instructions, e.Scope.ActiveParty, e.Scope.Lorebooks = false, false, false, true
	}
	return e
}

// keywordMatch applies the keyword method, in a recursion pass when chained is
// set. Callers only reach it with a keyword list.
func (e Entry) keywordMatch(ctx Context, corpus []string, cache map[scopeKey]*preparedText, chained bool) bool {
	key := e.scopeKey(ctx, corpus)
	prepared, ok := cache[key]
	if !ok {
		prepared = prepareText(e.scopedText(ctx, corpus)...)
		cache[key] = prepared
	}
	return !prepared.Empty() && prepared.Keywords(e.triggerKeywords(), e.Fuzzy, e.WordOrder, chained)
}

// turnCondition reports whether on_turn_count cadence fires. CurrentTurn is
// the zero-based universe-main-response index, so a turn count of 1 fires on
// turn 0 and 2 fires on 0, 2, 4, and so on.
func (e Entry) turnCondition(ctx Context) bool {
	if e.TurnCount <= 0 {
		return false
	}
	return ctx.CurrentTurn%e.TurnCount == 0
}

// scannedTurns are the chat messages the entry reads.
func (e Entry) scannedTurns(ctx Context, window []Turn) []Turn {
	if fresh := turnsAfter(ctx.Chat, e.usedThrough(ctx)); len(fresh) < len(window) {
		window = fresh
	}
	out := make([]Turn, 0, len(window))
	for _, t := range window {
		if turnMatches(t, e.TurnType) {
			out = append(out, t)
		}
	}
	return out
}

// scopedText is the text the entry's keywords are looked for in, one segment
// per message or block.
func (e Entry) scopedText(ctx Context, joined []string) []string {
	var out []string
	if e.Scope.Chat {
		for _, t := range e.scannedTurns(ctx, windowTurns(ctx, e.MatchTurns, e.MatchTokenWindow)) {
			out = append(out, t.Text)
		}
	}
	if e.Scope.Instructions {
		out = append(out, ctx.Instructions)
	}
	if e.Scope.ActiveParty {
		out = append(out, ctx.ActiveParty)
	}
	if e.Scope.Lorebooks {
		out = append(out, joined...)
	}
	return out
}

func turnMatches(t Turn, turnType string) bool {
	switch turnType {
	case TurnUser:
		return t.Role == "user"
	case TurnUniverse:
		// What the universe says: its main responses, the greeting (origin
		// "greeting") and its reactions, but no party reply.
		member := strings.TrimSpace(t.Member)
		return t.Role == "assistant" && (member == "" || member == "0") && t.Origin != "party"
	default:
		return true
	}
}

// turnEnds returns a check to call on a chat's messages in order. It tells which
// of them end a turn: the universe main responses, the greeting included. The
// universe's reaction to the party belongs to the turn of the main response it
// follows. Where the universe writes no main responses, as in a free-form
// party, what it says ends the turn.
func turnEnds() func(Turn) bool {
	answered := false
	return func(t Turn) bool {
		switch {
		case t.Role == "user":
			answered = false
			return false
		case !turnMatches(t, TurnUniverse):
			return false
		case t.Origin == "universe":
			return !answered
		}
		answered = t.Origin != "greeting"
		return true
	}
}

// selfExpands reports whether the entry's text expands {{self}}: entries of
// universes and characters do, wherever they are stored; those of the chat and
// the user's books leave the token literal.
func (e Entry) selfExpands() bool {
	return e.Home == HomeUniverse || e.Home == HomeCharacter || e.Character != ""
}

// expandSelf replaces {{self}} with the entity name. A blank name leaves the
// token literal so a missing context stays visible.
func expandSelf(text, self string) string {
	self = strings.TrimSpace(self)
	if self == "" {
		return text
	}
	return strings.ReplaceAll(text, "{{self}}", self)
}

// triggerKeywords returns the keywords used for matching, with {{self}}
// expanded for universe/character books. Normalization already trimmed them.
func (e Entry) triggerKeywords() []string {
	if len(e.Keywords) == 0 {
		return nil
	}
	if !e.selfExpands() || strings.TrimSpace(e.Self) == "" {
		return e.Keywords
	}
	out := make([]string, len(e.Keywords))
	for i, kw := range e.Keywords {
		out[i] = expandSelf(kw, e.Self)
	}
	return out
}

// triggerDescription is the description used to
// match and to feed later recursion passes, with {{self}} expanded for
// universe/character books.
func (e Entry) triggerDescription() string {
	if e.selfExpands() {
		return expandSelf(e.Description, e.Self)
	}
	return e.Description
}

// Filled returns the entry with fill applied to its text.
func (e Entry) Filled(fill func(string) string) Entry {
	e.Description = fill(e.triggerDescription())
	return e
}

// UniverseTurnIndex is the zero-based count of universe main responses
// (assistant replies to the user, excluding party). The greeting counts as
// turn 0; a chat with no universe response yet is also turn 0.
func UniverseTurnIndex(chat []Turn) int {
	return max(UniverseReplyCount(chat)-1, 0)
}

// UniverseReplyCount counts the universe main responses, greeting included.
func UniverseReplyCount(chat []Turn) int { return len(UniverseReplyIDs(chat)) }

// UniverseReplyIDs returns the ids of the messages UniverseReplyCount counts.
func UniverseReplyIDs(chat []Turn) []string {
	var out []string
	ends := turnEnds()
	for _, t := range chat {
		if ends(t) {
			out = append(out, t.ID)
		}
	}
	return out
}

// firedBefore returns how many turns ago the entry last fired. Firing on the
// turn being decided does not count, so a regenerate decides as the first time.
func (e Entry) firedBefore(ctx Context) (since int, ok bool) {
	last, ok := ctx.LastPlaced[e.CooldownKey()]
	since = ctx.ReplyCount - last
	return since, ok && since > 0
}

// staying reports whether the entry fired on one of the last Sticky turns.
func (e Entry) staying(ctx Context) bool {
	since, ok := e.firedBefore(ctx)
	return ok && since <= e.Sticky
}

// CoolingDown reports whether the entry is in the Cooldown turns that follow
// the turn it fired on and those it stayed.
func (e Entry) CoolingDown(ctx Context) bool {
	since, ok := e.firedBefore(ctx)
	return ok && since > e.Sticky && since <= e.Sticky+e.Cooldown
}

// usedThrough is the last turn, counted from 1, whose text can no longer fire
// the entry: a cooldown uses up the text the entry fired on and what was
// written while it rested, so only a new match counts afterwards.
func (e Entry) usedThrough(ctx Context) int {
	since, ok := e.firedBefore(ctx)
	if !ok || (e.Cooldown <= 0 && !e.Once) {
		return 0
	}
	return ctx.ReplyCount - since + 1 + e.Sticky + e.Cooldown
}

// turnsAfter returns the messages written after the given turn: after what
// counts it (see turnEnds) and, where that is a main response, after the party
// replies to it and the universe's reactions to those.
func turnsAfter(turns []Turn, turn int) []Turn {
	ends := turnEnds()
	for i := 0; turn > 0; i++ {
		if i == len(turns) {
			return nil
		}
		if !ends(turns[i]) {
			continue
		}
		if turn--; turn > 0 {
			continue
		}
		rest := turns[i+1:]
		if turns[i].Origin != "greeting" && turns[i].Origin != "universe" {
			for len(rest) > 0 && (rest[0].Origin == "party" || rest[0].Origin == "universe") {
				rest = rest[1:]
			}
		}
		return rest
	}
	return turns
}

// eligible drops entries that cannot fire in this pull whatever their triggers
// say: disabled, cooling down, or failing their probability gate. The gate is
// the pull's single roll for the entry, so a passed gate leaves the remaining
// methods to decide, recursion included. An entry that stays has nothing left
// to decide.
func eligible(entries []Entry, ctx Context, rand func() float64) []Entry {
	out := make([]Entry, 0, len(entries))
	for _, e := range entries {
		if !e.Enabled || e.CoolingDown(ctx) {
			continue
		}
		if e.Staying = e.staying(ctx); e.Staying {
			out = append(out, e)
			continue
		}
		if e.ProbabilityGate {
			if rand() >= e.Probability/100 {
				continue
			}
			e.ProbabilitySet = false
		}
		out = append(out, e)
	}
	return out
}

// turnTokens counts one turn when a window first reaches it: most of a long
// chat is never looked at.
func (c Context) turnTokens(i int) int {
	t := &c.Chat[i]
	if t.Tokens == 0 {
		if c.Count != nil {
			t.Tokens = c.Count(t.Text)
		} else {
			t.Tokens = len([]rune(t.Text))
		}
	}
	return t.Tokens
}

// windowTurns returns the trailing turns selected by the match window: at
// least matchTurns turns and at least tokenWindow tokens (walking further
// back only while older text exists).
func windowTurns(ctx Context, matchTurns, tokenWindow int) []Turn {
	turns := ctx.Chat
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
	if tokenWindow <= 0 {
		return turns[start:]
	}
	tokens := 0
	for i := start; i < len(turns); i++ {
		tokens += ctx.turnTokens(i)
	}
	for start > 0 && tokens < tokenWindow {
		start--
		tokens += ctx.turnTokens(start)
	}
	return turns[start:]
}

// Evaluate triggers entries against the context. Regular matches place baked;
// entries marked transient and probability hits place transient.
//
// Pass 0 evaluates cadence, keywords and probability. Further passes exist only for
// keyword recursion: the text of entries chosen so far feeds the scanned
// corpus for the next pass, and entries that may recurse are re-tested on
// keywords alone. Cadence and probability are pull-level facts settled in pass
// 0, and a probability roll happens at
// most once per entry per pull. A probability gate, a stay and a cooldown are settled
// before any method runs.
func Evaluate(entries []Entry, ctx Context, rand func() float64) []Match {
	if rand == nil {
		rand = mathrand.Float64
	}
	entries = eligible(entries, ctx, rand)
	// Only keyword entries can extend the chain, so only they raise depth.
	maxLevel := 0
	for _, e := range entries {
		if len(e.Keywords) > 0 && e.Scope.RecursionMax > maxLevel {
			maxLevel = e.Scope.RecursionMax
		}
	}
	chosen := make(map[string]Match)
	// The text of the entries that joined so far, which is all that
	// Scope.Lorebooks scans: an entry that is off, did not join, or is the one
	// being tested never counts. Each pass appends for the next.
	var corpus []string
	prepared := map[scopeKey]*preparedText{}
	rolled := make(map[string]bool) // probability already rolled in this pull
	for level := 0; level <= maxLevel; level++ {
		added := false
		// Text activated in this pass feeds the next one only. Growing the
		// corpus mid-pass would make results depend on entry order and let
		// pass 0 recurse silently.
		var passText []string
		for _, e := range entries {
			tag := e.Tag()
			if _, ok := chosen[tag]; ok {
				continue
			}
			if level == 0 && e.Staying {
				chosen[tag] = Match{Entry: e, Placement: PlacementTransient}
				passText = append(passText, e.triggerDescription())
				added = true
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
				// A recursion pass re-tests corpus-dependent keyword matches;
				// everything else was settled in pass 0.
				if len(e.Keywords) == 0 {
					continue
				}
			}
			// A transient entry's placement is already volatile, so rolling
			// its probability first skips the keyword work when it
			// fires. A failed roll falls through: the methods are OR'd.
			if level == 0 && e.Transient && e.ProbabilitySet && e.Probability > 0 {
				rolled[tag] = true
				if rand() < e.Probability/100 {
					chosen[tag] = Match{Entry: e, Placement: PlacementTransient}
					passText = append(passText, e.triggerDescription())
					added = true
					continue
				}
			}
			allowProbability := level == 0 && !rolled[tag]
			matched, roll := e.trigger(ctx, corpus, prepared, level > 0, allowProbability)
			if roll {
				rolled[tag] = true
				// Probability is a trigger path, not an AND gate: it is only
				// rolled when neither cadence nor a keyword matched, and
				// a probability-fired reference is always transient.
				if rand() >= e.Probability/100 {
					continue
				}
				chosen[tag] = Match{Entry: e, Placement: PlacementTransient}
				passText = append(passText, e.triggerDescription())
				added = true
				continue
			}
			if !matched {
				continue
			}
			placement := PlacementBaked
			if e.Transient {
				placement = PlacementTransient
			}
			chosen[tag] = Match{Entry: e, Placement: placement}
			passText = append(passText, e.triggerDescription())
			added = true
		}
		// The next pass scans the text this pass activated.
		corpus = append(corpus, passText...)
		if !added {
			break
		}
	}
	out := make([]Match, 0, len(chosen))
	for _, m := range chosen {
		out = append(out, m)
	}
	sort.SliceStable(out, func(i, j int) bool { return pickLess(out[i].Entry, out[j].Entry) })
	for _, e := range relevant(entries, chosen, ctx) {
		placement := PlacementBaked
		if e.Transient {
			placement = PlacementTransient
		}
		out = append(out, Match{Entry: e, Placement: placement})
	}
	return out
}

// EvaluateSurface filters entries to those whose surfaces include surface and
// evaluates that surface's entries only. Every call carries its own pending
// state (chosen entries, corpus growth, probability rolls) so surfaces never
// share state.
func EvaluateSurface(entries []Entry, surface promptscope.Surface, ctx Context, rand func() float64) []Match {
	filtered := make([]Entry, 0, len(entries))
	for _, e := range entries {
		if e.Surfaces.Includes(surface) {
			filtered = append(filtered, e)
		}
	}
	return Evaluate(filtered, ctx, rand)
}
