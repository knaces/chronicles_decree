// Package regex owns the pre/post regex processing system (spec §7
// MISC: "Regex Preprocess: Inbound and Outbound").
//
// Two directions:
//   - Inbound: transforms applied to text before it is sent to a
//     model (request build) — consumed by the chat pipeline.
//   - Outbound: transforms applied to model output before it is
//     displayed or stored.
//
// Rules are user-scoped data (user.config.regex); this package owns
// compilation, ordering and application semantics. Invalid rules are
// reported and skipped so a bad pattern can never break a reply.
package regex

import (
	"fmt"
	"regexp"
	"strings"

	"chronicles-decree/server/src/macros"
)

// Directions.
// Direction values are the legacy two-way switch. New rules use Directions,
// the flow-specific channels below. The legacy values still normalize so an
// older profile or card keeps working until it is edited.
const (
	DirectionInbound  = "inbound"
	DirectionOutbound = "outbound"
	DirectionBoth     = "both"
)

// Channels name the exact prompt/output surface a rule applies to. They are
// the multi-select `directions` values.
const (
	// OutboundUser is the universe reply shown to the user (main reply,
	// continue, and the user-reply regeneration).
	OutboundUser = "outbound_user"
	// InboundUniverseToUser is the prompt/context for that user-facing reply.
	InboundUniverseToUser = "inbound_universe_to_user"
	// OutboundParty is a party member's reply (single or grouped).
	OutboundParty = "outbound_party"
	// InboundParty is the prompt/context for party replies.
	InboundParty = "inbound_party"
	// InboundUniverseToParty is the prompt/context for a universe reaction
	// to party turns.
	InboundUniverseToParty = "inbound_universe_to_party"
	// OutboundUniverseToParty is that universe reaction's visible reply.
	OutboundUniverseToParty = "outbound_universe_to_party"
)

var inboundChannels = []string{
	InboundUniverseToUser,
	InboundParty,
	InboundUniverseToParty,
}

var outboundChannels = []string{
	OutboundUser,
	OutboundParty,
	OutboundUniverseToParty,
}

// Channels returns every valid channel, used by legacy "both"/empty rules.
func Channels() []string {
	out := make([]string, 0, len(inboundChannels)+len(outboundChannels))
	out = append(out, inboundChannels...)
	out = append(out, outboundChannels...)
	return out
}

// IsOutboundChannel reports whether a channel carries model output rather
// than a provider prompt.
func IsOutboundChannel(channel string) bool {
	switch channel {
	case OutboundUser, OutboundParty, OutboundUniverseToParty:
		return true
	default:
		return false
	}
}

// ValidChannel reports whether a channel name is known.
func ValidChannel(channel string) bool {
	switch channel {
	case OutboundUser, InboundUniverseToUser, OutboundParty,
		InboundParty, InboundUniverseToParty, OutboundUniverseToParty:
		return true
	default:
		return false
	}
}

// Rule is one find/replace transform.
type Rule struct {
	Name    string `json:"name"`
	Find    string `json:"find"`
	Replace string `json:"replace"`
	Flags   string `json:"flags,omitempty"` // Go inline flags: i, m, s, U
	// Directions lists the exact flows this rule applies to. Direction is
	// the legacy two-way value used only when Directions is empty.
	Directions []string `json:"directions,omitempty"`
	Direction  string   `json:"direction,omitempty"` // inbound | outbound | both (legacy)
	// Command is an optional prompt command run for each match (for example
	// `image raw $1`). $1..$n expand from the regex groups. Outbound channels
	// run it on model output; inbound channels run it once on the new prompt.
	// The replace still applies to the text.
	Command string `json:"command,omitempty"`
	// Scope limits an inbound rule to prompt text or chat history.
	// Empty/all applies everywhere; history/prompt only to that block kind.
	Scope string `json:"scope,omitempty"`
	// OlderThan skips the newest N history blocks (0 = no limit). It only
	// applies to history-scoped inbound rules.
	OlderThan int   `json:"older_than,omitempty"`
	Enabled   *bool `json:"enabled,omitempty"` // nil = true
}

// IsEnabled resolves the enabled default.
func (r Rule) IsEnabled() bool { return r.Enabled == nil || *r.Enabled }

// Scopes for inbound rules.
const (
	ScopeAll     = "all"
	ScopeHistory = "history"
	ScopePrompt  = "prompt"
)

// NormalizedScope resolves the scope default ("all").
func (r Rule) NormalizedScope() string {
	switch strings.TrimSpace(r.Scope) {
	case "", ScopeAll:
		return ScopeAll
	case ScopeHistory, ScopePrompt:
		return strings.TrimSpace(r.Scope)
	default:
		return strings.TrimSpace(r.Scope) // invalid; Compile reports it
	}
}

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

// TargetChannels resolves the flows a rule applies to. Explicit Directions
// win; a legacy direction expands to every inbound/outbound channel so
// pre-multiselect rules keep their old reach.
func (r Rule) TargetChannels() []string {
	if len(r.Directions) > 0 {
		out := make([]string, 0, len(r.Directions))
		seen := make(map[string]bool, len(r.Directions))
		for _, channel := range r.Directions {
			channel = strings.TrimSpace(channel)
			if channel == "" || seen[channel] {
				continue
			}
			seen[channel] = true
			out = append(out, channel)
		}
		return out
	}
	switch r.NormalizedDirection() {
	case DirectionInbound:
		return append([]string(nil), inboundChannels...)
	case DirectionOutbound:
		return append([]string(nil), outboundChannels...)
	default:
		return Channels()
	}
}

