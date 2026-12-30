package regex

import (
	"fmt"
	"regexp"
	"slices"
	"strings"

	"chronicles-decree/server/internal/macros"
	"chronicles-decree/server/internal/script"
)

// compiledRule is a validated rule with its compiled patterns.
type compiledRule struct {
	rule    Rule
	label   string
	section string
	re      *regexp.Regexp
	begin   *regexp.Regexp
	end     *regexp.Regexp
}

// Engine is an ordered, compiled rule set.
type Engine struct {
	rules []compiledRule
	// speakers are the characters the message is by or answers.
	speakers []string
}

// For returns the engine for a message by these characters, or one of the
// universe that answers them. Their own rules apply only there.
func (e *Engine) For(characters ...string) *Engine {
	if e == nil {
		return nil
	}
	return &Engine{rules: e.rules, speakers: characters}
}

// applying lists the rules that run on a message for target, in their order.
// Who wrote the message goes first: for one of a character that is the
// character, whatever the scope of its rules, else the universe, whose rules
// lead the list anyway.
func (e *Engine) applying(section, target string) []compiledRule {
	if e == nil {
		return nil
	}
	var first, rest []compiledRule
	for _, cr := range e.rules {
		if cr.section != section || !cr.rule.MatchesTarget(target) {
			continue
		}
		speaks := cr.rule.Owner != "" && slices.Contains(e.speakers, cr.rule.Owner)
		switch {
		case speaks && slices.Contains(characterMessages, target):
			first = append(first, cr)
		case speaks || cr.rule.Owner == "" || cr.rule.Scope == ScopeGeneral:
			rest = append(rest, cr)
		}
	}
	return append(first, rest...)
}

// characterMessages are the targets whose message a character wrote.
var characterMessages = []string{TargetToPartyResponse, TargetShownParty, TargetShownUser}

// Compile builds an engine with an empty macro context; macro tokens in
// find/replace/command stay literal.
func Compile(rules []Rule) (*Engine, []error) {
	return CompileMacros(rules, "", "")
}

// CompileUser expands {{user}} in find/replace/command before compiling.
func CompileUser(rules []Rule, user string) (*Engine, []error) {
	return CompileMacros(rules, user, "")
}

// CompileMacros expands {{user}} and {{self}} before compiling. Card rules
// use {{self}} for the card's display name; profile rules leave it empty.
func CompileMacros(rules []Rule, user, self string) (*Engine, []error) {
	return compileExpanded(ExpandMacros(rules, user, self))
}

// CompileSet compiles every section of a rule set in order (request first).
// A rule must target the messages of the section that lists it; misplaced
// rules are reported and skipped. Invalid rules are skipped; valid rules keep their
// relative order. Disabled rules are skipped silently.
func CompileSet(set RuleSet, user, self string) (*Engine, []error) {
	return compileRuleLists(
		ExpandMacros(set.Request, user, self),
		ExpandMacros(set.Response, user, self),
		ExpandMacros(set.Display, user, self),
	)
}

// CompileScoped compiles card rules and profile rules in effective merge order
// (card before profile per section). Card rules expand {{self}} with cardSelf
// (the card/universe display name); profile rules keep {{self}} literal.
func CompileScoped(card, profile RuleSet, user, cardSelf string) (*Engine, []error) {
	req := make([]Rule, 0, len(card.Request)+len(profile.Request))
	req = append(req, ExpandMacros(card.Request, user, cardSelf)...)
	req = append(req, ExpandMacros(profile.Request, user, "")...)
	resp := make([]Rule, 0, len(card.Response)+len(profile.Response))
	resp = append(resp, ExpandMacros(card.Response, user, cardSelf)...)
	resp = append(resp, ExpandMacros(profile.Response, user, "")...)
	disp := make([]Rule, 0, len(card.Display)+len(profile.Display))
	disp = append(disp, ExpandMacros(card.Display, user, cardSelf)...)
	disp = append(disp, ExpandMacros(profile.Display, user, "")...)
	return compileRuleLists(req, resp, disp)
}

func compileRuleLists(requestRules, responseRules, displayRules []Rule) (*Engine, []error) {
	e := &Engine{rules: make([]compiledRule, 0, len(requestRules)+len(responseRules))}
	var errs []error
	compileList := func(rules []Rule, expected string, base int) {
		for i, r := range rules {
			cr, err := compileRule(r, base+i, expected)
			if err != nil {
				errs = append(errs, err)
				continue
			}
			if cr != nil {
				e.rules = append(e.rules, *cr)
			}
		}
	}
	compileList(requestRules, SectionRequest, 0)
	compileList(responseRules, SectionResponse, len(requestRules))
	compileList(displayRules, SectionDisplay, len(requestRules)+len(responseRules))
	return e, errs
}

