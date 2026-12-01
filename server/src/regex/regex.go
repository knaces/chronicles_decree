// Package regex owns the request/response regex rule system.
//
// Two sides, named by their endpoints:
//   - To provider: rules patch the request as it is built (reactive, never
//     stored). They select prompt block groups and may set a history cutoff.
//   - From provider: rules rewrite the generated message before it is stored
//     (destructive). They may declare a literal/regex boundary for streamed
//     capture; without a boundary the rule runs once on the whole reply.
//
// Rules are user-scoped data (user.config.regex) and card data (universe
// regex); this package owns compilation, ordering, and application semantics.
// Invalid rules are reported and skipped so a bad pattern can never break a
// reply.
package regex

import (
	"fmt"
	"regexp"
	"slices"
	"strings"

	"chronicles-decree/server/src/macros"
)

// Sections. A rule set stores the two sides separately.
const (
	SectionToProvider   = "to_provider"
	SectionFromProvider = "from_provider"
)

// Targets name the exact message a rule applies to. One rule may select
// several targets, but they must all live in the same section.
const (
	// To provider: the request contexts.
	TargetUserMessage            = "user_message"
	TargetPartyMessage           = "party_message"
	TargetPartyGenerationRequest = "party_generation_request"

	// From provider: the generated messages that get stored.
	TargetToUserResponse    = "to_user_response"
	TargetToPartyResponse   = "to_party_response"
	TargetToPartyGeneration = "to_party_generation"
)

// Block groups select which part of a request a to-provider rule touches.
const (
	GroupInstruction = "instruction"
	GroupLore        = "lore"
	GroupScenario    = "scenario"
	GroupHistory     = "history"
)

// DefaultOlderThan includes every history turn, including the last reply.
const DefaultOlderThan = -1

// RuleSet is the stored shape for profile and card rules.
type RuleSet struct {
	ToProvider   []Rule `json:"to_provider,omitempty"`
	FromProvider []Rule `json:"from_provider,omitempty"`
}

// All returns both sections in stable order (to-provider first).
func (s RuleSet) All() []Rule {
	out := make([]Rule, 0, len(s.ToProvider)+len(s.FromProvider))
	out = append(out, s.ToProvider...)
	out = append(out, s.FromProvider...)
	return out
}

// Len reports the number of rules in both sections.
func (s RuleSet) Len() int { return len(s.ToProvider) + len(s.FromProvider) }

// Merge appends rule sets in order (card first, then profile).
func Merge(sets ...RuleSet) RuleSet {
	var out RuleSet
	for _, set := range sets {
		out.ToProvider = append(out.ToProvider, set.ToProvider...)
		out.FromProvider = append(out.FromProvider, set.FromProvider...)
	}
	return out
}

// MergeMissing appends rules from add whose non-empty ids are not already in
// base. It is the one-time shipped-preset seeding rule: a deliberately deleted
// rule stays deleted because the caller records a seed marker.
func MergeMissing(base, add RuleSet) (RuleSet, bool) {
	have := map[string]bool{}
	for _, rule := range base.All() {
		if rule.ID != "" {
			have[rule.ID] = true
		}
	}
	changed := false
	for _, rule := range add.ToProvider {
		if rule.ID != "" && have[rule.ID] {
			continue
		}
		base.ToProvider = append(base.ToProvider, rule)
		changed = true
	}
	for _, rule := range add.FromProvider {
		if rule.ID != "" && have[rule.ID] {
			continue
		}
		base.FromProvider = append(base.FromProvider, rule)
		changed = true
	}
	return base, changed
}

// WithoutDisabled drops rules whose id appears in disabled.
func (s RuleSet) WithoutDisabled(disabled []string) RuleSet {
	if len(disabled) == 0 {
		return s
	}
	drop := func(rules []Rule) []Rule {
		out := make([]Rule, 0, len(rules))
		for _, rule := range rules {
			if rule.ID != "" && slices.Contains(disabled, rule.ID) {
				continue
			}
			out = append(out, rule)
		}
		return out
	}
	return RuleSet{ToProvider: drop(s.ToProvider), FromProvider: drop(s.FromProvider)}
}

// TargetSection reports the section a target belongs to ("" when unknown).
func TargetSection(target string) string {
	switch strings.TrimSpace(target) {
	case TargetUserMessage, TargetPartyMessage, TargetPartyGenerationRequest:
		return SectionToProvider
	case TargetToUserResponse, TargetToPartyResponse, TargetToPartyGeneration:
		return SectionFromProvider
	default:
		return ""
	}
}

