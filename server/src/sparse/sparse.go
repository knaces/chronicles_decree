// Package sparse owns the one sparse-patch merge policy used by chat settings
// and profile config: copy the stored map, apply only the supplied keys, then
// remove cleared keys. A known-key set makes a patch typed (unknown values and
// clear names are rejected); a nil set is the untyped profile escape hatch,
// where new domains may appear but clear names are still checked by the
// caller's known set.
package sparse

import (
	"fmt"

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
