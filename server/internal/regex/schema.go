// Package regex owns the request/response regex rule system.
//
// Three sides, named by their endpoint:
//   - request: rules patch prompt blocks after macros and before trimming;
//     they select block groups and may filter history by age.
//   - response: rules rewrite raw generated text before storage; they may
//     collect commands and declare begin/end markers for the stream gate.
//   - display: rules change only the text a client shows (ApplyDisplay); they
//     never reach storage, the prompt or commands.
//
// Rules are profile config data (prompting.regex) or card data; this package
// owns validation, compilation, ordering, and application semantics. Invalid
// rules are reported and skipped so a bad pattern can never break a reply.
package regex

import (
	"fmt"
	"slices"
	"strings"
)

// Sections. A rule set stores the sides separately.
const (
	SectionRequest  = "request"
	SectionResponse = "response"
	SectionDisplay  = "display"
)

// Targets name the exact message a rule applies to. One rule may select
// several targets, but they must all live in the same section.
const (
	// Request targets.
	TargetUserMessage            = "user_message"
	TargetPartyGenerationRequest = "party_generation_request"

	// targetRetired names no message any more. Cards and files may still list
	// it: it is accepted and never matches.
	targetRetired = "party_message"

	// Response targets.
	TargetToUserResponse    = "to_user_response"
	TargetToPartyResponse   = "to_party_response"
	TargetToPartyGeneration = "to_party_generation"

	// Display targets: the message a client is about to show.
	TargetShownUser  = "shown_user_message"
	TargetShownReply = "shown_reply"
	TargetShownParty = "shown_party_reply"
)

// Block groups select which part of a request a request-side rule touches.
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
	Request  []Rule `json:"request,omitempty"`
	Response []Rule `json:"response,omitempty"`
	Display  []Rule `json:"display,omitempty"`
}

// All returns every section in stable order (request, response, display).
func (s RuleSet) All() []Rule {
	out := make([]Rule, 0, s.Len())
	out = append(out, s.Request...)
	out = append(out, s.Response...)
	out = append(out, s.Display...)
	return out
}

// Len reports the number of rules in all sections.
func (s RuleSet) Len() int { return len(s.Request) + len(s.Response) + len(s.Display) }

// Merge appends rule sets in order (card first, then profile).
func Merge(sets ...RuleSet) RuleSet {
	var out RuleSet
	for _, set := range sets {
		out.Request = append(out.Request, set.Request...)
		out.Response = append(out.Response, set.Response...)
		out.Display = append(out.Display, set.Display...)
	}
	return out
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
	return RuleSet{Request: drop(s.Request), Response: drop(s.Response), Display: drop(s.Display)}
}