// ExpandUser returns copies of the rules with {{user}} expanded.
func ExpandUser(rules []Rule, user string) []Rule {
	return ExpandMacros(rules, user, "")
}

// ExpandMacros returns copies of the rules with {{user}} and {{self}}
// expanded in Find, the boundaries, Replace, and Command. A name counts as
// plain text there: "Dr. Who (old)" is no pattern and "$1" in a name no
// capture. Expansion is one pass: values that contain another token stay
// literal. Empty context leaves the token literal.
func ExpandMacros(rules []Rule, user, self string) []Rule {
	names := func(plain func(string) string) *strings.Replacer {
		return strings.NewReplacer(
			"{{user}}", macros.ExpandUser("{{user}}", plain(user)),
			"{{self}}", macros.ExpandSelf("{{self}}", plain(self)),
		)
	}
	pattern := names(regexp.QuoteMeta)
	template := names(func(name string) string { return strings.ReplaceAll(name, "$", "$$") })
	out := make([]Rule, len(rules))
	for i, r := range rules {
		r.Find = pattern.Replace(r.Find)
		r.BoundaryBegin = pattern.Replace(r.BoundaryBegin)
		r.BoundaryEnd = pattern.Replace(r.BoundaryEnd)
		r.Replace = template.Replace(r.Replace)
		r.Command = template.Replace(r.Command)
		out[i] = r
	}
	return out
}

func compileExpanded(rules []Rule) (*Engine, []error) {
	e := &Engine{rules: make([]compiledRule, 0, len(rules))}
	var errs []error
	for i, r := range rules {
		cr, err := compileRule(r, i, "")
		if err != nil {
			errs = append(errs, err)
			continue
		}
		if cr != nil {
			e.rules = append(e.rules, *cr)
		}
	}
	return e, errs
}

// compileRule validates and compiles one rule. It returns (nil, nil) for a
// disabled rule, (nil, err) for an invalid rule, and a compiledRule otherwise.
// expected is "" to accept either section or SectionRequest/SectionResponse to
// require a section placement.
func compileRule(r Rule, index int, expected string) (*compiledRule, error) {
	if !r.IsEnabled() {
		return nil, nil
	}
	label := RuleLabel(r, index)
	if strings.TrimSpace(r.Find) == "" {
		return nil, fmt.Errorf("regex rule %q: find is required", label)
	}
	section, err := ruleSection(r, label)
	if err != nil {
		return nil, err
	}
	if expected != "" && section != expected {
		return nil, fmt.Errorf("regex rule %q: wrong list section: %s rule in %s list", label, section, expected)
	}
	if section == SectionDisplay {
		if r.BoundaryBegin != "" || r.BoundaryEnd != "" || r.Command != "" {
			return nil, fmt.Errorf("regex rule %q: display rules have no boundaries or command", label)
		}
		if r.Instruction || r.Lore || r.Scenario || r.History || r.OlderThanValue() != DefaultOlderThan {
			return nil, fmt.Errorf("regex rule %q: block groups and older_than are request-only", label)
		}
	} else if section == SectionRequest {
		if strings.TrimSpace(r.BoundaryBegin) != "" || strings.TrimSpace(r.BoundaryEnd) != "" {
			return nil, fmt.Errorf("regex rule %q: boundaries are request/response only", label)
		}
		if !r.Instruction && !r.Lore && !r.Scenario && !r.History {
			return nil, fmt.Errorf("regex rule %q: choose at least one block group", label)
		}
		if r.OlderThanValue() < DefaultOlderThan {
			return nil, fmt.Errorf("regex rule %q: older_than must be -1 or greater", label)
		}
		if r.OlderThanValue() != DefaultOlderThan && !r.History {
			return nil, fmt.Errorf("regex rule %q: older_than requires the history group", label)
		}
	} else {
		if r.Instruction || r.Lore || r.Scenario || r.History {
			return nil, fmt.Errorf("regex rule %q: block groups are request-only", label)
		}
		if r.OlderThanValue() != DefaultOlderThan {
			return nil, fmt.Errorf("regex rule %q: older_than applies to request history rules only", label)
		}
		if (strings.TrimSpace(r.BoundaryBegin) == "") != (strings.TrimSpace(r.BoundaryEnd) == "") {
			return nil, fmt.Errorf("regex rule %q: boundary_begin and boundary_end must be set together", label)
		}
	}
	pattern := r.Find
	if flags := strings.TrimSpace(r.Flags); flags != "" {
		if !validFlags(flags) {
			return nil, fmt.Errorf("regex rule %q: flags %q must contain only i, m, s, U", label, flags)
		}
		pattern = "(?" + flags + ")" + pattern
	}
	re, err := regexp.Compile(pattern)
	if err != nil {
		return nil, fmt.Errorf("regex rule %q: %w", label, err)
	}
	var begin, end *regexp.Regexp
	if section == SectionResponse && strings.TrimSpace(r.BoundaryBegin) != "" {
		// The markers only pick the part to buffer; of the flags they follow i.
		fold := ""
		if strings.Contains(r.Flags, "i") {
			fold = "(?i)"
		}
		begin, err = regexp.Compile(fold + r.BoundaryBegin)
		if err != nil {
			return nil, fmt.Errorf("regex rule %q: boundary_begin: %w", label, err)
		}
		end, err = regexp.Compile(fold + r.BoundaryEnd)
		if err != nil {
			return nil, fmt.Errorf("regex rule %q: boundary_end: %w", label, err)
		}
		if begin.MatchString("") {
			return nil, fmt.Errorf("regex rule %q: boundary_begin must not match an empty string", label)
		}
	}
	r.Replace = normalizeTemplate(r.Replace)
	r.Command = normalizeTemplate(r.Command)
	return &compiledRule{rule: r, label: label, section: section, re: re, begin: begin, end: end}, nil
}

