// Package lorebooks owns the lorebook engine.
//
// One engine, four homes: global (G3) and user (G4) in App_Core.db,
// universe-loaded (G2) in the card, and per-chat (G1) in Chat_[ID].db.
// Same shape everywhere; lorebookmgr owns cross-home CRUD.
//
// Entries are keyed by name. Every field except description has a
// documented default (see Spec.Normalize); a missing keyword block means
// an empty keyword list.
// Conditions are OR'd in priority order: turn-count cadence → keyword/BM25
// → probability. The first satisfied condition triggers; an entry with no
// configured conditions is always-on (the deliberate default — a silent
// entry is more error-prone; on_turn_count: 1 spells it explicitly).
// Enabled, scope text, the match window/cooldown, turn type, and recursion
// bound what a condition scans or when it may fire, not whether a match is
// required. Probability is a trigger path (last priority) and always places
// the reference in the transient block.
//
// Tags ([G#,R#]) are short LLM anchors: G = home group, R = the entry's
// table id (universe: 1-based card index).
//
// Dependency rule: consumed by scroll for reference placement. Pure
// package: no storage/scroll imports.
package lorebooks

import (
	"fmt"
	mathrand "math/rand/v2"
	"sort"
	"strings"

	"chronicles-decree/server/src/textmatch"
)

// Homes (G groups).
const (
	HomeChat      = "chat"      // G1
	HomeUniverse  = "universe"  // G2
	HomeGlobal    = "global"    // G3 (reserved)
	HomeUser      = "user"      // G4 (reserved)
	HomeCharacter = "character" // G5 (character-sheet entries)
)

// Turn types.
const (
	TurnUser     = "user"
	TurnUniverse = "universe"
	TurnAny      = "any"
)

// Placement is where a triggered reference belongs in the payload.
type Placement string

const (
	PlacementStatic    Placement = "static"
	PlacementScroll    Placement = "scroll"
	PlacementTransient Placement = "transient"
)

// Defaults for optional fields.
const (
	DefaultPriority         = 1000
	DefaultMatchTurns       = 4
	DefaultMatchTokenWindow = 2000
	DefaultRecursionMax     = 1
)

// ScopeSpec is the JSON shape; nil fields take the documented defaults.
type ScopeSpec struct {
	Chat          *bool `json:"chat,omitempty"`
	Instructions  *bool `json:"instructions,omitempty"`
	ActiveParty   *bool `json:"active_party,omitempty"`
	Lorebooks     *bool `json:"lorebooks,omitempty"`
	RecursionMax  *int  `json:"recursion_max,omitempty"`
	RecursionOnly *int  `json:"recursion_only,omitempty"`
}

// Scope is the normalized engine view.
type Scope struct {
	Chat          bool
	Instructions  bool
	ActiveParty   bool
	Lorebooks     bool
	RecursionMax  int
	RecursionOnly int
}

// Keyword is the keyword matcher block.
type Keyword struct {
	List  []string `json:"list"`
	Fuzzy *bool    `json:"fuzzy,omitempty"`
}

// BM25Spec configures the BM25 matcher knobs.
type BM25Spec struct {
	K    *float64 `json:"k,omitempty"`
	B    *float64 `json:"b,omitempty"`
	TopK *int     `json:"tk,omitempty"`
}

// VectorSpec is the per-entry vector-retrieval configuration reserved for
// the RRF (BM25 + vector) retrieval pipeline (D-031). It is parsed and
// persisted now; the engine does not query vectors yet.
type VectorSpec struct {
	Similarity *float64 `json:"st,omitempty"` // similarity threshold
	TopK       *int     `json:"tk,omitempty"` // max vector results
	K          *int     `json:"k,omitempty"`  // RRF constant
}