// TargetSection reports the section a target belongs to ("" when unknown).
func TargetSection(target string) string {
	switch strings.TrimSpace(target) {
	case TargetUserMessage, TargetPartyGenerationRequest, targetRetired:
		return SectionRequest
	case TargetToUserResponse, TargetToPartyResponse, TargetToPartyGeneration:
		return SectionResponse
	case TargetShownUser, TargetShownReply, TargetShownParty:
		return SectionDisplay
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

	// BoundaryBegin/BoundaryEnd are optional regexes for response rules.
	// They only mark the part of the stream that is held back and buffered; Find
	// then runs inside it and does the exact matching. Flag i applies to them
	// too. No boundary means Find runs once on the whole reply at finish.
	BoundaryBegin string `json:"boundary_begin,omitempty"`
	BoundaryEnd   string `json:"boundary_end,omitempty"`

	Find    string `json:"find"`
	Replace string `json:"replace"`
	Flags   string `json:"flags,omitempty"` // Go inline flags: i, m, s, U
	Command string `json:"command,omitempty"`

	// CaptureOnce applies Find to the first valid match only.
	CaptureOnce bool `json:"capture_once,omitempty"`

	// Request-side block groups.
	Instruction bool `json:"instruction,omitempty"`
	Lore        bool `json:"lore,omitempty"`
	Scenario    bool `json:"scenario,omitempty"`
	History     bool `json:"history,omitempty"`

	// OlderThan is the history cutoff, newest-first: -1 (default) = every turn
	// including the last reply; 0 = all history minus the last reply; x = turns
	// older than turn x. It only applies with History.
	OlderThan *int `json:"older_than,omitempty"`

	Enabled *bool `json:"enabled,omitempty"` // nil = true

	// Scope belongs to the rules of a character: ScopeOwn (empty) or
	// ScopeGeneral.
	Scope string `json:"scope,omitempty"`
	// Owner is the character whose rule this is, set when a chat puts its rules
	// together; empty for universe and profile rules.
	Owner string `json:"-"`
	// Own is set when a chat puts its rules together and the rule is one of the
	// user's profile, not of a card or a character.
	Own bool `json:"-"`
}

const (
	// ScopeOwn keeps a character's rule to what the character says and to the
	// universe's direct answer to it.
	ScopeOwn = "own"
	// ScopeGeneral lets it see every message its targets name. Such rules run
	// after all others, in party order or, in a party chat, in turn order.
	ScopeGeneral = "general"
)

// ownTargets are the messages that can belong to one character.
var ownTargets = []string{
	TargetPartyGenerationRequest, TargetToPartyResponse, TargetToPartyGeneration, TargetShownParty, TargetShownReply, TargetShownUser,
}

// OwnedBy returns the set as rules of one character: {{self}} is its name, and
// ids differ from those of the same rule on another card. The general rules are
// returned apart, because they run last.
func (s RuleSet) OwnedBy(id, name string) (own, general RuleSet) {
	split := func(rules []Rule) (own, general []Rule) {
		for _, rule := range ExpandMacros(rules, "", name) {
			rule.Owner = id
			if rule.ID != "" {
				rule.ID = OwnedID(id, rule.ID)
			}
			if rule.Scope == ScopeGeneral {
				general = append(general, rule)
			} else {
				own = append(own, rule)
			}
		}
		return own, general
	}
	own.Request, general.Request = split(s.Request)
	own.Response, general.Response = split(s.Response)
	own.Display, general.Display = split(s.Display)
	return own, general
}

// InTurnOrder puts the response rules of characters in the order of these
// characters; one that is not among them comes after them. The other rules, and
// the other sections, keep their place: request rules shape the cached prompt,
// which must not change with every turn.
func (s RuleSet) InTurnOrder(characters []string) RuleSet {
	place := func(owner string) int {
		if owner == "" {
			return -1
		}
		if at := slices.Index(characters, owner); at >= 0 {
			return at
		}
		return len(characters)
	}
	s.Response = slices.Clone(s.Response)
	slices.SortStableFunc(s.Response, func(a, b Rule) int { return place(a.Owner) - place(b.Owner) })
	return s
}

// OwnedID is the name a chat uses for a rule or instruction of a character, so
// that two cards may use the same one.
func OwnedID(character, id string) string { return character + "/" + id }

// ValidateScopes checks Rule.Scope, which only the rules of a character have. A
// rule of the character alone needs a target that can be its own.
func ValidateScopes(set RuleSet, character bool) []error {
	var errs []error
	for i, rule := range set.All() {
		switch {
		case !character && rule.Scope != "":
			errs = append(errs, fmt.Errorf("rule %s: scope is only for the rules of a character", RuleLabel(rule, i)))
		case !character || rule.Scope == ScopeGeneral:
		case rule.Scope != "" && rule.Scope != ScopeOwn:
			errs = append(errs, fmt.Errorf("rule %s: scope must be %s or %s", RuleLabel(rule, i), ScopeOwn, ScopeGeneral))
		default:
			for _, target := range rule.Targets {
				if target = strings.TrimSpace(target); TargetSection(target) != "" && !slices.Contains(ownTargets, target) {
					errs = append(errs, fmt.Errorf("rule %s: target %s is never the character's own message; use scope %q", RuleLabel(rule, i), target, ScopeGeneral))
				}
			}
		}
	}
	return errs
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

// MatchesGroup reports whether a request-side rule applies to one block group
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

// RuleLabel returns the diagnostic label used in validation errors.
func RuleLabel(r Rule, index int) string {
	if label := strings.TrimSpace(r.Name); label != "" {
		return label
	}
	if label := strings.TrimSpace(r.ID); label != "" {
		return label
	}
	return fmt.Sprintf("#%d", index)
}

// ValidateRuleSet validates every section through the same compiler used at
// runtime. It returns the skipped-rule errors (empty when all rules compile).
func ValidateRuleSet(set RuleSet) []error {
	_, errs := CompileSet(set, "", "")
	return errs
}
