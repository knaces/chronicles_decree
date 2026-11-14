// Package regex owns the pre/post regex processing system (spec §7
// MISC: "Regex Preprocess: Inbound and Outbound").
//
// Two directions:
//   - Inbound: transforms applied to text before it is sent to a
//     model (request build) — consumed by the chat pipeline.
//   - Outbound: transforms applied to model output before it is
//     displayed or stored.
//
// Rules are user/universe-scoped data (user.config.regex and
// universe.json "regex"); this package owns compilation, ordering and
// application semantics. Invalid rules are reported and skipped so a
// bad pattern can never break a reply.
package regex

import (
	"fmt"
	"regexp"
	"strings"

	"chronicles-decree/server/src/macros"
)

// Directions.
const (
	DirectionInbound  = "inbound"
	DirectionOutbound = "outbound"
	DirectionBoth     = "both"
)

// Rule is one find/replace transform.
type Rule struct {
	Name      string `json:"name"`
	Find      string `json:"find"`
	Replace   string `json:"replace"`
	Flags     string `json:"flags,omitempty"`     // Go inline flags: i, m, s, U
	Direction string `json:"direction,omitempty"` // inbound | outbound | both
	Enabled   *bool  `json:"enabled,omitempty"`   // nil = true
}

// IsEnabled resolves the enabled default.
func (r Rule) IsEnabled() bool { return r.Enabled == nil || *r.Enabled }

// NormalizedDirection resolves the direction default ("both").
func (r Rule) NormalizedDirection() string {
	switch strings.TrimSpace(r.Direction) {
	case "", DirectionBoth:
		return DirectionBoth
	case DirectionInbound:
		return DirectionInbound
	case DirectionOutbound:
		return DirectionOutbound
	default:
		return strings.TrimSpace(r.Direction) // invalid; Compile reports it
	}
}

type compiledRule struct {
	rule Rule
	re   *regexp.Regexp
}

// Engine is an ordered, compiled rule set.
type Engine struct {
	rules []compiledRule
}

// Compile builds an engine. Invalid rules are skipped and returned in
// the error slice; valid rules keep their relative order.
func Compile(rules []Rule) (*Engine, []error) {
	return CompileUser(rules, macros.DefaultUser)
}

// CompileUser expands {{user}} in find/replace before compiling.
func CompileUser(rules []Rule, user string) (*Engine, []error) {
	rules = ExpandUser(rules, user)
	return compileExpanded(rules)
}

// ExpandUser returns copies of the rules with {{user}} expanded.
func ExpandUser(rules []Rule, user string) []Rule {
	out := make([]Rule, len(rules))
	for i, r := range rules {
		r.Find = macros.ExpandUser(r.Find, user)
		r.Replace = macros.ExpandUser(r.Replace, user)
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
		if strings.TrimSpace(r.Find) == "" {
			errs = append(errs, fmt.Errorf("regex rule %d (%q): find is required", i, r.Name))
			continue
		}
		switch r.NormalizedDirection() {
		case DirectionBoth, DirectionInbound, DirectionOutbound:
		default:
			errs = append(errs, fmt.Errorf("regex rule %q: direction %q must be inbound|outbound|both", r.Name, r.Direction))
			continue
		}
		pattern := r.Find
		if flags := strings.TrimSpace(r.Flags); flags != "" {
			pattern = "(?" + flags + ")" + pattern
		}
		re, err := regexp.Compile(pattern)
		if err != nil {
			errs = append(errs, fmt.Errorf("regex rule %q: %w", r.Name, err))
			continue
		}
		e.rules = append(e.rules, compiledRule{rule: r, re: re})
	}
	return e, errs
}

// Apply runs the rules matching direction in order.
func (e *Engine) Apply(text, direction string) string {
	if e == nil || len(e.rules) == 0 || text == "" {
		return text
	}
	for _, cr := range e.rules {
		dir := cr.rule.NormalizedDirection()
		if dir != DirectionBoth && dir != direction {
			continue
		}
		text = cr.re.ReplaceAllString(text, cr.rule.Replace)
	}
	return text
}

// Len reports the number of active compiled rules.
func (e *Engine) Len() int {
	if e == nil {
		return 0
	}
	return len(e.rules)
}
