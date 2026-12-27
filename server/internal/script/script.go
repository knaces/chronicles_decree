// Package script evaluates the small expressions that commands may contain:
// arithmetic, comparison, logic, and a fixed set of functions over values the
// caller looks up. It is safe for text from imported cards: an expression has
// no loops, no assignment, no definitions, and no way to reach anything but
// Env, and its cost is bounded by its length.
package script

import (
	"fmt"
	"math"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"chronicles-decree/server/internal/apperr"
)

const (
	maxSource = 4096      // bytes of one expression
	maxDepth  = 64        // nesting
	maxText   = 64 * 1024 // bytes of one text value
)

// Env is what an expression can read. Values are JSON values: nil, bool,
// float64, string, []any, map[string]any.
type Env struct {
	// Lookup resolves the first name of a path; false makes it null.
	Lookup func(name string) (any, bool, error)
	// Rand returns a whole number from 0 up to n (excluded).
	Rand func(n int) int
	// Pictures lists the ids of the gallery pictures that fit a search. Nil
	// where a picture cannot be searched for.
	Pictures func(search string) ([]string, error)
	// Tags lists the tags of those pictures, of one kind when it is given.
	Tags func(search, kind string) ([]string, error)
}

// Eval evaluates all of src.
func Eval(src string, env Env) (any, error) {
	value, rest, err := EvalPrefix(src, "", env)
	if err == nil && strings.TrimSpace(rest) != "" {
		err = fail("unexpected %q", clip(rest))
	}
	return value, err
}

// EvalPrefix evaluates the expression at the start of src up to the end
// marker outside of quotes, and returns the text after the marker. An empty
// marker reads as far as the expression goes.
func EvalPrefix(src, end string, env Env) (any, string, error) {
	return (&parser{src: src, env: env, run: true}).prefix(end)
}

func (p *parser) prefix(end string) (any, string, error) {
	value, err := p.expression(0)
	if err != nil {
		return nil, "", err
	}
	if p.pos > maxSource {
		return nil, "", fail("longer than %d bytes", maxSource)
	}
	p.space()
	if !strings.HasPrefix(p.src[p.pos:], end) {
		if p.pos == len(p.src) {
			return nil, "", fail("%q is missing after the expression", end)
		}
		return nil, "", fail("unexpected %q", clip(p.src[p.pos:]))
	}
	return value, p.src[p.pos+len(end):], nil
}

// Skip checks the expression at the start of src without running it, and returns
// the text after the end marker.
func Skip(src, end string) (string, error) {
	_, rest, err := (&parser{src: src}).prefix(end)
	return rest, err
}

// Truthy is the condition rule: null, false, 0, and empty text, lists, and
// objects are false.
func Truthy(value any) bool {
	switch v := value.(type) {
	case nil:
		return false
	case bool:
		return v
	case float64:
		return v != 0
	case string:
		return v != ""
	case []any:
		return len(v) > 0
	case map[string]any:
		return len(v) > 0
	}
	return true
}

// Text formats a value for use inside a command: text as it is, whole numbers
// without a fraction, anything else as JSON.
func Text(value any) (string, error) {
	if text, ok := value.(string); ok {
		return text, nil
	}
	return toJSON(value)
}

func fail(format string, args ...any) error {
	return apperr.Validation("invalid expression", fmt.Sprintf(format, args...))
}

func clip(text string) string {
	runes := []rune(strings.TrimSpace(text))
	if len(runes) > 20 {
		return string(runes[:20]) + "..."
	}
	return string(runes)
}

// parser evaluates while it reads. run is false inside a branch that is not
// taken: the text is still checked, but nothing is looked up or computed.
type parser struct {
	src string
	pos int
	env Env
	run bool
}

func (p *parser) space() {
	for p.pos < len(p.src) {
		r, size := utf8.DecodeRuneInString(p.src[p.pos:])
		if !unicode.IsSpace(r) {
			return
		}
		p.pos += size
	}
}

// accept consumes the first of ops that comes next.
func (p *parser) accept(ops ...string) string {
	p.space()
	for _, op := range ops {
		if strings.HasPrefix(p.src[p.pos:], op) {
			p.pos += len(op)
			return op
		}
	}
	return ""
}

func (p *parser) expect(op string) error {
	if p.accept(op) == "" {
		return fail("%q expected before %q", op, clip(p.src[p.pos:]))
	}
	return nil
}

// skipped parses with evaluation switched off unless take is set.
func (p *parser) skipped(take bool, parse func() (any, error)) (any, error) {
	run := p.run
	p.run = run && take
	value, err := parse()
	p.run = run
	return value, err
}

func (p *parser) expression(depth int) (any, error) {
	if depth > maxDepth {
		return nil, fail("nested too deeply")
	}
	if p.pos > maxSource {
		return nil, fail("longer than %d bytes", maxSource)
	}
	cond, err := p.binary(0, depth)
	if err != nil {
		return nil, err
	}
	if p.accept("?") == "" {
		return cond, nil
	}
	yes, err := p.skipped(Truthy(cond), func() (any, error) { return p.expression(depth + 1) })
	if err != nil {
		return nil, err
	}
	if err := p.expect(":"); err != nil {
		return nil, err
	}
	no, err := p.skipped(!Truthy(cond), func() (any, error) { return p.expression(depth + 1) })
	if err != nil {
		return nil, err
	}
	if Truthy(cond) {
		return yes, nil
	}
	return no, nil
}

// levels are the binary operators from loose to tight.
var levels = [][]string{{"||"}, {"&&"}, {"==", "!="}, {"<=", ">=", "<", ">"}, {"+", "-"}, {"*", "/", "%"}}

