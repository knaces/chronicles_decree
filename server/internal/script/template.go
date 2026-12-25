package script

import (
	"math"
	"regexp"
	"strconv"
	"strings"
)

// Expressions sit in a command text in two places: "{{= expression }}" stands
// for its result, and "/if condition :: /command [:: /command]" starts with
// one.
const (
	Open      = "{{="
	Close     = "}}"
	Separator = "::"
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

var branch = regexp.MustCompile(`\s::\s+/`)

// Choose evaluates the condition of "condition :: yes [:: no]" and returns the
// chosen command text, empty when there is none. A separator between commands
// stands between spaces, before a "/", and outside of expressions, so "::" elsewhere is plain text.
func Choose(text string, env Env) (string, error) {
	value, rest, err := EvalPrefix(text, Separator, env)
	if err != nil {
		return "", err
	}
	yes, no := rest, ""
	at := 0
	for _, piece := range Split(rest) {
		if piece.Slot == SlotPlain {
			if loc := branch.FindStringIndex(piece.Text); loc != nil {
				yes, no = rest[:at+loc[0]], rest[at+loc[1]-1:]
				break
			}
		}
		at += len(piece.Text)
	}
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
)

// Piece is one part of a command template.
type Piece struct {
	Text string
	Slot Slot
}

var ifPrefix = regexp.MustCompile(`(?i)^\s*/if\s`)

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
	if loc := ifPrefix.FindStringIndex(template); loc != nil {
		add(template[:loc[1]], SlotPlain)
		template = expression(template[loc[1]:], Separator)
	}
	for template != "" {
		before, rest, found := strings.Cut(template, Open)
		if !found {
			add(before, SlotPlain)
			break
		}
		add(before+Open, SlotPlain)
		template = expression(rest, Close)
	}
	return out
}

var inert = strings.NewReplacer(Open, "{ {=", Separator, ": :")

// Fill renders captured text for a slot. In an expression it is a number when
// it reads as one, else a quoted text; a group that matched nothing is null.
// In command text it cannot start an expression or, after /if, a branch.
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
	if conditional {
		return inert.Replace(captured)
	}
	return strings.ReplaceAll(captured, Open, "{ {=")
}

func escape(text string) string {
	return strings.NewReplacer(`\`, `\\`, `"`, `\"`, `'`, `\'`, "\n", `\n`).Replace(text)
}

// IsConditional reports whether a command template is an /if command.
func IsConditional(template string) bool { return ifPrefix.MatchString(template) }
