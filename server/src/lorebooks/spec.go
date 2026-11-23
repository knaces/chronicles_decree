package lorebooks

import (
	"fmt"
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
	TurnCount        int
	Keywords         []string
	Fuzzy            bool
	BM25             ScoreMatch
	BM25Enabled      bool
	Vector           *VectorSpec
	Probability      float64
	// ProbabilitySet distinguishes an omitted probability from an explicit
	// 0. A configured 0 disables the probability method; an omitted value
	// leaves the entry eligible for the no-method always-on default.
	ProbabilitySet bool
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
	// CurrentTurn is the zero-based universe-main-response index used for
	// cadence. The greeting is turn 0; a chat with no universe reply is also
	// turn 0. Callers use UniverseTurnIndex(Chat).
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
	// entry with no turn count and no probability setting is therefore
	// always-on. An explicit probability (including 0) is a configured
	// method, so it disables that fallback.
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
	// 0 disables recursion (a single pass); only an omitted field takes the
	// default depth. Recursion is keyword-driven, so "recursion only" needs a
	// keyword list and cannot exceed the depth.
	if scope.RecursionMax < 0 {
		return Entry{}, fmt.Errorf("lorebook %q: recursion_max must be >= 0", name)
	}
	if scope.RecursionOnly < 0 {
		return Entry{}, fmt.Errorf("lorebook %q: recursion_only must be >= 0", name)
	}
	if scope.RecursionOnly > scope.RecursionMax {
		return Entry{}, fmt.Errorf("lorebook %q: recursion_only %d exceeds recursion_max %d",
			name, scope.RecursionOnly, scope.RecursionMax)
	}
	turnCount := intValue(s.OnTurnCount, 0)
	if matchTurns < 0 || matchTokens < 0 || turnCount < 0 {
		return Entry{}, fmt.Errorf("lorebook %q: match/turn values must be >= 0", name)
	}
	keywords := make([]string, 0, len(keyword.List))
	for _, kw := range keyword.List {
		if kw = strings.TrimSpace(kw); kw != "" {
			keywords = append(keywords, kw)
		}
	}
	if scope.RecursionOnly > 0 && len(keywords) == 0 {
		return Entry{}, fmt.Errorf("lorebook %q: recursion_only requires keywords (recursion only chains keyword matches)", name)
	}
	// Probability and cadence are pass-0 methods. A reference that may only
	// fire in a recursion pass would silently ignore them, so reject the
	// combination instead of storing dead configuration.
	if scope.RecursionOnly > 0 && s.Probability != nil {
		return Entry{}, fmt.Errorf("lorebook %q: recursion_only cannot be combined with probability (probability is a pass-0 method)", name)
	}
	if scope.RecursionOnly > 0 && turnCount > 0 {
		return Entry{}, fmt.Errorf("lorebook %q: recursion_only cannot be combined with on_turn_count (cadence is a pass-0 method)", name)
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
		TurnCount:        turnCount,
		Keywords:         keywords,
		Fuzzy:            boolValue(keyword.Fuzzy, true),
		BM25:             bm25,
		BM25Enabled:      bm25Enabled,
		Vector:           vector,
		Probability:      probability,
		ProbabilitySet:   s.Probability != nil,
	}, nil
}

// Spec returns the wire/disk form of a normalized entry. The matcher
// configuration is emitted as the canonical nested `match` block.
func (e Entry) Spec() Spec {
	enabled := e.Enabled
	priority := e.Priority
	matchTurns := e.MatchTurns
	matchTokens := e.MatchTokenWindow
	turnCount := e.TurnCount
	fuzzy := e.Fuzzy
	var probability *float64
	if e.ProbabilitySet {
		p := e.Probability
		probability = &p
	}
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
		TurnType:    e.TurnType,
		OnTurnCount: &turnCount,
		Probability: probability,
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
	if e.Scope.RecursionMax < 0 {
		return fmt.Errorf("lorebook %q: recursion_max must be >= 0", e.Name)
	}
	if e.Scope.RecursionOnly < 0 {
		return fmt.Errorf("lorebook %q: recursion_only must be >= 0", e.Name)
	}
	if e.Scope.RecursionOnly > e.Scope.RecursionMax {
		return fmt.Errorf("lorebook %q: recursion_only %d exceeds recursion_max %d",
			e.Name, e.Scope.RecursionOnly, e.Scope.RecursionMax)
	}
	if e.Scope.RecursionOnly > 0 && len(e.Keywords) == 0 {
		return fmt.Errorf("lorebook %q: recursion_only requires keywords", e.Name)
	}
	if e.Scope.RecursionOnly > 0 && e.ProbabilitySet {
		return fmt.Errorf("lorebook %q: recursion_only cannot be combined with probability", e.Name)
	}
	if e.Scope.RecursionOnly > 0 && e.TurnCount > 0 {
		return fmt.Errorf("lorebook %q: recursion_only cannot be combined with on_turn_count", e.Name)
	}
	return nil
}

// Triggered reports whether an entry's deterministic conditions (turn
// count or keyword/BM25) match the context. Probability is a separate
// trigger path evaluated by Evaluate (callers that skip probability
// entries use this to keep them out of the baked/append paths).
