// Package lore owns the lorebook entry contract, trigger evaluation,
// selection/rendering, and lore budget pool math. It is pure: no storage, no
// provider I/O. Lorebook managers validate writes through ValidateSpec and
// Normalize; scroll consumes normalized entries.
package lore

import (
	"encoding/json"
	"fmt"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/promptscope"
)

// Homes (G groups).
const (
	HomeChat      = "chat"      // G1
	HomeUniverse  = "universe"  // G2
	HomeGlobal    = "global"    // G3 (reserved)
	HomeUser      = "user"      // G4
	HomeCharacter = "character" // G5 (character-sheet entries)
)

// Turn types.
const (
	TurnUser     = "user"
	TurnUniverse = "universe"
	TurnAny      = "any"
)

// Word orders: how a keyword of several words matches.
const (
	WordsPhrase   = "phrase"    // exactly as written
	WordsInOrder  = "in_order"  // in this order, others may stand between
	WordsAnyOrder = "any_order" // anywhere in the text; the default
	WordsAnyWord  = "any_word"  // any single one of the words, small ones too
)

// ParseWordOrder returns the word order, any_order for an empty one.
func ParseWordOrder(value string) (string, error) {
	switch value = strings.TrimSpace(value); value {
	case "":
		return WordsAnyOrder, nil
	case WordsPhrase, WordsInOrder, WordsAnyOrder, WordsAnyWord:
		return value, nil
	}
	return "", apperr.Validation(fmt.Sprintf("word_order must be phrase, in_order, any_order or any_word, not %q", value), "word_order")
}

// Placement is where a triggered reference belongs in the payload.
type Placement string

const (
	PlacementBaked     Placement = "baked"
	PlacementTransient Placement = "transient"
)

// Defaults for optional fields.
const (
	DefaultPriority         = 1000
	DefaultMatchTurns       = 4
	DefaultMatchTokenWindow = 2000
	DefaultRecursionMax     = 1
)

// SurfaceSelf limits an entry of a character to the replies the AI writes for
// that character and nobody else. It is no surface of its own: whose call it is
// decides, so it cannot be combined with one.
const SurfaceSelf = "self"

// parseSurfaces reads the surfaces of a spec; private says that it is SurfaceSelf.
func parseSurfaces(raw []string) (set promptscope.Set, private bool, err error) {
	for _, item := range raw {
		private = private || strings.EqualFold(strings.TrimSpace(item), SurfaceSelf)
	}
	if !private {
		set, err = promptscope.NormalizeStrings(raw)
		return set, false, err
	}
	if len(raw) > 1 {
		return nil, false, apperr.Validation("invalid prompt scope", "self cannot be combined with another surface")
	}
	return promptscope.Set{promptscope.Party}, true, nil
}

func canonicalSurfaces(raw []string) ([]string, error) {
	set, private, err := parseSurfaces(raw)
	if err != nil {
		return nil, err
	}
	if private {
		return []string{SurfaceSelf}, nil
	}
	out := make([]string, len(set))
	for i, surface := range set {
		out[i] = string(surface)
	}
	return out, nil
}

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

// Keyword is the keyword matcher block. Any one item of the list is enough;
// WordOrder is how an item of several words matches.
type Keyword struct {
	List      []string `json:"list"`
	Fuzzy     *bool    `json:"fuzzy,omitempty"`
	WordOrder string   `json:"word_order,omitempty"`
}

// MatchSpec groups the matching configuration. The match window only applies
// when keywords or relevance scan the chat; an entry with neither never reads
// it.
type MatchSpec struct {
	MatchTurns       *int     `json:"match_turns,omitempty"`
	MatchTokenWindow *int     `json:"match_token_window,omitempty"`
	Keyword          *Keyword `json:"keyword,omitempty"`
	// Relevance also lets the entry join when the recent messages are about
	// what it says, after every other method and into the room left over.
	Relevance *bool `json:"relevance,omitempty"`
}