func (p *parser) binary(level, depth int) (any, error) {
	if level == len(levels) {
		return p.unary(depth)
	}
	left, err := p.binary(level+1, depth)
	if err != nil {
		return nil, err
	}
	for {
		op := p.accept(levels[level]...)
		if op == "" {
			return left, nil
		}
		if p.pos > maxSource {
			return nil, fail("longer than %d bytes", maxSource)
		}
		take := true
		switch op {
		case "&&":
			take = Truthy(left)
		case "||":
			take = !Truthy(left)
		}
		right, err := p.skipped(take, func() (any, error) { return p.binary(level+1, depth) })
		if err != nil {
			return nil, err
		}
		if !p.run {
			continue
		}
		if op == "&&" || op == "||" {
			if take {
				left = Truthy(right)
			} else {
				left = op == "||"
			}
			continue
		}
		if left, err = apply(op, left, right); err != nil {
			return nil, err
		}
	}
}

func (p *parser) unary(depth int) (any, error) {
	if depth > maxDepth {
		return nil, fail("nested too deeply")
	}
	p.space()
	if strings.HasPrefix(p.src[p.pos:], "!=") {
		return nil, fail("unexpected %q", "!=")
	}
	switch p.accept("!", "-") {
	case "!":
		value, err := p.unary(depth + 1)
		return !Truthy(value), err
	case "-":
		value, err := p.unary(depth + 1)
		if err != nil || !p.run {
			return nil, err
		}
		n, err := number(value, "-")
		return -n, err
	}
	return p.postfix(depth)
}

func (p *parser) postfix(depth int) (any, error) {
	value, err := p.primary(depth)
	if err != nil {
		return nil, err
	}
	for {
		var key any
		switch p.accept(".", "[") {
		case "":
			return value, nil
		case ".":
			name := p.name()
			if name == "" {
				return nil, fail("a name is expected after %q", ".")
			}
			key = name
		case "[":
			if key, err = p.expression(depth + 1); err != nil {
				return nil, err
			}
			if err := p.expect("]"); err != nil {
				return nil, err
			}
		}
		if p.run {
			value = member(value, key)
		}
	}
}

// member reads a field or a list item; anything missing is null.
func member(value, key any) any {
	switch v := value.(type) {
	case map[string]any:
		if name, err := Text(key); err == nil {
			return v[name]
		}
	case []any:
		if n, ok := key.(float64); ok && n == math.Trunc(n) && n >= 0 && n < float64(len(v)) {
			return v[int(n)]
		}
	}
	return nil
}

func (p *parser) name() string {
	p.space()
	start := p.pos
	for p.pos < len(p.src) {
		r, size := utf8.DecodeRuneInString(p.src[p.pos:])
		if r != '_' && !unicode.IsLetter(r) && (!unicode.IsNumber(r) || p.pos == start && !p.afterDot()) {
			break
		}
		p.pos += size
	}
	return p.src[start:p.pos]
}

// afterDot allows a.1 and a.2nd: record names may start with a digit.
func (p *parser) afterDot() bool { return p.pos > 0 && p.src[p.pos-1] == '.' }

func (p *parser) primary(depth int) (any, error) {
	p.space()
	if p.pos >= len(p.src) {
		return nil, fail("the expression ends too early")
	}
	c := p.src[p.pos]
	switch {
	case c == '(':
		p.pos++
		value, err := p.expression(depth + 1)
		if err != nil {
			return nil, err
		}
		return value, p.expect(")")
	case c == '"' || c == '\'':
		return p.text(c)
	case c >= '0' && c <= '9':
		start := p.pos
		for p.pos < len(p.src) && (p.src[p.pos] >= '0' && p.src[p.pos] <= '9' || p.src[p.pos] == '.') {
			p.pos++
		}
		n, err := strconv.ParseFloat(p.src[start:p.pos], 64)
		if err != nil {
			return nil, fail("%q is not a number", clip(p.src[start:p.pos]))
		}
		return n, nil
	}
	name := p.name()
	switch name {
	case "":
		return nil, fail("unexpected %q", clip(p.src[p.pos:]))
	case "true":
		return true, nil
	case "false":
		return false, nil
	case "null":
		return nil, nil
	}
	if p.accept("(") != "" {
		return p.call(name, depth)
	}
	if !p.run || p.env.Lookup == nil {
		return nil, nil
	}
	value, _, err := p.env.Lookup(name)
	return value, err
}

func (p *parser) text(quote byte) (any, error) {
	var b strings.Builder
	for p.pos++; p.pos < len(p.src); p.pos++ {
		switch c := p.src[p.pos]; {
		case c == quote:
			p.pos++
			return b.String(), nil
		case c == '\\' && p.pos+1 < len(p.src):
			p.pos++
			if p.src[p.pos] == 'n' {
				b.WriteByte('\n')
			} else {
				b.WriteByte(p.src[p.pos])
			}
		default:
			b.WriteByte(c)
		}
	}
	return nil, fail("a text is not closed")
}

func (p *parser) call(name string, depth int) (any, error) {
	fn, ok := functions[name]
	if !ok {
		return nil, fail("unknown function %q", name)
	}
	var args []any
	if p.accept(")") == "" {
		for {
			arg, err := p.expression(depth + 1)
			if err != nil {
				return nil, err
			}
			args = append(args, arg)
			if p.accept(",") == "" {
				break
			}
		}
		if err := p.expect(")"); err != nil {
			return nil, err
		}
	}
	if len(args) < fn.min || (fn.max >= 0 && len(args) > fn.max) {
		return nil, fail("wrong number of values for %s()", name)
	}
	if !p.run {
		return nil, nil
	}
	return fn.run(p.env, name, args)
}