// ScoreSpec configures the score matcher. Enabled gates the whole score
// block; BM25 holds the scorer knobs and vector the future RRF settings.
// The flat k/b/tk fields are read fallbacks for pre-nested cards.
type ScoreSpec struct {
	Enabled *bool       `json:"enabled,omitempty"`
	BM25    *BM25Spec   `json:"BM25,omitempty"`
	Vector  *VectorSpec `json:"vector,omitempty"`

	K    *float64 `json:"k,omitempty"`
	B    *float64 `json:"b,omitempty"`
	TopK *int     `json:"tk,omitempty"`
}

// score converts the wire block to the matcher's knob struct (nested
// BM25 first, flat knobs as the fallback).
func (s ScoreSpec) score() ScoreMatch {
	if s.BM25 != nil {
		return ScoreMatch{K: s.BM25.K, B: s.BM25.B, TopK: s.BM25.TopK}
	}
	return ScoreMatch{K: s.K, B: s.B, TopK: s.TopK}
}

// MatchSpec groups the matching configuration. The match window only
// applies when a keyword/score matcher scans text; an entry with no
// keyword method never scans it.
type MatchSpec struct {
	MatchTurns       *int       `json:"match_turns,omitempty"`
	MatchTokenWindow *int       `json:"match_token_window,omitempty"`
	Keyword          *Keyword   `json:"keyword,omitempty"`
	ScoreMatch       *ScoreSpec `json:"score_match,omitempty"`
}

// ScoreMatch is the flat BM25 knob struct (deprecated flat field type).
type ScoreMatch = textmatch.Score

// Spec is the on-disk/HTTP shape. Nil fields take documented defaults.
// `match` is the canonical matcher block; the flat fields below it are
// read-only fallbacks for pre-`match` cards and character trigger JSON.
type Spec struct {
	Enabled *bool `json:"enabled,omitempty"`
	// Description is the reference text injected into the prompt.
	Description string `json:"description"`
	// Compressed is an optional shorter rendering of Description. It is
	// used for prompt text only; trigger matching still uses Description.
	Compressed      string     `json:"compressed,omitempty"`
	CompressedAt    int64      `json:"compressed_at,omitempty"`
	CompressedModel string     `json:"compressed_model,omitempty"`
	Transient       bool       `json:"transient,omitempty"`
	Priority        *int       `json:"priority,omitempty"`
	IgnoreBudget    bool       `json:"ignore_budget,omitempty"`
	Scope           ScopeSpec  `json:"scope"`
	TurnType        string     `json:"turn_type,omitempty"`
	MatchCooldown   *int       `json:"match_cooldown,omitempty"`
	OnTurnCount     *int       `json:"on_turn_count,omitempty"`
	Probability     *float64   `json:"probability,omitempty"` // 0..100
	Match           *MatchSpec `json:"match,omitempty"`

	// Deprecated flat matcher fields (nested `match` wins when present).
	MatchTurns       *int        `json:"match_turns,omitempty"`
	MatchTokenWindow *int        `json:"match_token_window,omitempty"`
	Keyword          *Keyword    `json:"keyword,omitempty"`
	ScoreMatch       *ScoreMatch `json:"score_match,omitempty"`
}

// MatchParts resolves the effective matcher configuration: the nested
// block wins over the deprecated flat fields, key by key.
func (s Spec) MatchParts() (matchTurns, matchTokens int, keyword *Keyword, score *ScoreSpec) {
	keyword = s.Keyword
	if s.ScoreMatch != nil {
		score = &ScoreSpec{K: s.ScoreMatch.K, B: s.ScoreMatch.B, TopK: s.ScoreMatch.TopK}
	}
	if s.Match == nil {
		return intValue(s.MatchTurns, 0), intValue(s.MatchTokenWindow, 0), keyword, score
	}
	matchTurns = intValue(s.Match.MatchTurns, intValue(s.MatchTurns, 0))
	matchTokens = intValue(s.Match.MatchTokenWindow, intValue(s.MatchTokenWindow, 0))
	if s.Match.Keyword != nil {
		keyword = s.Match.Keyword
	}
	if s.Match.ScoreMatch != nil {
		score = s.Match.ScoreMatch
	}
	return matchTurns, matchTokens, keyword, score
}