// Spec is the on-disk/HTTP shape. Nil fields take documented defaults.
type Spec struct {
	Enabled      *bool  `json:"enabled,omitempty"`
	Description  string `json:"description"`
	Transient    *bool  `json:"transient,omitempty"`
	Priority     *int   `json:"priority,omitempty"`
	IgnoreBudget *bool  `json:"ignore_budget,omitempty"`
	// Surfaces are the prompt surfaces the entry may be placed in. Omitted or
	// empty means every surface; an explicit unknown value rejects the write.
	// SurfaceSelf stands alone.
	Surfaces    []string  `json:"surfaces,omitempty"`
	Scope       ScopeSpec `json:"scope,omitempty"`
	TurnType    string    `json:"turn_type,omitempty"`
	OnTurnCount *int      `json:"on_turn_count,omitempty"`
	Probability *float64  `json:"probability,omitempty"` // 0..100
	// ProbabilityGate makes probability a filter over the other trigger
	// methods instead of a trigger of its own. Gated entries are transient.
	ProbabilityGate *bool `json:"probability_gate,omitempty"`
	// Sticky is the number of turns the entry stays after it fired, triggered
	// or not. Cooldown is the number of turns it then stays out; only text
	// written after them can bring it back. Both count only for an entry that is
	// transient or has a chance, and such an entry is transient throughout.
	Sticky   *int       `json:"sticky,omitempty"`
	Cooldown *int       `json:"cooldown,omitempty"`
	Match    *MatchSpec `json:"match,omitempty"`
	// Note is the creator's notes: for people, never in a prompt.
	Note string `json:"note,omitempty"`
}

// Entry is the normalized engine view of a Spec.
type Entry struct {
	Home string
	ID   string
	// Ref identifies the stored entry across reads; ID follows list order.
	Ref string
	// Order is the entry's place in the lists as read; it orders entries of
	// one group and priority.
	Order int
	// Note is the entry's place among the starred entries, from 1; 0 is none.
	Note int
	// Owner is the id of the character the entry belongs to, empty for none.
	// Private keeps it to the replies the AI writes for that character alone.
	Owner   string
	Private bool
	// Name is the entry name/display label; Self is the owning card or
	// character name used to expand {{self}}; Character is the character
	// prefix name for G5 entries (empty for other homes).
	Name             string
	Self             string
	Character        string
	Enabled          bool
	Description      string
	Transient        bool
	Priority         int
	IgnoreBudget     bool
	Surfaces         promptscope.Set
	Scope            Scope
	TurnType         string
	MatchTurns       int
	MatchTokenWindow int
	TurnCount        int
	Keywords         []string
	Fuzzy            bool
	Relevance        bool
	// Rank is the place among the entries Evaluate found by relevance, from 1;
	// 0 is an entry another method brought in.
	Rank            int
	WordOrder       string
	Probability     float64
	ProbabilitySet  bool
	ProbabilityGate bool
	Sticky          int
	Cooldown        int
	// Staying marks an entry that Evaluate kept by Sticky, not by a trigger.
	Staying bool
	// Once uses up the text of a match even without a cooldown. Party members
	// set it: the same words never make a member speak twice.
	Once bool
}

// Turn is the minimal history view the engine needs.
type Turn struct {
	ID     string
	Text   string
	Role   string
	Member string
	Origin string
	Tokens int // 0 is counted when a window reaches the turn
}

// Context is the scannable text around the chat.
type Context struct {
	Chat []Turn
	// Count counts the tokens of a turn; nil counts characters.
	Count        func(string) int
	Instructions string
	ActiveParty  string
	// CurrentTurn is the zero-based universe-main-response index used for
	// cadence. The greeting is turn 0; a chat with no universe reply is also
	// turn 0.
	CurrentTurn int
	// ReplyCount is the number of universe main responses before the turn being
	// decided, the clock cooldowns count on. LastPlaced maps CooldownKey to the
	// ReplyCount at which the entry last fired before this turn.
	ReplyCount int
	LastPlaced map[string]int
	// Meaning also finds relevant entries by meaning; nil leaves BM25 alone.
	Meaning Meaning
}