// Rule is one find/replace transform.
type Rule struct {
	// ID is stable across edits; copies get a new one.
	ID string `json:"id,omitempty"`
	// Name is the editor label; Note is metadata only.
	Name string `json:"name"`
	Note string `json:"note,omitempty"`

	// Targets are the message concepts this rule applies to. All of them must
	// belong to one section.
	Targets []string `json:"targets,omitempty"`

	// BoundaryBegin/BoundaryEnd are optional regexes for from-provider rules.
	// They capture the streamed span that Find runs inside. No boundary means
	// Find runs once on the whole reply at finish.
	BoundaryBegin string `json:"boundary_begin,omitempty"`
	BoundaryEnd   string `json:"boundary_end,omitempty"`

	Find    string `json:"find"`
	Replace string `json:"replace"`
	Flags   string `json:"flags,omitempty"` // Go inline flags: i, m, s, U
	Command string `json:"command,omitempty"`

	// CaptureOnce applies Find to the first valid match only.
	CaptureOnce bool `json:"capture_once,omitempty"`

	// CaptureHoldMS and CaptureMaxChars override the stream gate's capture
	// window for this rule. Zero uses the stream default. The cap is a
	// rune/char cap (cheap per delta), not a token count.
	CaptureHoldMS   int64 `json:"capture_hold_ms,omitempty"`
	CaptureMaxChars int   `json:"capture_max_chars,omitempty"`

	// To-provider block groups.
	Instruction bool `json:"instruction,omitempty"`
	Lore        bool `json:"lore,omitempty"`
	Scenario    bool `json:"scenario,omitempty"`
	History     bool `json:"history,omitempty"`

	// OlderThan is the history cutoff, newest-first: -1 (default) = every turn
	// including the last reply; 0 = all history minus the last reply; x = turns
	// older than turn x. It only applies with History.
	OlderThan *int `json:"older_than,omitempty"`

	Enabled *bool `json:"enabled,omitempty"` // nil = true
}

// IsEnabled resolves the enabled default.
func (r Rule) IsEnabled() bool { return r.Enabled == nil || *r.Enabled }

// OlderThanValue resolves the history cutoff default (-1).
func (r Rule) OlderThanValue() int {
	if r.OlderThan == nil {
		return DefaultOlderThan
	}
	return *r.OlderThan
}

// Section reports the rule's section (from its first valid target).
func (r Rule) Section() string {
	for _, target := range r.Targets {
		if section := TargetSection(target); section != "" {
			return section
		}
	}
	return ""
}

// MatchesTarget reports whether the rule applies to one target.
func (r Rule) MatchesTarget(target string) bool {
	for _, candidate := range r.Targets {
		if strings.TrimSpace(candidate) == target {
			return true
		}
	}
	return false
}

// MatchesGroup reports whether a to-provider rule applies to one block group
// at the given history age (newest-first; 0 = last reply).
func (r Rule) MatchesGroup(group string, age int) bool {
	switch group {
	case GroupInstruction:
		return r.Instruction
	case GroupLore:
		return r.Lore
	case GroupScenario:
		return r.Scenario
	case GroupHistory:
		return r.History && age > r.OlderThanValue()
	}
	return false
}

// compiledRule is a validated rule with its compiled patterns.
type compiledRule struct {
	rule  Rule
	re    *regexp.Regexp
	begin *regexp.Regexp
	end   *regexp.Regexp
}

// Engine is an ordered, compiled rule set.
type Engine struct {
	rules []compiledRule
}

// Compile builds an engine. Invalid rules are skipped and returned in the
// error slice; valid rules keep their relative order.
func Compile(rules []Rule) (*Engine, []error) {
	return CompileUser(rules, macros.DefaultUser)
}

// CompileUser expands {{user}} in find/replace before compiling.
func CompileUser(rules []Rule, user string) (*Engine, []error) {
	return CompileMacros(rules, user, "")
}

// CompileMacros expands {{user}} and {{self}} before compiling. Card rules
// use {{self}} for the card's display name; profile rules leave it empty.
func CompileMacros(rules []Rule, user, self string) (*Engine, []error) {
	return compileExpanded(ExpandMacros(rules, user, self))
}

// CompileSet compiles both sections of a rule set in order.
func CompileSet(set RuleSet, user, self string) (*Engine, []error) {
	return CompileMacros(set.All(), user, self)
}

// ExpandUser returns copies of the rules with {{user}} expanded.
func ExpandUser(rules []Rule, user string) []Rule {
	return ExpandMacros(rules, user, "")
}

// ExpandMacros returns copies of the rules with {{user}} and {{self}}
// expanded. Empty names leave the token literal.
func ExpandMacros(rules []Rule, user, self string) []Rule {
	out := make([]Rule, len(rules))
	for i, r := range rules {
		r.Find = macros.ExpandSelf(macros.ExpandUser(r.Find, user), self)
		r.Replace = macros.ExpandSelf(macros.ExpandUser(r.Replace, user), self)
		r.Command = macros.ExpandSelf(macros.ExpandUser(r.Command, user), self)
		out[i] = r
	}
	return out
}

