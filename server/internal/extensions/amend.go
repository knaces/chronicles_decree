package extensions

import (
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lore"
)

// "update" and "add" say what changed instead of the whole value.

// amendValue works out the value to store from the current one (nil = none). An
// object starts from the defaults of its fields.
func amendValue(ns *Namespace, action commands.StoreAction, current *string, given json.RawMessage) (json.RawMessage, error) {
	change, err := library.DecodeStrictJSONValue(given)
	if err != nil {
		return nil, apperr.Validation("invalid extension value", library.ErrorText(err))
	}
	var value any
	if current != nil {
		if value, err = library.DecodeStrictJSONValue([]byte(*current)); err != nil {
			return nil, apperr.Internal(err)
		}
	}
	if _, ok := change.(map[string]any); ok {
		value = ns.withDefaults(value)
	}
	if action == commands.StoreActionAdd {
		value, change = ns.amendPictures(value, change)
		if change, err = ns.boundChanges(change); err != nil {
			return nil, err
		}
		if value, err = addValue(value, change, "value"); err != nil {
			return nil, err
		}
	} else {
		value = updateValue(value, change)
	}
	out, err := json.Marshal(value)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	return out, nil
}

// updateValue replaces the given fields, at any depth, and keeps the others. A
// field given as null goes away (JSON Merge Patch).
func updateValue(value, change any) any {
	fields, ok := change.(map[string]any)
	if !ok {
		return change
	}
	object, ok := value.(map[string]any)
	if !ok {
		object = map[string]any{}
	}
	for name, next := range fields {
		if next == nil {
			delete(object, name)
		} else {
			object[name] = updateValue(object[name], next)
		}
	}
	return object
}

// addValue adds a change to a value by what the value is: a number is summed, a
// list gains items or loses the ones written with a leading "-", and an object
// passes each given field on. Without a value, a number starts at 0 and a text
// starts a list.
func addValue(value, change any, path string) (any, error) {
	if fields, ok := change.(map[string]any); ok {
		if value == nil {
			value = map[string]any{}
		}
		if object, ok := value.(map[string]any); ok {
			for name, next := range fields {
				sum, err := addValue(object[name], next, path+"."+name)
				if err != nil {
					return nil, err
				}
				object[name] = sum
			}
			return object, nil
		}
	}
	amount, numeric := signedNumber(change)
	switch value := value.(type) {
	case nil:
		if numeric {
			return amount, nil
		}
		return addItems(nil, change), nil
	case []any:
		return addItems(value, change), nil
	case json.Number:
		if numeric {
			return sumNumbers(value, amount)
		}
	}
	return nil, apperr.Validation("cannot add to the stored value",
		fmt.Sprintf("%s: only a number can be added to a number, and items to a list", path))
}

// boundChanges turns "++10" and "--10" for a field into a change of the field
// that holds its max.
func (ns *Namespace) boundChanges(change any) (any, error) {
	fields, ok := change.(map[string]any)
	if !ok {
		return change, nil
	}
	out := make(map[string]any, len(fields))
	for name, next := range fields {
		text, _ := next.(string)
		text = strings.TrimSpace(text)
		amount, numeric := json.Number(""), false
		if strings.HasPrefix(text, "++") || strings.HasPrefix(text, "--") {
			amount, numeric = signedNumber(text[1:])
		}
		if !numeric {
			out[name] = next
			continue
		}
		var held string
		if i := slices.IndexFunc(ns.Fields, func(f Field) bool { return f.Name == name }); i >= 0 {
			_ = json.Unmarshal(ns.Fields[i].Max, &held) // "" when the max is a plain number
		}
		if held == "" {
			return nil, apperr.Validation("cannot change the limit",
				fmt.Sprintf("the max of %q is not kept in a field", name))
		}
		if _, twice := fields[held]; twice {
			return nil, apperr.Validation("cannot change the limit", fmt.Sprintf("%q is changed twice", held))
		}
		out[held] = amount
	}
	return out, nil
}

