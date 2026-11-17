// Package lorebooks owns the lorebook engine.
//
// One engine, four homes: global (G3) and user (G4) in App_Core.db,
// universe-loaded (G2) in the card, and per-chat (G1) in Chat_[ID].db.
// Same shape everywhere; lorebookmgr owns cross-home CRUD.
//
// Entries are keyed by name. Every field except description and the
// keyword block has a documented default (see Spec.Normalize).
// Evaluation runs conditions in this order: enabled → scope text →
// match window/cooldown → turn type → turn-count cadence → keyword
// (exact+fuzzy) / BM25 → probability. Probability is a final gate and
// always places the reference in the transient block.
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
	DefaultBM25K            = 1.2
	DefaultBM25B            = 0.4
	DefaultBM25TopK         = 4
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

// ScoreMatch configures the BM25 matcher.
type ScoreMatch struct {
	K    *float64 `json:"k,omitempty"`  // term saturation
	B    *float64 `json:"b,omitempty"`  // length normalization
	TopK *int     `json:"tk,omitempty"` // top-K matched entries
}

// Spec is the on-disk/HTTP shape. Nil fields take documented defaults.
type Spec struct {
	Enabled *bool `json:"enabled,omitempty"`
	// Description is the reference text injected into the prompt.
	Description      string     `json:"description"`
	Transient        bool       `json:"transient,omitempty"`
	Priority         *int       `json:"priority,omitempty"`
	IgnoreBudget     bool       `json:"ignore_budget,omitempty"`
	Scope            ScopeSpec  `json:"scope"`
	TurnType         string     `json:"turn_type,omitempty"`
	MatchTurns       *int       `json:"match_turns,omitempty"`
	MatchTokenWindow *int       `json:"match_token_window,omitempty"`
	MatchCooldown    *int       `json:"match_cooldown,omitempty"`
	OnTurnCount      *int       `json:"on_turn_count,omitempty"`
	Keyword          *Keyword   `json:"keyword"`
	ScoreMatch       ScoreMatch `json:"score_match"`
	Probability      *float64   `json:"probability,omitempty"` // 0..100
}