// Entry is the normalized engine view of a Spec.
type Entry struct {
	Home             string
	ID               int64
	Name             string
	Enabled          bool
	Description      string
	Compressed       string
	CompressedAt     int64
	CompressedModel  string
	Transient        bool
	Priority         int
	IgnoreBudget     bool
	Scope            Scope
	TurnType         string
	MatchTurns       int
	MatchTokenWindow int
	MatchCooldown    int
	TurnCount        int
	Keywords         []string
	Fuzzy            bool
	BM25             ScoreMatch
	BM25Enabled      bool
	Vector           *VectorSpec
	Probability      float64
}

// Turn is the minimal history view the engine needs.
type Turn struct {
	ID     int64
	Text   string
	Role   string
	Member *int64
	Origin string
	Tokens int
}

// Context is the scannable text around the chat.
type Context struct {
	Chat         []Turn
	Instructions string
	ActiveParty  string
	// CurrentTurn is the zero-based turn index used for cadence and
	// cooldown. Zero when unspecified (callers normally pass len(Chat)).
	CurrentTurn int
}

// Match is one triggered reference and its placement.
type Match struct {
	Entry     Entry
	Placement Placement
}

// GroupID maps a home to its short tag group.
func GroupID(home string) string {
	switch home {
	case HomeUniverse:
		return "G2"
	case HomeGlobal:
		return "G3"
	case HomeUser:
		return "G4"
	case HomeCharacter:
		return "G5"
	default:
		return "G1" // chat
	}
}

// Tag renders the short LLM anchor for one entry: [G#,R#].
func Tag(home string, id int64) string {
	return fmt.Sprintf("[%s,R%d]", GroupID(home), id)
}

// Tag is the entry's anchor.
func (e Entry) Tag() string { return Tag(e.Home, e.ID) }

// EffectiveText is the text rendered into the prompt: the optional compressed
// form when present, otherwise the original description.
func (e Entry) EffectiveText() string {
	if s := strings.TrimSpace(e.Compressed); s != "" {
		return s
	}
	return e.Description
}

func boolValue(p *bool, def bool) bool {
	if p == nil {
		return def
	}
	return *p
}

func boolPtr(v bool) *bool { return &v }

func intPtr(v int) *int { return &v }

func intValue(p *int, def int) int {
	if p == nil {
		return def
	}
	return *p
}

func floatValue(p *float64, def float64) float64 {
	if p == nil {
		return def
	}
	return *p
}