// MatchesChannel reports whether the rule applies to one flow channel.
func (r Rule) MatchesChannel(channel string) bool {
	for _, candidate := range r.TargetChannels() {
		if candidate == channel {
			return true
		}
	}
	return false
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
	return CompileMacros(rules, user, "")
}

// CompileMacros expands {{user}} and {{self}} before compiling. Card rules
// use {{self}} for the card's display name; profile rules leave it empty.
func CompileMacros(rules []Rule, user, self string) (*Engine, []error) {
	return compileExpanded(ExpandMacros(rules, user, self))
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
		if strings.TrimSpace(r.Find) == "" {
			errs = append(errs, fmt.Errorf("regex rule %d (%q): find is required", i, r.Name))
			continue
		}
		if len(r.Directions) > 0 {
			validChannels := true
			for _, channel := range r.Directions {
				if !ValidChannel(strings.TrimSpace(channel)) {
					errs = append(errs, fmt.Errorf("regex rule %q: direction %q must be one of the flow channels", r.Name, channel))
					validChannels = false
					break
				}
			}
			if !validChannels {
				continue
			}
		} else {
			switch r.NormalizedDirection() {
			case DirectionBoth, DirectionInbound, DirectionOutbound:
			default:
				errs = append(errs, fmt.Errorf("regex rule %q: direction %q must be inbound|outbound|both or use directions", r.Name, r.Direction))
				continue
			}
		}
		scope := r.NormalizedScope()
		switch scope {
		case ScopeAll, ScopeHistory, ScopePrompt:
		default:
			errs = append(errs, fmt.Errorf("regex rule %q: scope %q must be all|history|prompt", r.Name, r.Scope))
			continue
		}
		if r.OlderThan < 0 {
			errs = append(errs, fmt.Errorf("regex rule %q: older_than must be 0 or greater", r.Name))
			continue
		}
		if r.OlderThan > 0 && scope != ScopeHistory {
			errs = append(errs, fmt.Errorf("regex rule %q: older_than requires scope history", r.Name))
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

// Command is one rule match whose rule carried a command. Text is the
// command with $1..$n expanded from the match; Match is the matched text.
type Command struct {
	Rule  string
	Text  string
	Match string
}

// Apply runs the rules matching one flow channel in order.
func (e *Engine) Apply(text, channel string) string {
	return e.ApplyBlock(text, channel, "", 0)
}

// ApplyOutbound applies outbound rules for one channel and returns commands
// from rules that matched. The caller decides what to execute.
func (e *Engine) ApplyOutbound(text, channel string) (string, []Command) {
	return e.ApplyWithCommands(text, channel, "", 0)
}

// ApplyBlock runs rules that match the flow channel and block kind. kind is
// "history" for chat turns, "prompt" for instructions/lore/scenario text,
// or "" for outbound output. age is the block's age in history blocks
// (0 = newest) and only affects OlderThan rules.
func (e *Engine) ApplyBlock(text, channel, kind string, age int) string {
	out, _ := e.ApplyWithCommands(text, channel, kind, age)
	return out
}

// ApplyWithCommands is ApplyBlock plus the commands from matching rules.
// Commands are collected only for outbound channels; inbound callers that
// want side effects use Commands on the new prompt text.
func (e *Engine) ApplyWithCommands(text, channel, kind string, age int) (string, []Command) {
	if e == nil || len(e.rules) == 0 || text == "" {
		return text, nil
	}
	var commands []Command
	for _, cr := range e.rules {
		if !cr.rule.MatchesChannel(channel) {
			continue
		}
		if !scopeMatches(cr.rule, kind, age) {
			continue
		}
		if cr.rule.Command != "" && IsOutboundChannel(channel) {
			for _, match := range cr.re.FindAllStringSubmatchIndex(text, -1) {
				commands = append(commands, Command{
					Rule:  cr.rule.Name,
					Text:  string(cr.re.ExpandString(nil, cr.rule.Command, text, match)),
					Match: text[match[0]:match[1]],
				})
			}
		}
		text = cr.re.ReplaceAllString(text, cr.rule.Replace)
	}
	return text, commands
}

// Commands returns the command matches for one inbound channel and block kind
// without changing the text. Inbound callers use it on the new user prompt so
// a rule can run an action once at send time instead of on every rebuild.
func (e *Engine) Commands(text, channel, kind string, age int) []Command {
	if e == nil || len(e.rules) == 0 || text == "" {
		return nil
	}
	var commands []Command
	for _, cr := range e.rules {
		if cr.rule.Command == "" {
			continue
		}
		if !cr.rule.MatchesChannel(channel) {
			continue
		}
		if !scopeMatches(cr.rule, kind, age) {
			continue
		}
		for _, match := range cr.re.FindAllStringSubmatchIndex(text, -1) {
			commands = append(commands, Command{
				Rule:  cr.rule.Name,
				Text:  string(cr.re.ExpandString(nil, cr.rule.Command, text, match)),
				Match: text[match[0]:match[1]],
			})
		}
	}
	return commands
}

// scopeMatches applies a rule's scope and history age window.
func scopeMatches(r Rule, kind string, age int) bool {
	// older_than is validated as history-only; the kind check stays
	// defensive so a hand-built Engine can never leak it into prompts.
	if r.OlderThan > 0 && (kind != ScopeHistory || age < r.OlderThan) {
		return false
	}
	switch r.NormalizedScope() {
	case ScopeAll:
		// Outbound has no block kind; unscoped rules still apply there.
		return true
	case ScopeHistory:
		return kind == ScopeHistory
	case ScopePrompt:
		return kind == ScopePrompt
	default:
		return false
	}
}

// Len reports the number of active compiled rules.
func (e *Engine) Len() int {
	if e == nil {
		return 0
	}
	return len(e.rules)
}