func compileExpanded(rules []Rule) (*Engine, []error) {
	e := &Engine{rules: make([]compiledRule, 0, len(rules))}
	var errs []error
	for i, r := range rules {
		if !r.IsEnabled() {
			continue
		}
		label := r.Name
		if label == "" {
			label = r.ID
		}
		if label == "" {
			label = fmt.Sprintf("#%d", i)
		}
		if strings.TrimSpace(r.Find) == "" {
			errs = append(errs, fmt.Errorf("regex rule %q: find is required", label))
			continue
		}
		section, ok := ruleSection(r, label, &errs)
		if !ok {
			continue
		}
		if section == SectionToProvider {
			if strings.TrimSpace(r.BoundaryBegin) != "" || strings.TrimSpace(r.BoundaryEnd) != "" {
				errs = append(errs, fmt.Errorf("regex rule %q: boundaries are from-provider only", label))
				continue
			}
			if !r.Instruction && !r.Lore && !r.Scenario && !r.History {
				errs = append(errs, fmt.Errorf("regex rule %q: choose at least one block group", label))
				continue
			}
			if r.OlderThanValue() < DefaultOlderThan {
				errs = append(errs, fmt.Errorf("regex rule %q: older_than must be -1 or greater", label))
				continue
			}
			if r.OlderThanValue() != DefaultOlderThan && !r.History {
				errs = append(errs, fmt.Errorf("regex rule %q: older_than requires the history group", label))
				continue
			}
		} else {
			if r.Instruction || r.Lore || r.Scenario || r.History {
				errs = append(errs, fmt.Errorf("regex rule %q: block groups are to-provider only", label))
				continue
			}
			if r.OlderThanValue() != DefaultOlderThan {
				errs = append(errs, fmt.Errorf("regex rule %q: older_than is to-provider only", label))
				continue
			}
			if (strings.TrimSpace(r.BoundaryBegin) == "") != (strings.TrimSpace(r.BoundaryEnd) == "") {
				errs = append(errs, fmt.Errorf("regex rule %q: boundary_begin and boundary_end must be set together", label))
				continue
			}
		}
		pattern := r.Find
		if flags := strings.TrimSpace(r.Flags); flags != "" {
			pattern = "(?" + flags + ")" + pattern
		}
		re, err := regexp.Compile(pattern)
		if err != nil {
			errs = append(errs, fmt.Errorf("regex rule %q: %w", label, err))
			continue
		}
		cr := compiledRule{rule: r, re: re}
		if section == SectionFromProvider && strings.TrimSpace(r.BoundaryBegin) != "" {
			begin, err := compileBoundary(r.BoundaryBegin)
			if err != nil {
				errs = append(errs, fmt.Errorf("regex rule %q: boundary_begin: %w", label, err))
				continue
			}
			end, err := compileBoundary(r.BoundaryEnd)
			if err != nil {
				errs = append(errs, fmt.Errorf("regex rule %q: boundary_end: %w", label, err))
				continue
			}
			if begin.MatchString("") {
				errs = append(errs, fmt.Errorf("regex rule %q: boundary_begin must not match an empty string", label))
				continue
			}
			cr.begin, cr.end = begin, end
		}
		e.rules = append(e.rules, cr)
	}
	return e, errs
}

// ruleSection validates the target list and returns the shared section.
func ruleSection(r Rule, label string, errs *[]error) (string, bool) {
	if len(r.Targets) == 0 {
		*errs = append(*errs, fmt.Errorf("regex rule %q: at least one target is required", label))
		return "", false
	}
	section := ""
	for _, target := range r.Targets {
		target = strings.TrimSpace(target)
		current := TargetSection(target)
		if current == "" {
			*errs = append(*errs, fmt.Errorf("regex rule %q: unknown target %q", label, target))
			return "", false
		}
		if section == "" {
			section = current
			continue
		}
		if current != section {
			*errs = append(*errs, fmt.Errorf("regex rule %q: targets mix to-provider and from-provider sections", label))
			return "", false
		}
	}
	return section, true
}

func compileBoundary(pattern string) (*regexp.Regexp, error) {
	re, err := regexp.Compile(pattern)
	if err != nil {
		return nil, err
	}
	return re, nil
}

// Command is one rule match whose rule carried a command. Text is the
// command with $1..$n expanded from the match; Match is the matched text.
type Command struct {
	Rule  string
	Text  string
	Match string
}

// ApplyRequest applies a request-side rule set to one prompt block. group is
// one of GroupInstruction/GroupLore/GroupScenario/GroupHistory; age is the
// history age (newest-first, 0 = last reply) and is ignored for other groups.
func (e *Engine) ApplyRequest(text, target, group string, age int) string {
	if e == nil || len(e.rules) == 0 || text == "" {
		return text
	}
	for _, cr := range e.rules {
		if cr.rule.Section() != SectionToProvider {
			continue
		}
		if !cr.rule.MatchesTarget(target) || !cr.rule.MatchesGroup(group, age) {
			continue
		}
		text = cr.replace(text)
	}
	return text
}