// Normalize validates a Spec and applies defaults. name is the map key
// (or the chat row's name when the key is absent).
func (s Spec) Normalize(name string) (Entry, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return Entry{}, fmt.Errorf("lorebook name is required")
	}
	if strings.TrimSpace(s.Description) == "" {
		return Entry{}, fmt.Errorf("lorebook %q: description is required", name)
	}
	matchTurns, matchTokens, keyword, score := s.MatchParts()
	// A missing keyword block is an empty list (no keyword condition); an
	// entry with no turn count or probability is therefore always-on.
	if keyword == nil {
		keyword = &Keyword{}
	}
	if s.Match != nil {
		// Nested values win; a knob absent from both layers takes the
		// documented default (an explicit 0 stays 0).
		if s.Match.MatchTurns == nil && s.MatchTurns == nil {
			matchTurns = DefaultMatchTurns
		}
		if s.Match.MatchTokenWindow == nil && s.MatchTokenWindow == nil {
			matchTokens = DefaultMatchTokenWindow
		}
	} else {
		if s.MatchTurns == nil {
			matchTurns = DefaultMatchTurns
		}
		if s.MatchTokenWindow == nil {
			matchTokens = DefaultMatchTokenWindow
		}
	}
	turnType := strings.TrimSpace(s.TurnType)
	if turnType == "" {
		turnType = TurnUser
	}
	switch turnType {
	case TurnUser, TurnUniverse, TurnAny:
	default:
		return Entry{}, fmt.Errorf("lorebook %q: turn_type %q must be user|universe|any", name, turnType)
	}
	probability := floatValue(s.Probability, 0)
	if probability < 0 || probability > 100 {
		return Entry{}, fmt.Errorf("lorebook %q: probability must be 0..100", name)
	}
	scope := Scope{
		Chat:          boolValue(s.Scope.Chat, true),
		Instructions:  boolValue(s.Scope.Instructions, false),
		ActiveParty:   boolValue(s.Scope.ActiveParty, true),
		Lorebooks:     boolValue(s.Scope.Lorebooks, false),
		RecursionMax:  intValue(s.Scope.RecursionMax, DefaultRecursionMax),
		RecursionOnly: intValue(s.Scope.RecursionOnly, 0),
	}
	if scope.RecursionMax <= 0 {
		scope.RecursionMax = DefaultRecursionMax
	}
	if scope.RecursionOnly < 0 {
		return Entry{}, fmt.Errorf("lorebook %q: recursion_only must be >= 0", name)
	}
	matchCooldown := intValue(s.MatchCooldown, 0)
	turnCount := intValue(s.OnTurnCount, 0)
	if matchTurns < 0 || matchTokens < 0 || matchCooldown < 0 || turnCount < 0 {
		return Entry{}, fmt.Errorf("lorebook %q: match/turn values must be >= 0", name)
	}
	keywords := make([]string, 0, len(keyword.List))
	for _, kw := range keyword.List {
		if kw = strings.TrimSpace(kw); kw != "" {
			keywords = append(keywords, kw)
		}
	}
	bm25 := ScoreMatch{}
	bm25Enabled := true
	var vector *VectorSpec
	if score != nil {
		bm25 = score.score()
		bm25Enabled = boolValue(score.Enabled, true)
		vector = score.Vector
		if vector != nil {
			if vector.Similarity != nil && (*vector.Similarity < 0 || *vector.Similarity > 1) {
				return Entry{}, fmt.Errorf("lorebook %q: vector st must be 0..1", name)
			}
			if vector.TopK != nil && *vector.TopK < 1 {
				return Entry{}, fmt.Errorf("lorebook %q: vector tk must be >= 1", name)
			}
			if vector.K != nil && *vector.K < 1 {
				return Entry{}, fmt.Errorf("lorebook %q: vector k must be >= 1", name)
			}
		}
	}
	return Entry{
		Name:             name,
		Enabled:          boolValue(s.Enabled, true),
		Description:      strings.TrimSpace(s.Description),
		Compressed:       strings.TrimSpace(s.Compressed),
		CompressedAt:     s.CompressedAt,
		CompressedModel:  strings.TrimSpace(s.CompressedModel),
		Transient:        s.Transient,
		Priority:         intValue(s.Priority, DefaultPriority),
		IgnoreBudget:     s.IgnoreBudget,
		Scope:            scope,
		TurnType:         turnType,
		MatchTurns:       matchTurns,
		MatchTokenWindow: matchTokens,
		MatchCooldown:    matchCooldown,
		TurnCount:        turnCount,
		Keywords:         keywords,
		Fuzzy:            boolValue(keyword.Fuzzy, true),
		BM25:             bm25,
		BM25Enabled:      bm25Enabled,
		Vector:           vector,
		Probability:      probability,
	}, nil
}

