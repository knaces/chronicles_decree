// Package config owns sparse config merge/clear mechanics, the profile-config
// aggregate (single writer of profile.profile_config), the system-config
// manager (single writer of system_config rows), and application/profile
// config resolution.
package config

import (
	"sort"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/defaults"
	vals "chronicles-decree/server/internal/values"
)

// Merge returns a deep-sparse merge of patch onto base. Objects merge
// recursively; arrays and scalars replace; a nil patch value deletes the key.
// The returned map never aliases base or patch.
func Merge(base, patch map[string]any) map[string]any {
	out := vals.CloneJSONMap(base)
	if out == nil {
		out = map[string]any{}
	}
	keys := sortedKeys(patch)
	for _, k := range keys {
		v := patch[k]
		if v == nil {
			delete(out, k)
			continue
		}
		if pm, ok := v.(map[string]any); ok {
			if bm, ok := out[k].(map[string]any); ok {
				out[k] = Merge(bm, pm)
			} else {
				out[k] = Merge(nil, pm)
			}
			continue
		}
		out[k] = vals.CloneJSONValue(v)
	}
	return out
}

// ApplyClear returns a copy of base with every dotted path in clear removed.
// Missing paths and paths crossing non-object values are ignored.
func ApplyClear(base map[string]any, clear []string) map[string]any {
	out := vals.CloneJSONMap(base)
	if out == nil {
		out = map[string]any{}
	}
	for _, raw := range clear {
		parts := strings.Split(raw, ".")
		if !validPathParts(parts) {
			continue
		}
		deleteInPlace(out, parts)
	}
	return out
}

func deleteInPlace(m map[string]any, parts []string) {
	if len(parts) == 1 {
		delete(m, parts[0])
		return
	}
	child, ok := m[parts[0]].(map[string]any)
	if !ok {
		return
	}
	deleteInPlace(child, parts[1:])
}

// ExpandPatch expands dotted keys into nested objects while preserving nil
// values as deletion markers. Conflicting prefix and leaf keys, duplicate
// paths, and empty segments fail with a validation error.
func ExpandPatch(patch map[string]any) (map[string]any, error) {
	if patch == nil {
		return map[string]any{}, nil
	}
	out := map[string]any{}
	for _, rawKey := range sortedKeys(patch) {
		if rawKey == "" {
			return nil, apperr.Validation("invalid config patch", "empty patch key")
		}
		parts := strings.Split(rawKey, ".")
		if !validPathParts(parts) {
			return nil, apperr.Validation("invalid config patch", rawKey+": empty path segment")
		}
		val := patch[rawKey]
		if nested, ok := val.(map[string]any); ok {
			expanded, err := ExpandPatch(nested)
			if err != nil {
				return nil, err
			}
			val = expanded
		} else {
			val = vals.CloneJSONValue(val)
		}
		if err := insertExpanded(out, parts, val, rawKey); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func insertExpanded(dst map[string]any, parts []string, val any, rawKey string) error {
	cur := dst
	for i := 0; i < len(parts)-1; i++ {
		seg := parts[i]
		existing, ok := cur[seg]
		if !ok {
			next := map[string]any{}
			cur[seg] = next
			cur = next
			continue
		}
		existingMap, ok := existing.(map[string]any)
		if !ok {
			return apperr.Validation("invalid config patch", rawKey+": conflicting patch key (conflicts with a leaf value)")
		}
		cur = existingMap
	}
	last := parts[len(parts)-1]
	if _, exists := cur[last]; exists {
		return apperr.Validation("invalid config patch", rawKey+": duplicate or conflicting patch key")
	}
	cur[last] = val
	return nil
}

// GetPath looks up a dotted path in nested maps.
func GetPath(m map[string]any, dotted string) (any, bool) {
	if dotted == "" {
		return nil, false
	}
	parts := strings.Split(dotted, ".")
	if !validPathParts(parts) {
		return nil, false
	}
	var cur any = m
	for _, part := range parts {
		cm, ok := cur.(map[string]any)
		if !ok {
			return nil, false
		}
		v, ok := cm[part]
		if !ok {
			return nil, false
		}
		cur = v
	}
	return cur, true
}

// SetPath returns a copy of m with v stored at the dotted path, creating
// intermediate objects as needed. Traversing through a non-object fails with a
// validation error. The copy never aliases m or v.
func SetPath(m map[string]any, dotted string, v any) (map[string]any, error) {
	parts := strings.Split(dotted, ".")
	if dotted == "" || !validPathParts(parts) {
		return nil, apperr.Validation("invalid config path", dotted)
	}
	out := vals.CloneJSONMap(m)
	if out == nil {
		out = map[string]any{}
	}
	cur := out
	for i := 0; i < len(parts)-1; i++ {
		seg := parts[i]
		existing, ok := cur[seg]
		if !ok {
			next := map[string]any{}
			cur[seg] = next
			cur = next
			continue
		}
		existingMap, ok := existing.(map[string]any)
		if !ok {
			return nil, apperr.Validation("invalid config path", dotted+": conflicts with a leaf value")
		}
		cur = existingMap
	}
	cur[parts[len(parts)-1]] = vals.CloneJSONValue(v)
	return out, nil
}

// DeletePath returns a copy of m with the dotted path removed. The boolean
// reports whether the path existed.
func DeletePath(m map[string]any, dotted string) (map[string]any, bool) {
	out := vals.CloneJSONMap(m)
	if out == nil {
		out = map[string]any{}
	}
	if dotted == "" {
		return out, false
	}
	parts := strings.Split(dotted, ".")
	if !validPathParts(parts) {
		return out, false
	}
	deleted := deleteExisting(out, parts)
	return out, deleted
}

func deleteExisting(m map[string]any, parts []string) bool {
	if len(parts) == 1 {
		if _, ok := m[parts[0]]; !ok {
			return false
		}
		delete(m, parts[0])
		return true
	}
	child, ok := m[parts[0]].(map[string]any)
	if !ok {
		return false
	}
	return deleteExisting(child, parts[1:])
}

func validPathParts(parts []string) bool {
	if len(parts) == 0 {
		return false
	}
	for _, part := range parts {
		if part == "" {
			return false
		}
	}
	return true
}

func sortedKeys[V any](m map[string]V) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// storedPathExists reports whether dotted path addresses a leaf or subtree in
// stored values.
func storedPathExists(values map[string]any, dotted string) bool {
	parts := strings.Split(dotted, ".")
	if !validPathParts(parts) {
		return false
	}
	cur := values
	for i, part := range parts {
		next, ok := cur[part]
		if !ok {
			return false
		}
		if i == len(parts)-1 {
			return true
		}
		child, ok := next.(map[string]any)
		if !ok {
			return false
		}
		cur = child
	}
	return false
}

// validateClearPaths accepts clear paths present in the schema and stale
// stored paths that exist in stored values so unknown keys remain clearable.
func validateClearPaths(schema defaults.Schema, clear []string, stored map[string]any) error {
	for _, path := range clear {
		if err := schema.ValidateClearPath(path); err == nil {
			continue
		} else if storedPathExists(stored, path) {
			continue
		} else {
			return err
		}
	}
	return nil
}