var templateRef = regexp.MustCompile(`\$\$|\$&|(?i:\{\{match\}\})|\$[0-9]+`)

// normalizeTemplate puts the capture references of a replacement or command
// into the form regexp.Expand reads. The whole match may be written $0, $&
// (JavaScript) or {{match}} (SillyTavern), and a letter may follow a number:
// "$1st" would otherwise name a group "1st". "$$" stays a literal "$".
func normalizeTemplate(template string) string {
	return templateRef.ReplaceAllStringFunc(template, func(ref string) string {
		switch {
		case ref == "$$":
			return ref
		case ref[1] >= '0' && ref[1] <= '9':
			return "${" + ref[1:] + "}"
		}
		return "${0}"
	})
}

// validFlags enforces the inline flag allowlist grammar: only Go/RE2 i, m, s,
// U characters may be interpolated into the (?...) flag prefix.
func validFlags(flags string) bool {
	for _, r := range flags {
		switch r {
		case 'i', 'm', 's', 'U':
		default:
			return false
		}
	}
	return true
}

// ruleSection validates the target list and returns its shared section.
func ruleSection(r Rule, label string) (string, error) {
	if len(r.Targets) == 0 {
		return "", fmt.Errorf("regex rule %q: at least one target is required", label)
	}
	section := ""
	for _, target := range r.Targets {
		target = strings.TrimSpace(target)
		current := TargetSection(target)
		if current == "" {
			return "", fmt.Errorf("regex rule %q: unknown target %q", label, target)
		}
		if section == "" {
			section = current
			continue
		}
		if current != section {
			return "", fmt.Errorf("regex rule %q: targets mix request and response sections", label)
		}
	}
	return section, nil
}

// Command is one rule match whose rule carried a command. Text is the command
// with $1..$n expanded from the match; Match is the matched text. Rule is the
// rule's diagnostic label (name, id, or #index).
type Command struct {
	Rule  string
	Text  string
	Match string
	// Owner is the character whose rule gave the command, see Rule.Owner.
	Owner string
	// Own says the rule is the user's, see Rule.Own.
	Own bool
}

// ApplyRequest applies matching request-side rules to one prompt block in rule
// order. group is one of GroupInstruction/GroupLore/GroupScenario/GroupHistory;
// age is the history age (newest-first, 0 = last reply) and is ignored for
// non-history groups.
func (e *Engine) ApplyRequest(text, target, group string, age int) string {
	if e == nil || len(e.rules) == 0 || text == "" {
		return text
	}
	for _, cr := range e.applying(SectionRequest, target) {
		if !cr.rule.MatchesGroup(group, age) {
			continue
		}
		text = cr.replace(text)
	}
	return text
}

// CommandsRequest collects command matches from matching request-side rules
// without changing the text.
func (e *Engine) CommandsRequest(text, target, group string, age int) []Command {
	if e == nil || len(e.rules) == 0 || text == "" {
		return nil
	}
	var commands []Command
	for _, cr := range e.applying(SectionRequest, target) {
		if cr.rule.Command == "" || !cr.rule.MatchesGroup(group, age) {
			continue
		}
		commands = append(commands, cr.commands(text)...)
	}
	return commands
}