// signedNumber reads a number, also as text with a sign ("+10", "- 3").
func signedNumber(change any) (json.Number, bool) {
	switch change := change.(type) {
	case json.Number:
		return change, true
	case string:
		text := strings.TrimSpace(change)
		sign := ""
		if rest, ok := strings.CutPrefix(text, "-"); ok {
			sign, text = "-", rest
		} else {
			text = strings.TrimPrefix(text, "+")
		}
		text = strings.TrimSpace(text)
		if text == "" || text[0] < '0' || text[0] > '9' || !json.Valid([]byte(text)) {
			return "", false
		}
		return json.Number(sign + text), true
	}
	return "", false
}

func sumNumbers(a, b json.Number) (any, error) {
	x, errX := a.Int64()
	y, errY := b.Int64()
	if sum := x + y; errX == nil && errY == nil && (sum > x) == (y > 0) {
		return json.Number(strconv.FormatInt(sum, 10)), nil
	}
	fx, errX := a.Float64()
	fy, errY := b.Float64()
	sum := fx + fy
	if errX != nil || errY != nil || math.IsInf(sum, 0) {
		return nil, apperr.Validation("cannot add to the stored value", "the number is too large")
	}
	// 0.1 + 0.2 is 0.3 to the person who reads it.
	if rounded := math.Round(sum*1e9) / 1e9; !math.IsInf(rounded, 0) {
		sum = rounded
	}
	return sum, nil
}

func addItems(list []any, change any) []any {
	if many, ok := change.([]any); ok {
		for _, one := range many {
			list = addItems(list, one)
		}
		return list
	}
	if list == nil {
		list = []any{}
	}
	text, ok := change.(string)
	if !ok {
		return append(list, change)
	}
	text = strings.TrimSpace(text)
	name, remove := strings.CutPrefix(text, "-")
	if !remove {
		name = strings.TrimPrefix(text, "+")
	}
	name = strings.TrimSpace(name)
	if name == "" {
		return list
	}
	name, count := splitCount(name)
	i := findItem(list, name, remove)
	if i < 0 {
		if !remove {
			list = append(list, joinCount(name, count))
		}
		return list
	}
	held, have := splitCount(list[i].(string))
	if remove {
		count = -count
	}
	if have+count < 1 {
		return slices.Delete(list, i, i+1)
	}
	list[i] = joinCount(held, have+count)
	return list
}

// Items a list holds more than once are kept as one with a count, "sword x2".
// A change can name several the same way, or as "sword (2)", "2x sword", or "2 swords". A name in
// capitals after a bare number, "7 League Boots", is left alone.
var (
	countAfter  = regexp.MustCompile(`^(.*\S)(?:\s+[xX\x{d7}](\d{1,6})|\s*\((\d{1,6})\))$`)
	countBefore = regexp.MustCompile(`^(\d{1,6})(?:\s?[xX\x{d7}]\s+(.+)|\s+(\p{Ll}.+))$`)
	plural      = regexp.MustCompile(`(ch|sh|x|z)es\b|([^s\s]{2})s\b`)
)

func splitCount(item string) (name string, count int) {
	item = strings.TrimSpace(item)
	name, digits := item, ""
	if m := countAfter.FindStringSubmatch(item); m != nil {
		name, digits = m[1], m[2]+m[3]
	} else if m := countBefore.FindStringSubmatch(item); m != nil {
		name, digits = m[2]+m[3], m[1]
	}
	if n, _ := strconv.Atoi(digits); n > 0 {
		return name, n
	}
	return item, 1
}

func joinCount(name string, count int) string {
	if count == 1 {
		return name
	}
	return fmt.Sprintf("%s x%d", name, count)
}

// findItem finds an item by name, ignoring case, spacing, and a plural s. With loose set, an
// item that nearly has the name does too when it is the only one. It is -1 when
// nothing fits.
func findItem(list []any, name string, loose bool) int {
	plain := func(s string) string {
		return plural.ReplaceAllString(strings.ToLower(strings.Join(strings.Fields(s), " ")), "$1$2")
	}
	near, hits := -1, 0
	for i, item := range list {
		text, ok := item.(string)
		if !ok {
			continue
		}
		held, _ := splitCount(text)
		if plain(held) == plain(name) {
			return i
		}
		if loose && lore.NearName(held, name) {
			near, hits = i, hits+1
		}
	}
	if hits == 1 {
		return near
	}
	return -1
}