// Spec returns the wire/disk form of a normalized entry. The matcher
// configuration is emitted as the canonical nested `match` block.
func (e Entry) Spec() Spec {
	enabled := e.Enabled
	priority := e.Priority
	matchTurns := e.MatchTurns
	matchTokens := e.MatchTokenWindow
	cooldown := e.MatchCooldown
	turnCount := e.TurnCount
	fuzzy := e.Fuzzy
	probability := e.Probability
	scoreEnabled := e.BM25Enabled
	return Spec{
		Enabled:         &enabled,
		Description:     e.Description,
		Compressed:      e.Compressed,
		CompressedAt:    e.CompressedAt,
		CompressedModel: e.CompressedModel,
		Transient:       e.Transient,
		Priority:        &priority,
		IgnoreBudget:    e.IgnoreBudget,
		Scope: ScopeSpec{
			Chat: boolPtr(e.Scope.Chat), Instructions: boolPtr(e.Scope.Instructions),
			ActiveParty: boolPtr(e.Scope.ActiveParty), Lorebooks: boolPtr(e.Scope.Lorebooks),
			RecursionMax: intPtr(e.Scope.RecursionMax), RecursionOnly: intPtr(e.Scope.RecursionOnly),
		},
		TurnType:      e.TurnType,
		MatchCooldown: &cooldown,
		OnTurnCount:   &turnCount,
		Probability:   &probability,
		Match: &MatchSpec{
			MatchTurns:       &matchTurns,
			MatchTokenWindow: &matchTokens,
			Keyword: &Keyword{
				List: append([]string(nil), e.Keywords...), Fuzzy: &fuzzy,
			},
			ScoreMatch: &ScoreSpec{
				Enabled: &scoreEnabled,
				BM25: &BM25Spec{
					K: e.BM25.K, B: e.BM25.B, TopK: e.BM25.TopK,
				},
				Vector: e.Vector,
			},
		},
	}
}

// Validate enforces the shared lorebook entry contract.
func Validate(e Entry) error {
	if strings.TrimSpace(e.Name) == "" {
		return fmt.Errorf("lorebook name is required")
	}
	if strings.TrimSpace(e.Description) == "" {
		return fmt.Errorf("lorebook %q: description is required", e.Name)
	}
	if e.Probability < 0 || e.Probability > 100 {
		return fmt.Errorf("lorebook %q: probability must be 0..100", e.Name)
	}
	switch e.TurnType {
	case "", TurnUser, TurnUniverse, TurnAny:
	default:
		return fmt.Errorf("lorebook %q: turn_type %q must be user|universe|any", e.Name, e.TurnType)
	}
	return nil
}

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
	if e.Probability > 0 {
		return false, true
	}
	// No method configured at all: always-on (the deliberate default).
	// A configured method that missed must not fall through to here.
	return e.TurnCount <= 0 && len(e.Keywords) == 0, false
}

