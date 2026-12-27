package script

import (
	"bytes"
	"encoding/json"
	"maps"
	"math"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

func number(value any, where string) (float64, error) {
	switch v := value.(type) {
	case float64:
		return v, nil
	case string:
		// Text captured from a reply is a number when it reads as one.
		if n, err := strconv.ParseFloat(strings.TrimSpace(v), 64); err == nil && finite(n) {
			return n, nil
		}
	}
	return 0, fail("%s needs a number, got %s", where, describe(value))
}

func finite(n float64) bool { return !math.IsNaN(n) && !math.IsInf(n, 0) }

func describe(value any) string {
	switch v := value.(type) {
	case nil:
		return "nothing (use default(value, 0))"
	case string:
		return strconv.Quote(clip(v))
	}
	text, _ := toJSON(value)
	return clip(text)
}

func toJSON(value any) (string, error) {
	if n, ok := value.(float64); ok {
		if !finite(n) {
			return "", fail("the result is not a number")
		}
		return strconv.FormatFloat(n, 'f', -1, 64), nil
	}
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(value); err != nil {
		return "", fail("the result is not a value")
	}
	return strings.TrimSpace(b.String()), nil
}

func limited(text string) (any, error) {
	if len(text) > maxText {
		return nil, fail("a text is longer than %d bytes", maxText)
	}
	return text, nil
}

func apply(op string, left, right any) (any, error) {
	switch op {
	case "==":
		return equal(left, right), nil
	case "!=":
		return !equal(left, right), nil
	case "+":
		_, leftText := left.(string)
		_, rightText := right.(string)
		if leftText || rightText {
			a, err := Text(left)
			if err != nil {
				return nil, err
			}
			b, err := Text(right)
			if err != nil {
				return nil, err
			}
			return limited(a + b)
		}
	case "<", "<=", ">", ">=":
		a, aText := left.(string)
		b, bText := right.(string)
		if aText && bText {
			return ordered(op, strings.Compare(a, b)), nil
		}
	}
	a, err := number(left, op)
	if err != nil {
		return nil, err
	}
	b, err := number(right, op)
	if err != nil {
		return nil, err
	}
	var n float64
	switch op {
	case "+":
		n = a + b
	case "-":
		n = a - b
	case "*":
		n = a * b
	case "/", "%":
		if b == 0 {
			return nil, fail("division by zero")
		}
		if n = a / b; op == "%" {
			n = math.Mod(a, b)
		}
	default:
		switch {
		case a < b:
			return ordered(op, -1), nil
		case a > b:
			return ordered(op, 1), nil
		}
		return ordered(op, 0), nil
	}
	if !finite(n) {
		return nil, fail("the result is too large")
	}
	return n, nil
}

func ordered(op string, cmp int) bool {
	switch op {
	case "<":
		return cmp < 0
	case "<=":
		return cmp <= 0
	case ">":
		return cmp > 0
	}
	return cmp >= 0
}

// equal compares values; a number equals the text that reads as it.
func equal(a, b any) bool {
	_, aNum := a.(float64)
	_, bNum := b.(float64)
	if aNum || bNum {
		x, errA := number(a, "")
		y, errB := number(b, "")
		return errA == nil && errB == nil && x == y
	}
	return reflect.DeepEqual(a, b)
}

type function struct {
	min, max int // max -1: any
	run      func(env Env, name string, args []any) (any, error)
}

func math1(fn func(float64) float64) function {
	return function{1, 1, func(_ Env, name string, args []any) (any, error) {
		n, err := number(args[0], name+"()")
		return fn(n), err
	}}
}

func text1(fn func(string) string) function {
	return function{1, 1, func(_ Env, _ string, args []any) (any, error) {
		text, err := Text(args[0])
		if err != nil {
			return nil, err
		}
		return limited(fn(text))
	}}
}

func pick(better func(a, b float64) bool) function {
	return function{1, -1, func(_ Env, name string, args []any) (any, error) {
		best, err := number(args[0], name+"()")
		for _, arg := range args[1:] {
			if err != nil {
				return nil, err
			}
			var n float64
			if n, err = number(arg, name+"()"); better(n, best) {
				best = n
			}
		}
		return best, err
	}}
}

var functions map[string]function

func init() {
	functions = map[string]function{
		"abs":   math1(math.Abs),
		"floor": math1(math.Floor),
		"ceil":  math1(math.Ceil),
		"round": {1, 2, round},
		"min":   pick(func(a, b float64) bool { return a < b }),
		"max":   pick(func(a, b float64) bool { return a > b }),
		"clamp": {3, 3, func(_ Env, name string, args []any) (any, error) {
			var n [3]float64
			for i, arg := range args {
				var err error
				if n[i], err = number(arg, name+"()"); err != nil {
					return nil, err
				}
			}
			return math.Max(n[1], math.Min(n[2], n[0])), nil
		}},
		"number": {1, 1, func(_ Env, name string, args []any) (any, error) { return number(args[0], name+"()") }},
		"default": {2, 2, func(_ Env, _ string, args []any) (any, error) {
			if args[0] == nil || args[0] == "" {
				return args[1], nil
			}
			return args[0], nil
		}},
		"lower": text1(strings.ToLower),
		"upper": text1(strings.ToUpper),
		"trim":  text1(strings.TrimSpace),
		"json": {1, 1, func(_ Env, _ string, args []any) (any, error) {
			text, err := toJSON(args[0])
			if err != nil {
				return nil, err
			}
			return limited(text)
		}},
		"len":      {1, 1, length},
		"contains": {2, 2, contains},
		"with":     {3, -1, with},
		"random":   {2, 2, random},
		"roll":     {1, 1, roll},
		"pictures": {1, 1, pictures},
		"picture":  {1, 2, picture},
		"tags":     {0, 2, tags},
		"join":     {1, 2, join},
	}
}

func round(_ Env, name string, args []any) (any, error) {
	n, err := number(args[0], name+"()")
	if err != nil || len(args) == 1 {
		return math.Round(n), err
	}
	digits, err := number(args[1], name+"()")
	if err != nil || digits < 0 || digits > 6 {
		return nil, fail("round() keeps 0 to 6 digits")
	}
	scale := math.Pow(10, math.Trunc(digits))
	if scaled := n * scale; finite(scaled) {
		return math.Round(scaled) / scale, nil
	}
	return n, nil
}

func length(_ Env, _ string, args []any) (any, error) {
	switch v := args[0].(type) {
	case nil:
		return 0.0, nil
	case string:
		return float64(utf8.RuneCountInString(v)), nil
	case []any:
		return float64(len(v)), nil
	case map[string]any:
		return float64(len(v)), nil
	}
	return nil, fail("len() needs a text, list, or object")
}

// contains looks for a part of a text (ignoring case), an item of a list, or a
// field of an object.
func contains(_ Env, _ string, args []any) (any, error) {
	switch v := args[0].(type) {
	case nil:
		return false, nil
	case []any:
		for _, item := range v {
			if equal(item, args[1]) {
				return true, nil
			}
		}
		return false, nil
	}
	part, err := Text(args[1])
	if err != nil {
		return nil, err
	}
	if object, ok := args[0].(map[string]any); ok {
		_, found := object[part]
		return found, nil
	}
	text, err := Text(args[0])
	return strings.Contains(strings.ToLower(text), strings.ToLower(part)), err
}

// with returns a copy of an object with fields replaced: with(object, name,
// value, ...). A missing object starts empty.
func with(_ Env, _ string, args []any) (any, error) {
	object, ok := args[0].(map[string]any)
	if (!ok && args[0] != nil) || len(args)%2 == 0 {
		return nil, fail("with() needs an object, then names and values")
	}
	out := map[string]any{}
	maps.Copy(out, object)
	for i := 1; i < len(args); i += 2 {
		name, err := Text(args[i])
		if err != nil {
			return nil, err
		}
		out[name] = args[i+1]
	}
	return out, nil
}

const maxRandom = 1_000_000

func random(env Env, name string, args []any) (any, error) {
	low, err := number(args[0], name+"()")
	if err != nil {
		return nil, err
	}
	high, err := number(args[1], name+"()")
	if err != nil {
		return nil, err
	}
	low, high = math.Ceil(low), math.Floor(high)
	if high < low || high-low >= maxRandom || env.Rand == nil {
		return nil, fail("random(from, to) needs a range of up to %d whole numbers", maxRandom)
	}
	return low + float64(env.Rand(int(high-low)+1)), nil
}

// pictures lists the ids of the pictures that fit: tags with commas between
// them, or a list of tags. Nothing to look for finds nothing.
func pictures(env Env, name string, args []any) (any, error) {
	if env.Pictures == nil {
		return nil, fail("%s() does not work here", name)
	}
	search, err := joined(args[0], ",")
	if err != nil {
		return nil, err
	}
	return listed(env.Pictures(search))
}

// tags lists the tags of the pictures that fit, or of all of them.
func tags(env Env, name string, args []any) (any, error) {
	if env.Tags == nil {
		return nil, fail("%s() does not work here", name)
	}
	var texts [2]string
	for i, arg := range args {
		var err error
		if texts[i], err = joined(arg, ","); err != nil {
			return nil, err
		}
	}
	return listed(env.Tags(texts[0], texts[1]))
}

func listed(texts []string, err error) (any, error) {
	if err != nil {
		return nil, err
	}
	out := make([]any, len(texts))
	for i, text := range texts {
		out[i] = text
	}
	return out, nil
}

// join writes a list as one text, with ", " or another text between the items.
func join(_ Env, _ string, args []any) (any, error) {
	between := ", "
	if len(args) == 2 {
		var err error
		if between, err = Text(args[1]); err != nil {
			return nil, err
		}
	}
	text, err := joined(args[0], between)
	if err != nil {
		return nil, err
	}
	return limited(text)
}

func joined(value any, between string) (string, error) {
	items, ok := value.([]any)
	if !ok {
		items = []any{value}
	}
	texts := make([]string, len(items))
	size := 0
	for i, item := range items {
		if item == nil {
			continue
		}
		var err error
		if texts[i], err = Text(item); err != nil {
			return "", err
		}
		if size += len(texts[i]) + len(between); size > 2*maxText {
			return "", fail("a text is longer than %d bytes", maxText)
		}
	}
	return strings.Join(texts, between), nil
}

// picture is one of the pictures that fit: the first, a random one, or the one
// at a position, counted from 0 as in a list. It is null when there is none.
func picture(env Env, name string, args []any) (any, error) {
	found, err := pictures(env, name, args[:1])
	if err != nil {
		return nil, err
	}
	list, at := found.([]any), 0.0
	if len(args) == 2 && args[1] != "first" {
		if args[1] == "random" && env.Rand != nil {
			if len(list) > 0 {
				at = float64(env.Rand(len(list)))
			}
		} else if at, err = number(args[1], name+"()"); err != nil {
			return nil, fail(`picture() takes "first", "random", or a position from 0`)
		}
	}
	if at < 0 || at >= float64(len(list)) || at != math.Trunc(at) {
		return nil, nil
	}
	return list[int(at)], nil
}

var dice = regexp.MustCompile(`^(\d{0,3})[dD](\d{1,4})\s*([+-]\s*\d{1,6})?$`)

func roll(env Env, _ string, args []any) (any, error) {
	text, _ := args[0].(string)
	m := dice.FindStringSubmatch(strings.TrimSpace(text))
	if m == nil || env.Rand == nil {
		return nil, fail(`roll() needs dice such as "2d6+1"`)
	}
	count, _ := strconv.Atoi(m[1])
	if m[1] == "" {
		count = 1
	}
	sides, _ := strconv.Atoi(m[2])
	if count < 1 || count > 100 || sides < 1 {
		return nil, fail("roll() takes 1 to 100 dice")
	}
	total, _ := strconv.Atoi(strings.ReplaceAll(m[3], " ", ""))
	for range count {
		total += env.Rand(sides) + 1
	}
	return float64(total), nil
}
