package script

import (
	"math"
	"regexp"
	"strconv"
	"strings"
)

// Expressions sit in a command text in two places: "{{= expression }}" stands
// for its result, and "/if condition :: /command [:: /command]" starts with
// one. "/command ;; /command" runs both in order.
const (
	Open      = "{{="
	Close     = "}}"
	Separator = "::"
	Chain     = ";;"
)

const maxExpanded = 1 << 20

// Expand replaces every {{= expression }} in text with its result. Results are
// not looked at again.
func Expand(text string, env Env) (string, error) {
	var b strings.Builder
	for {
		before, rest, found := strings.Cut(text, Open)
		b.WriteString(before)
		if !found {
			return b.String(), nil
		}
		value, after, err := EvalPrefix(rest, Close, env)
		if err != nil {
			return "", err
		}
		result, err := Text(value)
		if err != nil {
			return "", err
		}
		b.WriteString(result)
		if b.Len() > maxExpanded {
			return "", fail("the command grows longer than %d bytes", maxExpanded)
		}
		text = after
	}
}

var (
	// A separator stands between spaces and before a "/", and outside of
	// expressions; "::" and ";;" elsewhere are plain text.
	separator = regexp.MustCompile(`(?:^|\s)(::|;;)\s+/`)
	ifPrefix  = regexp.MustCompile(`(?i)^\s*/if\s`)
	ifCommand = regexp.MustCompile(`(?i)(?:^|\s)/if\s`)
)

// Next cuts the first command off a chain. An /if takes the whole rest, so a
// chain after its condition belongs to the branch it stands in.
func Next(text string) (first, rest string) {
	if ifPrefix.MatchString(text) {
		return text, ""
	}
	first, rest = cut(text, SlotNext)
	return first, strings.TrimSpace(rest)
}

func cut(text string, at Slot) (before, after string) {
	size := 0
	for _, piece := range Split(text) {
		if piece.Slot == at {
			return text[:size], text[size+len(piece.Text):]
		}
		size += len(piece.Text)
	}
	return text, ""
}

// Choose evaluates the condition of "condition :: yes [:: no]" and returns the
// chosen command text, empty when there is none.
func Choose(text string, env Env) (string, error) {
	value, rest, err := EvalPrefix(text, Separator, env)
	if err != nil {
		return "", err
	}
	yes, no := cut(rest, SlotElse)
	yes = strings.TrimSpace(yes)
	if !strings.HasPrefix(yes, "/") {
		return "", fail("a command starting with / is expected after %q", Separator)
	}
	if Truthy(value) {
		return yes, nil
	}
	return strings.TrimSpace(no), nil
}

// Slot is where a piece of a command template stands.
type Slot int

const (
	SlotPlain  Slot = iota // command text
	SlotValue              // inside an expression
	SlotQuoted             // inside a quoted text of an expression
	SlotElse               // "::" before a command
	SlotNext               // ";;" before a command
)

// Piece is one part of a command template.
type Piece struct {
	Text string
	Slot Slot
}

// Split cuts a command template into pieces, so that captured text can be
// filled in as a value and never as part of an expression.
func Split(template string) []Piece {
	var out []Piece
	add := func(text string, slot Slot) {
		if text != "" {
			out = append(out, Piece{text, slot})
		}
	}
	expression := func(text, end string) string {
		start, quote := 0, byte(0)
		for i := 0; i < len(text); i++ {
			switch c := text[i]; {
			case quote != 0 && c == '\\':
				i++
			case quote != 0 && c == quote:
				add(text[start:i], SlotQuoted)
				start, quote = i, 0
			case quote == 0 && (c == '"' || c == '\''):
				add(text[start:i+1], SlotValue)
				start, quote = i+1, c
			case quote == 0 && strings.HasPrefix(text[i:], end):
				add(text[start:i], SlotValue)
				return text[i:]
			}
		}
		if start < len(text) {
			slot := SlotValue
			if quote != 0 {
				slot = SlotQuoted
			}
			add(text[start:], slot)
		}
		return ""
	}
	for start := true; template != ""; {
		if loc := ifPrefix.FindStringIndex(template); start && loc != nil {
			add(template[:loc[1]], SlotPlain)
			template = expression(template[loc[1]:], Separator)
			if after, ok := strings.CutPrefix(template, Separator); ok {
				add(Separator, SlotPlain)
				template = after
			}
			continue // the command after the condition may be another /if
		}
		start = false
		open := strings.Index(template, Open)
		if loc := separator.FindStringSubmatchIndex(template); loc != nil && (open < 0 || loc[0] < open) {
			add(template[:loc[0]], SlotPlain)
			slot := SlotElse
			if template[loc[2]:loc[3]] == Chain {
				slot = SlotNext
			}
			add(template[loc[0]:loc[1]-1], slot)
			template, start = template[loc[1]-1:], true
			continue
		}
		if open < 0 {
			add(template, SlotPlain)
			break
		}
		add(template[:open+len(Open)], SlotPlain)
		template = expression(template[open+len(Open):], Close)
	}
	return out
}

// apart puts a space between two marks that would read as a separator. The
// second pass takes the pairs that overlap one of the first, as in ";;;".
func apart(text, pair string) string {
	spaced := pair[:1] + " " + pair[1:]
	return strings.ReplaceAll(strings.ReplaceAll(text, pair, spaced), pair, spaced)
}

// Fill renders captured text for a slot. In an expression it is a number when
// it reads as one, else a quoted text; a group that matched nothing is null.
// In command text it cannot start an expression, another command or, in a
// template with an /if, a branch.
func Fill(captured string, matched bool, slot Slot, conditional bool) string {
	switch slot {
	case SlotValue:
		if !matched {
			return "null"
		}
		if n, err := strconv.ParseFloat(strings.TrimSpace(captured), 64); err == nil && finite(n) && math.Abs(n) < 1e15 {
			text := strconv.FormatFloat(n, 'f', -1, 64)
			if n < 0 {
				return "(" + text + ")"
			}
			return text
		}
		return `"` + escape(captured) + `"`
	case SlotQuoted:
		return escape(captured)
	}
	captured = apart(strings.ReplaceAll(captured, Open, "{ {="), Chain)
	if conditional {
		captured = apart(captured, Separator)
	}
	return captured
}

func escape(text string) string {
	return strings.NewReplacer(`\`, `\\`, `"`, `\"`, `'`, `\'`, "\n", `\n`).Replace(text)
}

// IsConditional reports whether a command template has an /if command.
func IsConditional(template string) bool { return ifCommand.MatchString(template) }