// Entry is the normalized engine view of a Spec.
type Entry struct {
	Home             string
	ID               int64
	Name             string
	Enabled          bool
	Description      string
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
	if s.Keyword == nil {
		return Entry{}, fmt.Errorf("lorebook %q: keyword block is required", name)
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
	matchTurns := intValue(s.MatchTurns, DefaultMatchTurns)
	matchTokens := intValue(s.MatchTokenWindow, DefaultMatchTokenWindow)
	cooldown := intValue(s.MatchCooldown, 0)
	turnCount := intValue(s.OnTurnCount, 0)
	if matchTurns < 0 || matchTokens < 0 || cooldown < 0 || turnCount < 0 {
		return Entry{}, fmt.Errorf("lorebook %q: match/turn values must be >= 0", name)
	}
	keywords := make([]string, 0, len(s.Keyword.List))
	for _, kw := range s.Keyword.List {
		if kw = strings.TrimSpace(kw); kw != "" {
			keywords = append(keywords, kw)
		}
	}
	return Entry{
		Name:             name,
		Enabled:          boolValue(s.Enabled, true),
		Description:      strings.TrimSpace(s.Description),
		Transient:        s.Transient,
		Priority:         intValue(s.Priority, DefaultPriority),
		IgnoreBudget:     s.IgnoreBudget,
		Scope:            scope,
		TurnType:         turnType,
		MatchTurns:       matchTurns,
		MatchTokenWindow: matchTokens,
		MatchCooldown:    cooldown,
		TurnCount:        turnCount,
		Keywords:         keywords,
		Fuzzy:            boolValue(s.Keyword.Fuzzy, true),
		BM25:             s.ScoreMatch,
		Probability:      probability,
	}, nil
}

// Spec returns the wire/disk form of a normalized entry.
func (e Entry) Spec() Spec {
	enabled := e.Enabled
	priority := e.Priority
	matchTurns := e.MatchTurns
	matchTokens := e.MatchTokenWindow
	cooldown := e.MatchCooldown
	turnCount := e.TurnCount
	fuzzy := e.Fuzzy
	probability := e.Probability
	return Spec{
		Enabled:      &enabled,
		Description:  e.Description,
		Transient:    e.Transient,
		Priority:     &priority,
		IgnoreBudget: e.IgnoreBudget,
		Scope: ScopeSpec{
			Chat: boolPtr(e.Scope.Chat), Instructions: boolPtr(e.Scope.Instructions),
			ActiveParty: boolPtr(e.Scope.ActiveParty), Lorebooks: boolPtr(e.Scope.Lorebooks),
			RecursionMax: intPtr(e.Scope.RecursionMax), RecursionOnly: intPtr(e.Scope.RecursionOnly),
		},
		TurnType:         e.TurnType,
		MatchTurns:       &matchTurns,
		MatchTokenWindow: &matchTokens,
		MatchCooldown:    &cooldown,
		OnTurnCount:      &turnCount,
		Keyword:          &Keyword{List: append([]string(nil), e.Keywords...), Fuzzy: &fuzzy},
		ScoreMatch:       e.BM25,
		Probability:      &probability,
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

// Triggered reports whether an entry's non-probability conditions match
// the context. Probability is applied separately by Evaluate.
func (e Entry) Triggered(ctx Context, loreCorpus string) bool {
	if !e.Enabled {
		return false
	}
	text := e.scopedText(ctx, loreCorpus)
	if strings.TrimSpace(text) == "" {
		return false
	}
	if e.TurnCount > 0 {
		turn := ctx.CurrentTurn
		if turn <= 0 {
			turn = len(ctx.Chat)
		}
		if turn%e.TurnCount != 0 {
			return false
		}
	}
	if len(e.Keywords) == 0 {
		// No keyword conditions: an always-on entry (subject to the
		// turn-type/window/scope gates above).
		return true
	}
	return keywordHit(text, e.Keywords, e.Fuzzy) || bm25Hit(text, e.Keywords, e.BM25)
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

func keywordHit(text string, keywords []string, fuzzy bool) bool {
	lower := strings.ToLower(text)
	for _, raw := range keywords {
		kw := strings.ToLower(strings.TrimSpace(raw))
		if kw == "" {
			continue
		}
		if strings.Contains(lower, kw) {
			return true
		}
		if fuzzy && fuzzyHit(lower, kw) {
			return true
		}
	}
	return false
}

func fuzzyHit(text, keyword string) bool {
	textWords := words(text)
	kwWords := strings.Fields(keyword)
	if len(kwWords) == 0 {
		return false
	}
	if len(kwWords) == 1 {
		kw := kwWords[0]
		if len(kw) < 5 {
			return false
		}
		for _, w := range textWords {
			if len(w) < 4 {
				continue
			}
			if levenshteinRatio(w, kw) >= 0.85 {
				return true
			}
		}
		return false
	}
	// Multi-word: token-set similarity over sliding windows.
	if len(textWords) < len(kwWords) {
		return false
	}
	kwSet := tokenSet(kwWords)
	for i := 0; i+len(kwWords) <= len(textWords); i++ {
		if jaccard(kwSet, tokenSet(textWords[i:i+len(kwWords)])) >= 0.85 {
			return true
		}
	}
	return false
}

func words(s string) []string {
	fields := strings.FieldsFunc(strings.ToLower(s), func(r rune) bool {
		return (r < 'a' || r > 'z') && (r < '0' || r > '9') && r != '\'' && r != '-'
	})
	return fields
}

func tokenSet(words []string) map[string]bool {
	out := make(map[string]bool, len(words))
	for _, w := range words {
		out[w] = true
	}
	return out
}

func jaccard(a, b map[string]bool) float64 {
	if len(a) == 0 || len(b) == 0 {
		return 0
	}
	inter := 0
	for w := range a {
		if b[w] {
			inter++
		}
	}
	union := len(a) + len(b) - inter
	if union == 0 {
		return 0
	}
	return float64(inter) / float64(union)
}

func levenshteinRatio(a, b string) float64 {
	dist := levenshtein(a, b)
	maxLen := len(a)
	if len(b) > maxLen {
		maxLen = len(b)
	}
	if maxLen == 0 {
		return 1
	}
	return 1 - float64(dist)/float64(maxLen)
}

func levenshtein(a, b string) int {
	ar, br := []rune(a), []rune(b)
	prev := make([]int, len(br)+1)
	cur := make([]int, len(br)+1)
	for j := 0; j <= len(br); j++ {
		prev[j] = j
	}
	for i := 1; i <= len(ar); i++ {
		cur[0] = i
		for j := 1; j <= len(br); j++ {
			cost := 1
			if ar[i-1] == br[j-1] {
				cost = 0
			}
			cur[j] = min3(prev[j]+1, cur[j-1]+1, prev[j-1]+cost)
		}
		prev, cur = cur, prev
	}
	return prev[len(br)]
}

func min3(a, b, c int) int {
	if b < a {
		a = b
	}
	if c < a {
		a = c
	}
	return a
}

// bm25Hit scores the entry's keyword terms against text. tk caps how
// many query terms are considered (0 or negative = all).
func bm25Hit(text string, keywords []string, sm ScoreMatch) bool {
	k := floatValue(sm.K, DefaultBM25K)
	b := floatValue(sm.B, DefaultBM25B)
	topK := intValue(sm.TopK, DefaultBM25TopK)
	if topK > 0 && len(keywords) > topK {
		keywords = keywords[:topK]
	}
	doc := words(text)
	if len(doc) == 0 {
		return false
	}
	tf := map[string]int{}
	for _, w := range doc {
		tf[w]++
	}
	avg := float64(len(doc))
	for _, raw := range keywords {
		q := words(raw)
		if len(q) == 0 {
			continue
		}
		score := 0.0
		for _, term := range q {
			f := float64(tf[term])
			if f == 0 {
				continue
			}
			score += f * (k + 1) / (f + k*(1-b+b*float64(len(doc))/avg))
		}
		if score > 0 {
			return true
		}
	}
	return false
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
			if !e.Triggered(ctx, corpus) {
				continue
			}
			// Probability is the final gate. Any probability-fired
			// reference is transient, regardless of its transient flag.
			placement := PlacementStatic
			if e.Transient {
				placement = PlacementTransient
			}
			if e.Probability > 0 {
				p := e.Probability / 100
				if rand() >= p {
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
		b.WriteString(strings.TrimSpace(e.Description))
		b.WriteString("\n")
	}
	return strings.TrimRight(b.String(), "\n")
}

// RenderAppend renders one living reference appended to the scroll
// block: a compact tag line followed by the data.
func RenderAppend(e Entry) string {
	return e.Tag() + "\n" + strings.TrimSpace(e.Description)
}

// RenderUpdate is an append that supersedes the reference's earlier
// content (edits never rebuild the static block).
func RenderUpdate(e Entry) string {
	return e.Tag() + "\n(Updated) " + strings.TrimSpace(e.Description)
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
		b.WriteString(strings.TrimSpace(e.Description))
		b.WriteString("\n")
	}
	return strings.TrimRight(b.String(), "\n")
}