// Meaning compares texts by an embedding model. It only answers from vectors
// that are already made, so evaluation never waits.
type Meaning interface {
	Similarity(query, passage string) (float64, bool)
	// Threshold is the lowest similarity that counts.
	Threshold() float64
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
func Tag(home, id string) string {
	return fmt.Sprintf("[%s,R%s]", GroupID(home), id)
}

// Tag is the entry's anchor.
func (e Entry) Tag() string { return Tag(e.Home, e.ID) }

// CooldownKey identifies the entry in cooldown state. Numbers follow the list
// order, so only Ref survives an added neighbor; without one, the name keeps
// that neighbor from inheriting it.
func (e Entry) CooldownKey() string {
	if e.Ref != "" {
		return e.Ref
	}
	return e.Tag() + e.Name
}

func boolValue(p *bool, def bool) bool {
	if p == nil {
		return def
	}
	return *p
}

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

// ValidateSpec validates the spec fields independently of the entry name. It
// is the write-validation seam.
func ValidateSpec(spec Spec) error {
	_, err := Normalize("entry", spec)
	return err
}

// NormalizeSpecJSON strictly decodes raw as a lore entry spec, validates it
// through Normalize using key as the entry name, canonicalizes the surfaces
// set, and returns the canonical JSON. It is the shared write
// normalizer used by profile card/lorebook/character managers and chat
// lorebook entries.
func NormalizeSpecJSON(key string, raw json.RawMessage) (json.RawMessage, error) {
	var spec Spec
	if err := library.DecodeStrictJSON(raw, &spec); err != nil {
		return nil, apperr.Validation("invalid lore entry spec", key+": "+library.ErrorText(err))
	}
	if _, err := Normalize(key, spec); err != nil {
		return nil, err
	}
	if len(spec.Surfaces) > 0 {
		var err error
		if spec.Surfaces, err = canonicalSurfaces(spec.Surfaces); err != nil {
			return nil, err
		}
	}
	out, err := json.Marshal(spec)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	return out, nil
}

// Normalize validates a Spec and applies defaults. name is the entry's name
// (display label); it must be non-blank.
func Normalize(name string, s Spec) (Entry, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return Entry{}, apperr.Validation("lorebook name is required", "name")
	}
	if strings.TrimSpace(s.Description) == "" {
		return Entry{}, apperr.Validation(fmt.Sprintf("lorebook %q: description is required", name), "description")
	}
	matchTurns, matchTokens := DefaultMatchTurns, DefaultMatchTokenWindow
	keyword := &Keyword{}
	relevance := false
	if s.Match != nil {
		relevance = boolValue(s.Match.Relevance, false)
		matchTurns = intValue(s.Match.MatchTurns, matchTurns)
		matchTokens = intValue(s.Match.MatchTokenWindow, matchTokens)
		if s.Match.Keyword != nil {
			keyword = s.Match.Keyword
		}
	}
	turnType := strings.TrimSpace(s.TurnType)
	if turnType == "" {
		turnType = TurnAny
	}
	switch turnType {
	case TurnUser, TurnUniverse, TurnAny:
	default:
		return Entry{}, apperr.Validation(
			fmt.Sprintf("lorebook %q: turn_type %q must be user|universe|any", name, turnType), "turn_type")
	}
	surfaces, private, err := parseSurfaces(s.Surfaces)
	if err != nil {
		return Entry{}, err
	}
	probability := floatValue(s.Probability, 0)
	if probability < 0 || probability > 100 {
		return Entry{}, apperr.Validation(
			fmt.Sprintf("lorebook %q: probability must be 0..100", name), "probability")
	}
	gate := boolValue(s.ProbabilityGate, false)
	if gate && s.Probability == nil {
		return Entry{}, apperr.Validation(
			fmt.Sprintf("lorebook %q: probability_gate requires probability", name), "probability_gate")
	}
	sticky, cooldown := intValue(s.Sticky, 0), intValue(s.Cooldown, 0)
	if sticky < 0 {
		return Entry{}, apperr.Validation(
			fmt.Sprintf("lorebook %q: sticky must be >= 0", name), "sticky")
	}
	if cooldown < 0 {
		return Entry{}, apperr.Validation(
			fmt.Sprintf("lorebook %q: cooldown must be >= 0", name), "cooldown")
	}
	// The calls of a party share one cached start; what only one of them may see
	// has to stand after it.
	transient := boolValue(s.Transient, false) || gate || private
	if !transient && probability <= 0 {
		// Ordinary lore stays in the prompt once sent: there is nothing to keep
		// or to hold back, and at a rebuild it would only drop out.
		sticky, cooldown = 0, 0
	}
	scope := Scope{
		Chat:          boolValue(s.Scope.Chat, true),
		Instructions:  boolValue(s.Scope.Instructions, false),
		ActiveParty:   boolValue(s.Scope.ActiveParty, true),
		Lorebooks:     boolValue(s.Scope.Lorebooks, false),
		RecursionMax:  intValue(s.Scope.RecursionMax, DefaultRecursionMax),
		RecursionOnly: intValue(s.Scope.RecursionOnly, 0),
	}
	if scope.RecursionMax < 0 {
		return Entry{}, apperr.Validation(
			fmt.Sprintf("lorebook %q: recursion_max must be >= 0", name), "recursion_max")
	}
	if scope.RecursionOnly < 0 {
		return Entry{}, apperr.Validation(
			fmt.Sprintf("lorebook %q: recursion_only must be >= 0", name), "recursion_only")
	}
	if scope.RecursionOnly > scope.RecursionMax {
		return Entry{}, apperr.Validation(
			fmt.Sprintf("lorebook %q: recursion_only %d exceeds recursion_max %d",
				name, scope.RecursionOnly, scope.RecursionMax), "recursion_only")
	}
	keywords := make([]string, 0, len(keyword.List))
	for _, kw := range keyword.List {
		if kw = strings.TrimSpace(kw); kw != "" {
			keywords = append(keywords, kw)
		}
	}
	// An entry that names no trigger at all has the cadence of every turn. A
	// stored 0 is a cadence that was switched off.
	everyTurn := 0
	if len(keywords) == 0 && !relevance && s.Probability == nil {
		everyTurn = 1
	}
	turnCount := intValue(s.OnTurnCount, everyTurn)
	if matchTurns < 0 || matchTokens < 0 || turnCount < 0 {
		return Entry{}, apperr.Validation(
			fmt.Sprintf("lorebook %q: match/turn values must be >= 0", name), "match")
	}
	if scope.RecursionOnly > 0 && len(keywords) == 0 {
		return Entry{}, apperr.Validation(
			fmt.Sprintf("lorebook %q: recursion_only requires keywords", name), "recursion_only")
	}
	if scope.RecursionOnly > 0 && s.Probability != nil {
		return Entry{}, apperr.Validation(
			fmt.Sprintf("lorebook %q: recursion_only cannot be combined with probability", name), "recursion_only")
	}
	if scope.RecursionOnly > 0 && turnCount > 0 {
		return Entry{}, apperr.Validation(
			fmt.Sprintf("lorebook %q: recursion_only cannot be combined with on_turn_count", name), "recursion_only")
	}
	wordOrder, err := ParseWordOrder(keyword.WordOrder)
	if err != nil {
		return Entry{}, err
	}
	return Entry{
		Name:             name,
		Enabled:          boolValue(s.Enabled, true),
		Description:      TrimText(s.Description),
		Transient:        transient || sticky > 0 || cooldown > 0,
		Priority:         intValue(s.Priority, DefaultPriority),
		IgnoreBudget:     boolValue(s.IgnoreBudget, false),
		Surfaces:         surfaces,
		Private:          private,
		Scope:            scope,
		TurnType:         turnType,
		MatchTurns:       matchTurns,
		MatchTokenWindow: matchTokens,
		TurnCount:        turnCount,
		Keywords:         keywords,
		Fuzzy:            boolValue(keyword.Fuzzy, true),
		WordOrder:        wordOrder,
		Relevance:        relevance,
		Probability:      probability,
		ProbabilitySet:   s.Probability != nil,
		ProbabilityGate:  gate,
		Sticky:           sticky,
		Cooldown:         cooldown,
	}, nil
}