// ApplyResponse applies matching response-side rules to generated text in rule
// order and returns the commands carried by matching rules. Commands are
// expanded against the text at that rule's step, before its replacement.
func (e *Engine) ApplyResponse(text, target string) (string, []Command) {
	return e.applyResponse(text, target, false)
}

// DisplayText is one message a client is about to show.
type DisplayText struct {
	Target string `json:"target"`
	Text   string `json:"text"`
	// MemberID is the party member that wrote the message or, for a message of
	// the universe, the one it answers. A message of the user needs none.
	MemberID string `json:"member_id,omitempty"`
}

// MaxDisplayBytes bounds one displayed text. A rule whose result would be
// larger is skipped, so a replacement that multiplies its matches cannot
// exhaust memory. Matching itself is linear in the text (RE2).
const MaxDisplayBytes = 1 << 20

// ApplyDisplay applies matching display rules to the text a client is about to
// show, in rule order.
func (e *Engine) ApplyDisplay(text, target string) string {
	if e == nil || text == "" || len(text) > MaxDisplayBytes {
		return text
	}
	for _, cr := range e.applying(SectionDisplay, target) {
		if next, ok := cr.replaceBounded(text, MaxDisplayBytes); ok {
			text = next
		}
	}
	return text
}

// replaceBounded is replace that gives up once the result passes limit bytes.
func (cr compiledRule) replaceBounded(text string, limit int) (string, bool) {
	n := -1
	if cr.rule.CaptureOnce {
		n = 1
	}
	var out []byte
	last := 0
	for _, loc := range cr.re.FindAllStringSubmatchIndex(text, n) {
		out = append(out, text[last:loc[0]]...)
		// Each capture reference yields at most the whole match, so this
		// bounds the expansion before it is built.
		refs := strings.Count(cr.rule.Replace, "$")
		if len(out)+len(cr.rule.Replace)+refs*(loc[1]-loc[0]) > limit {
			return "", false
		}
		out = cr.re.ExpandString(out, cr.rule.Replace, text, loc)
		last = loc[1]
	}
	if len(out)+len(text)-last > limit {
		return "", false
	}
	return string(append(out, text[last:]...)), true
}

// ApplyResponsePartial is ApplyResponse while streaming: boundary-bearing
// rules are skipped until the finished reply runs the full pass.
func (e *Engine) ApplyResponsePartial(text, target string) (string, []Command) {
	return e.applyResponse(text, target, true)
}

// ResponseStream renders the approximate visible prefix of a partially
// streamed response for target. Non-boundary response rules run in rule order
// without collecting commands. Boundary-bearing rules render each complete
// begin..end span with find/replace; when a begin marker has no matching end
// yet the text from that begin marker to the end is withheld and hidden is
// true. The returned text is not trimmed; the finished reply's full pass is
// authoritative.
func (e *Engine) ResponseStream(text, target string) (visible string, hidden bool) {
	if e == nil || len(e.rules) == 0 || text == "" {
		return text, false
	}
	for _, cr := range e.applying(SectionResponse, target) {
		if !cr.hasBoundary() {
			text = cr.replace(text)
			continue
		}
		var b strings.Builder
		rest := text
		cut := false
		for {
			loc := cr.begin.FindStringIndex(rest)
			if loc == nil {
				b.WriteString(rest)
				break
			}
			b.WriteString(rest[:loc[0]])
			afterBegin := rest[loc[1]:]
			endLoc := cr.end.FindStringIndex(afterBegin)
			if endLoc == nil {
				cut = true
				hidden = true
				break
			}
			spanEnd := loc[1] + endLoc[1]
			b.WriteString(cr.replace(rest[loc[0]:spanEnd]))
			rest = rest[spanEnd:]
		}
		text = b.String()
		if cut {
			continue
		}
	}
	return text, hidden
}

// CutUnclosed drops the tail an interrupted response leaves behind an unclosed
// boundary begin, which ResponseStream withheld as hidden. A begin marker
// quoted inside a complete span of an earlier rule is not a boundary.
func (e *Engine) CutUnclosed(text, target string) string {
	if e == nil {
		return text
	}
	var closed [][2]int
	for _, cr := range e.applying(SectionResponse, target) {
		if !cr.hasBoundary() {
			continue
		}
		for offset := 0; offset < len(text); {
			loc := cr.begin.FindStringIndex(text[offset:])
			if loc == nil {
				break
			}
			start, after := offset+loc[0], offset+loc[1]
			next := after
			if endLoc := cr.end.FindStringIndex(text[after:]); endLoc != nil {
				next = after + endLoc[1]
				closed = append(closed, [2]int{start, next})
			} else if !slices.ContainsFunc(closed, func(s [2]int) bool { return start >= s[0] && start < s[1] }) {
				text = text[:start]
				break
			}
			if next <= offset {
				break
			}
			offset = next
		}
	}
	return text
}