// turnCondition reports whether the on_turn_count cadence fires.
func (e Entry) turnCondition(ctx Context) bool {
	if e.TurnCount <= 0 {
		return false
	}
	turn := ctx.CurrentTurn
	if turn <= 0 {
		turn = len(ctx.Chat)
	}
	return turn%e.TurnCount == 0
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
		return t.Role == "assistant" && (t.Member == nil || *t.Member == 0) && t.Origin != "party"
	default:
		return true
	}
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
// marked transient or fired by probability. state maps entry tags to
// the last turn index they triggered, enabling match_cooldown.
func Evaluate(entries []Entry, ctx Context, rand func() float64, state map[string]int64) []Match {
	if rand == nil {
		rand = mathrand.Float64
	}
	if ctx.CurrentTurn == 0 {
		ctx.CurrentTurn = len(ctx.Chat)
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
			if e.MatchCooldown > 0 && state != nil {
				if last, ok := state[e.Tag()]; ok && int64(ctx.CurrentTurn)-last < int64(e.MatchCooldown) {
					continue
				}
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
			if state != nil {
				state[e.Tag()] = int64(ctx.CurrentTurn)
			}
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

// RenderBaked renders the single consolidated references block used in
// the static section after a rebuild. Empty when nothing triggered.
func RenderBaked(entries []Entry) string {
	if len(entries) == 0 {
		return ""
	}
	ordered := append([]Entry(nil), entries...)
	sort.SliceStable(ordered, func(i, j int) bool {
		gi, gj := GroupID(ordered[i].Home), GroupID(ordered[j].Home)
		if gi != gj {
			return gi < gj
		}
		if ordered[i].Priority != ordered[j].Priority {
			return ordered[i].Priority < ordered[j].Priority
		}
		return ordered[i].ID < ordered[j].ID
	})

	var b strings.Builder
	b.WriteString("# References\n")
	group := ""
	for _, e := range ordered {
		g := GroupID(e.Home)
		if g != group {
			group = g
			b.WriteString("\n## ")
			b.WriteString(g)
			b.WriteString("\n")
		}
		b.WriteString("\n### R")
		fmt.Fprintf(&b, "%d", e.ID)
		b.WriteString("\n")
		b.WriteString(strings.TrimSpace(e.EffectiveText()))
		b.WriteString("\n")
	}
	return strings.TrimRight(b.String(), "\n")
}

// RenderBakedLimit renders the consolidated baked block while keeping the
// rendered text within maxTokens. Entries are considered in the normal
// group/priority/id order (lower numeric priority first); equal-priority
// entries may appear in any stable order. IgnoreBudget entries are always
// included. The returned dropped names are the entries that did not fit.
func RenderBakedLimit(entries []Entry, count func(string) int, maxTokens int) (string, int, []string) {
	if len(entries) == 0 {
		return "", 0, nil
	}
	if count == nil {
		count = func(s string) int { return len([]rune(s)) }
	}
	ordered := append([]Entry(nil), entries...)
	sort.SliceStable(ordered, func(i, j int) bool {
		gi, gj := GroupID(ordered[i].Home), GroupID(ordered[j].Home)
		if gi != gj {
			return gi < gj
		}
		if ordered[i].Priority != ordered[j].Priority {
			return ordered[i].Priority < ordered[j].Priority
		}
		return ordered[i].ID < ordered[j].ID
	})

	var b strings.Builder
	b.WriteString("# References\n")
	used := count("# References\n")
	group := ""
	var dropped []string
	for _, e := range ordered {
		g := GroupID(e.Home)
		var entry strings.Builder
		if g != group {
			entry.WriteString("\n## ")
			entry.WriteString(g)
			entry.WriteString("\n")
		}
		entry.WriteString("\n### R")
		fmt.Fprintf(&entry, "%d", e.ID)
		entry.WriteString("\n")
		entry.WriteString(strings.TrimSpace(e.EffectiveText()))
		entry.WriteString("\n")

		cost := count(entry.String())
		if maxTokens > 0 && !e.IgnoreBudget && used+cost > maxTokens {
			dropped = append(dropped, e.Name)
			continue
		}
		b.WriteString(entry.String())
		used += cost
		group = g
	}
	if used <= count("# References\n") {
		return "", 0, dropped
	}
	return strings.TrimRight(b.String(), "\n"), used, dropped
}

// RenderAppend renders one living reference appended to the scroll
// block: a compact tag line followed by the data.
func RenderAppend(e Entry) string {
	return e.Tag() + "\n" + strings.TrimSpace(e.EffectiveText())
}

// RenderUpdate is an append that supersedes the reference's earlier
// content (edits never rebuild the static block).
func RenderUpdate(e Entry) string {
	return e.Tag() + "\n(Updated) " + strings.TrimSpace(e.EffectiveText())
}

// RenderTransient renders the late transient block for entries that
// must not disturb the cached prefix (probability rolls and frequently
// edited notes). Ordered by priority then tag.
func RenderTransient(entries []Entry) string {
	if len(entries) == 0 {
		return ""
	}
	ordered := append([]Entry(nil), entries...)
	sort.SliceStable(ordered, func(i, j int) bool {
		if ordered[i].Priority != ordered[j].Priority {
			return ordered[i].Priority < ordered[j].Priority
		}
		return ordered[i].Tag() < ordered[j].Tag()
	})
	var b strings.Builder
	b.WriteString("# Transient References\n")
	for _, e := range ordered {
		b.WriteString("\n")
		b.WriteString(e.Tag())
		b.WriteString("\n")
		b.WriteString(strings.TrimSpace(e.EffectiveText()))
		b.WriteString("\n")
	}
	return strings.TrimRight(b.String(), "\n")
}