// CommandsRequest collects command matches from request-side rules without
// changing the text. The new user prompt uses it once at send time.
func (e *Engine) CommandsRequest(text, target, group string, age int) []Command {
	if e == nil || len(e.rules) == 0 || text == "" {
		return nil
	}
	var commands []Command
	for _, cr := range e.rules {
		if cr.rule.Section() != SectionToProvider || cr.rule.Command == "" {
			continue
		}
		if !cr.rule.MatchesTarget(target) || !cr.rule.MatchesGroup(group, age) {
			continue
		}
		commands = append(commands, cr.commands(text)...)
	}
	return commands
}

// ApplyResponse applies a from-provider rule set to generated text and
// returns the commands carried by matching rules.
func (e *Engine) ApplyResponse(text, target string) (string, []Command) {
	if e == nil || len(e.rules) == 0 || text == "" {
		return text, nil
	}
	var commands []Command
	for _, cr := range e.rules {
		if cr.rule.Section() != SectionFromProvider || !cr.rule.MatchesTarget(target) {
			continue
		}
		if cr.rule.Command != "" {
			commands = append(commands, cr.commands(text)...)
		}
		text = cr.replace(text)
	}
	return text, commands
}

// replace applies the rule's replacement (first match only with CaptureOnce).
func (cr compiledRule) replace(text string) string {
	if cr.rule.CaptureOnce {
		loc := cr.re.FindStringSubmatchIndex(text)
		if loc == nil {
			return text
		}
		repl := cr.re.ExpandString(nil, cr.rule.Replace, text, loc)
		return text[:loc[0]] + string(repl) + text[loc[1]:]
	}
	return cr.re.ReplaceAllString(text, cr.rule.Replace)
}

// commands expands one rule's command for each match (first only with
// CaptureOnce).
func (cr compiledRule) commands(text string) []Command {
	matches := cr.re.FindAllStringSubmatchIndex(text, -1)
	if cr.rule.CaptureOnce && len(matches) > 1 {
		matches = matches[:1]
	}
	out := make([]Command, 0, len(matches))
	for _, match := range matches {
		out = append(out, Command{
			Rule:  cr.rule.Name,
			Text:  string(cr.re.ExpandString(nil, cr.rule.Command, text, match)),
			Match: text[match[0]:match[1]],
		})
	}
	return out
}

// ResponseGate is one from-provider rule with a stream boundary. The gate uses
// Begin/End to capture a span and Find/Replace to render the visible
// replacement; the final pass remains authoritative.
type ResponseGate struct {
	Rule        string
	Begin       *regexp.Regexp
	End         *regexp.Regexp
	Find        *regexp.Regexp
	Replace     string
	CaptureOnce bool
	// CaptureHoldMS/CaptureMaxChars are the per-rule stream capture overrides
	// (zero = stream default).
	CaptureHoldMS   int64
	CaptureMaxChars int
}

// ResponseGates returns the boundary-bearing rules for one response target, in
// rule order.
func (e *Engine) ResponseGates(target string) []ResponseGate {
	if e == nil {
		return nil
	}
	out := make([]ResponseGate, 0)
	for _, cr := range e.rules {
		if cr.rule.Section() != SectionFromProvider || cr.begin == nil || cr.end == nil {
			continue
		}
		if !cr.rule.MatchesTarget(target) {
			continue
		}
		out = append(out, ResponseGate{
			Rule:            cr.rule.Name,
			Begin:           cr.begin,
			End:             cr.end,
			Find:            cr.re,
			Replace:         cr.rule.Replace,
			CaptureOnce:     cr.rule.CaptureOnce,
			CaptureHoldMS:   cr.rule.CaptureHoldMS,
			CaptureMaxChars: cr.rule.CaptureMaxChars,
		})
	}
	return out
}

// ReplaceSpan applies the rule's find/replace to a captured span. It returns
// the rendered span and whether find matched (false = leave the span as-is).
func (g ResponseGate) ReplaceSpan(span string) (string, bool) {
	loc := g.Find.FindStringSubmatchIndex(span)
	if loc == nil {
		return span, false
	}
	if g.CaptureOnce {
		repl := g.Find.ExpandString(nil, g.Replace, span, loc)
		return span[:loc[0]] + string(repl) + span[loc[1]:], true
	}
	return g.Find.ReplaceAllString(span, g.Replace), true
}

// Len reports the number of active compiled rules.
func (e *Engine) Len() int {
	if e == nil {
		return 0
	}
	return len(e.rules)
}