func (e *Engine) applyResponse(text, target string, partial bool) (string, []Command) {
	if e == nil || len(e.rules) == 0 || text == "" {
		return text, nil
	}
	var commands []Command
	for _, cr := range e.applying(SectionResponse, target) {
		if partial && cr.hasBoundary() {
			continue
		}
		if cr.hasBoundary() {
			var boundaryCommands []Command
			text, boundaryCommands = cr.applyBoundaryResponse(text)
			commands = append(commands, boundaryCommands...)
			continue
		}
		if cr.rule.Command != "" {
			commands = append(commands, cr.commands(text)...)
		}
		text = cr.replace(text)
	}
	return text, commands
}

// applyBoundaryResponse restricts a boundary-bearing response rule to each
// complete begin..end captured span on the final pass, matching ResponseStream:
// Find/replace and command collection only see captured spans; text outside
// boundaries (and an unclosed begin tail) stays untouched.
func (cr compiledRule) applyBoundaryResponse(text string) (string, []Command) {
	var b strings.Builder
	var commands []Command
	rest := text
	for {
		loc := cr.begin.FindStringIndex(rest)
		if loc == nil {
			b.WriteString(rest)
			break
		}
		b.WriteString(rest[:loc[0]])
		afterBegin := rest[loc[1]:]
		endLoc := cr.end.FindStringIndex(afterBegin)
		if endLoc == nil {
			b.WriteString(rest[loc[0]:])
			break
		}
		spanEnd := loc[1] + endLoc[1]
		span := rest[loc[0]:spanEnd]
		if cr.rule.Command != "" {
			commands = append(commands, cr.commands(span)...)
		}
		b.WriteString(cr.replace(span))
		rest = rest[spanEnd:]
	}
	return b.String(), commands
}

func (cr compiledRule) hasBoundary() bool { return cr.begin != nil && cr.end != nil }

// replace applies the rule's replacement. With CaptureOnce that is the first
// match only, of each part when the rule has boundaries.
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
			Rule:  cr.label,
			Owner: cr.rule.Owner,
			Own:   cr.rule.Own,
			Text:  cr.commandText(text, match),
			Match: text[match[0]:match[1]],
		})
	}
	return out
}

// commandText fills the captures of one match into the rule's command. Inside
// an expression a capture is a value, so generated text cannot change what the
// expression or the command does.
func (cr compiledRule) commandText(text string, match []int) string {
	conditional := script.IsConditional(cr.rule.Command)
	var out []byte
	for _, piece := range script.Split(cr.rule.Command) {
		var filled strings.Builder
		index := make([]int, len(match))
		for i := 0; i < len(match); i += 2 {
			matched, captured := match[i] >= 0, ""
			if matched {
				captured = text[match[i]:match[i+1]]
			}
			index[i] = filled.Len()
			filled.WriteString(script.Fill(captured, matched, piece.Slot, conditional))
			index[i+1] = filled.Len()
		}
		out = cr.re.ExpandString(out, piece.Text, filled.String(), index)
	}
	return string(out)
}

// ResponseGate is one response rule with a stream boundary. The gate uses
// Begin/End to capture a span and Find/Replace to render the visible
// replacement; the final pass remains authoritative.
type ResponseGate struct {
	Rule        string
	Begin       *regexp.Regexp
	End         *regexp.Regexp
	Find        *regexp.Regexp
	Replace     string
	CaptureOnce bool
}

// ResponseGates returns the boundary-bearing response rules for one target, in
// rule order (nil when none).
func (e *Engine) ResponseGates(target string) []ResponseGate {
	if e == nil {
		return nil
	}
	var out []ResponseGate
	for _, cr := range e.applying(SectionResponse, target) {
		if !cr.hasBoundary() {
			continue
		}
		out = append(out, ResponseGate{
			Rule:        cr.label,
			Begin:       cr.begin,
			End:         cr.end,
			Find:        cr.re,
			Replace:     cr.rule.Replace,
			CaptureOnce: cr.rule.CaptureOnce,
		})
	}
	return out
}

// ReplaceSpan applies the gate's find/replace to a captured span. It returns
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
