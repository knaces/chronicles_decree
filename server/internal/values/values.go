// Package values holds stdlib-only clone, conversion, and reference
// normalization helpers shared by server packages. It imports no application
// packages so it can sit at the bottom of the dependency graph.
package values

import (
	"encoding/json"
	"math"
	"strings"
)

// CloneSlice returns a shallow copy of in. A nil input stays nil.
func CloneSlice[T any](in []T) []T {
	if in == nil {
		return nil
	}
	out := make([]T, len(in))
	copy(out, in)
	return out
}

// CloneSliceNonNil returns a shallow copy of in. A nil input becomes an empty
// non-nil slice.
func CloneSliceNonNil[T any](in []T) []T {
	out := make([]T, len(in))
	copy(out, in)
	return out
}

// CloneMap returns a shallow copy of in. A nil input stays nil.
func CloneMap[K comparable, V any](in map[K]V) map[K]V {
	if in == nil {
		return nil
	}
	out := make(map[K]V, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}

// CloneMapNonNil returns a shallow copy of in. A nil input becomes an empty
// non-nil map.
func CloneMapNonNil[K comparable, V any](in map[K]V) map[K]V {
	out := make(map[K]V, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}

// CloneJSONMap returns a deep copy of a decoded JSON object (nested
// map[string]any and []any values are cloned recursively; scalars are copied
// shallowly). A nil input stays nil.
func CloneJSONMap(in map[string]any) map[string]any {
	if in == nil {
		return nil
	}
	out := make(map[string]any, len(in))
	for k, v := range in {
		out[k] = CloneJSONValue(v)
	}
	return out
}

// CloneJSONMapNonNil returns a deep copy of a decoded JSON object. A nil input
// becomes an empty non-nil map.
func CloneJSONMapNonNil(in map[string]any) map[string]any {
	out := make(map[string]any, len(in))
	for k, v := range in {
		out[k] = CloneJSONValue(v)
	}
	return out
}

// CloneJSONValue returns a deep copy of a decoded JSON value: nested
// map[string]any and []any values are cloned recursively and scalars are
// returned as-is. A []any input is always copied into a fresh slice.
func CloneJSONValue(v any) any {
	switch x := v.(type) {
	case map[string]any:
		return CloneJSONMap(x)
	case []any:
		out := make([]any, len(x))
		for i, item := range x {
			out[i] = CloneJSONValue(item)
		}
		return out
	default:
		return v
	}
}

// IntValue converts any accepted integer-like Go value into an int. It accepts
// signed/unsigned integers within int range, whole-valued float32/float64
// within int64/int range, and json.Number (integer or whole-valued float).
// Fractional floats, NaN/Inf, overflowing values, and all other types return
// (0, false).
func IntValue(v any) (int, bool) {
	switch n := v.(type) {
	case int:
		return n, true
	case int8:
		return int(n), true
	case int16:
		return int(n), true
	case int32:
		return int(n), true
	case int64:
		return int64ToInt(n)
	case uint:
		return uint64ToInt(uint64(n))
	case uint8:
		return int(n), true
	case uint16:
		return int(n), true
	case uint32:
		return uint64ToInt(uint64(n))
	case uint64:
		return uint64ToInt(n)
	case float32:
		return float64ToInt(float64(n))
	case float64:
		return float64ToInt(n)
	case json.Number:
		if i, err := n.Int64(); err == nil {
			return int64ToInt(i)
		}
		if f, err := n.Float64(); err == nil {
			return float64ToInt(f)
		}
		return 0, false
	default:
		return 0, false
	}
}

// FloatValue converts a Go number as JSON decoding yields it into a finite
// float64. NaN, Inf and all other types return (0, false).
func FloatValue(v any) (float64, bool) {
	var f float64
	switch n := v.(type) {
	case float64:
		f = n
	case float32:
		f = float64(n)
	case json.Number:
		var err error
		if f, err = n.Float64(); err != nil {
			return 0, false
		}
	default:
		i, ok := IntValue(v)
		return float64(i), ok
	}
	return f, !math.IsNaN(f) && !math.IsInf(f, 0)
}

func int64ToInt(n int64) (int, bool) {
	if int64(int(n)) != n {
		return 0, false
	}
	return int(n), true
}

func uint64ToInt(n uint64) (int, bool) {
	if n > uint64(^uint(0)>>1) {
		return 0, false
	}
	return int(n), true
}

func float64ToInt(n float64) (int, bool) {
	if math.IsNaN(n) || math.IsInf(n, 0) || n != math.Trunc(n) {
		return 0, false
	}
	if n < -1<<63 || n >= 1<<63 {
		return 0, false
	}
	i := int64(n)
	if float64(i) != n {
		return 0, false
	}
	return int64ToInt(i)
}

// StringSliceValue converts a string slice, []string, or []any value into a
// fresh []string. It is strict: a []any containing any non-string returns nil.
// A valid (possibly empty) input returns a non-nil slice; nil or any other
// type returns nil so callers can distinguish valid empty from invalid.
func StringSliceValue(v any) []string {
	switch s := v.(type) {
	case []string:
		return append([]string{}, s...)
	case []any:
		out := make([]string, 0, len(s))
		for _, raw := range s {
			str, ok := raw.(string)
			if !ok {
				return nil
			}
			out = append(out, str)
		}
		return out
	default:
		return nil
	}
}

// NormalizeRefs trims each reference, drops blanks and duplicates, and keeps
// first-seen order. The result is always non-nil.
func NormalizeRefs(raw []string) []string {
	out := make([]string, 0, len(raw))
	seen := make(map[string]bool, len(raw))
	for _, item := range raw {
		ref := strings.TrimSpace(item)
		if ref == "" || seen[ref] {
			continue
		}
		seen[ref] = true
		out = append(out, ref)
	}
	return out
}

// MergeRefs concatenates primary and extra and returns their trimmed,
// de-duplicated references in first-seen order (primary entries win). The
// result is always non-nil.
func MergeRefs(primary, extra []string) []string {
	out := make([]string, 0, len(primary)+len(extra))
	seen := make(map[string]bool, len(primary)+len(extra))
	for _, list := range [][]string{primary, extra} {
		for _, item := range list {
			ref := strings.TrimSpace(item)
			if ref == "" || seen[ref] {
				continue
			}
			seen[ref] = true
			out = append(out, ref)
		}
	}
	return out
}
