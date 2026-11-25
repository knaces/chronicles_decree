// Package sparse owns the sparse-patch merge policies used by chat settings
// and profile config. Two shapes share the same validation:
//
//   - Merge applies a flat patch (chat settings): supplied keys replace stored
//     values; `clear` removes keys.
//   - MergeDeep applies an object patch (profile config): a patch object merges
//     into the stored object key by key (recursively), a null deletes the key,
//     and arrays/scalars replace. `clear` accepts a top-level key or a dotted
//     leaf and wins over the value patch.
//
// A known-key set makes a patch typed (unknown values and clear names are
// rejected); a nil set is the untyped profile escape hatch, where new domains
// may appear but clear names are still checked by the caller's known set.
package sparse

import (
	"fmt"
	"strings"

	"chronicles-decree/server/src/apperr"
)

// Merge applies patch values and clear names to a copy of stored.
//
// knownValues makes the value patch typed (nil leaves profile config open);
// knownClear validates clear names (nil skips the check).
func Merge(stored, values map[string]any, clear []string, knownValues, knownClear map[string]bool) (map[string]any, error) {
	merged := make(map[string]any, len(stored)+len(values)+8)
	for key, value := range stored {
		merged[key] = value
	}
	if knownClear != nil {
		for _, key := range clear {
			if !knownClear[key] {
				return nil, fmt.Errorf("%w: unknown override key %q", apperr.ErrValidation, key)
			}
		}
	}
	if knownValues != nil {
		for key := range values {
			if !knownValues[key] {
				return nil, fmt.Errorf("%w: unknown override key %q", apperr.ErrValidation, key)
			}
		}
	}
	for key, value := range values {
		merged[key] = value
	}
	for _, key := range clear {
		delete(merged, key)
	}
	return merged, nil
}

// MergeDeep applies an object patch to a copy of stored.
//
// Objects merge recursively, a null value deletes the key, and arrays/scalars
// replace. `clear` removes a top-level key or a dotted leaf (`image.image_steps`)
// and wins over the value patch. Both the merge policy and the shape are
// data-driven: a new config domain needs no code change here, only an entry in
// the caller's known-clear set if it should be clearable.
func MergeDeep(stored, values map[string]any, clear []string, knownValues, knownClear map[string]bool) (map[string]any, error) {
	if knownValues != nil {
		for key := range values {
			if !knownValues[key] {
				return nil, fmt.Errorf("%w: unknown override key %q", apperr.ErrValidation, key)
			}
		}
	}
	if knownClear != nil {
		for _, path := range clear {
			if !validClearPath(path, knownClear) {
				return nil, fmt.Errorf("%w: unknown override key %q", apperr.ErrValidation, path)
			}
		}
	}
	merged := mergeObjects(stored, values)
	for _, path := range clear {
		deletePath(merged, path)
	}
	return merged, nil
}

// validClearPath accepts a known top-level name or a dotted path whose first
// segment is known; the leaf itself is not validated because a value that is
// absent is already inherited.
func validClearPath(path string, known map[string]bool) bool {
	name := path
	if i := strings.IndexByte(path, '.'); i >= 0 {
		name = path[:i]
	}
	return known[name]
}

// mergeObjects deep-copies base and overlays patch; nil deletes.
func mergeObjects(base, patch map[string]any) map[string]any {
	out := make(map[string]any, len(base)+len(patch))
	for key, value := range base {
		out[key] = copyValue(value)
	}
	for key, value := range patch {
		if value == nil {
			delete(out, key)
			continue
		}
		if patchMap, ok := value.(map[string]any); ok {
			if baseMap, ok := out[key].(map[string]any); ok {
				out[key] = mergeObjects(baseMap, patchMap)
				continue
			}
		}
		out[key] = copyValue(value)
	}
	return out
}

// copyValue deep-copies objects and slices so a merged config never aliases the
// caller's maps.
func copyValue(value any) any {
	switch v := value.(type) {
	case map[string]any:
		return mergeObjects(v, nil)
	case []any:
		out := make([]any, len(v))
		for i, item := range v {
			out[i] = copyValue(item)
		}
		return out
	default:
		return value
	}
}

// deletePath removes a dotted leaf (or a top-level key) from merged.
func deletePath(root map[string]any, path string) {
	parts := strings.Split(path, ".")
	current := root
	for i, part := range parts {
		if i == len(parts)-1 {
			delete(current, part)
			return
		}
		next, ok := current[part].(map[string]any)
		if !ok {
			return
		}
		current = next
	}
}
