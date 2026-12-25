// Package promptscope owns the generation-surface vocabulary shared by
// universe cards, scenarios, promptbook entries, lore entries, Scroll
// payloads, and chat reaction builders.
//
// Contract:
//   - Exactly three surfaces: user, party, universe.
//   - Empty or omitted scope means every surface; it never means hidden.
//   - Normalize rejects an explicit unknown value and emits canonical order.
//   - Nothing else defines the surface list or its order.
package promptscope

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	"chronicles-decree/server/internal/apperr"
)

// Scope IDs name the default Scroll scopes shared by scroll defaults, space
// previews, and party stage planning.
const (
	ScopeMain               = "main"
	ScopeImage              = "image"
	ScopeDraft              = "draft"
	ScopePartyGroup         = "party:group"
	ScopeUniverseUser       = "universe:user"
	ScopeUniversePartyGroup = "universe:party:group"
)

// Stage IDs name prompt stage slots shared by chat operations and party
// planning.
const (
	StageMain       = "main"
	StagePartyGroup = "party:group"
)

// PartyScope returns the scope ID for one party member.
func PartyScope(memberID string) string {
	return "party:" + strings.TrimSpace(memberID)
}

// UniversePartyScope returns the universe reaction scope ID for one party
// member.
func UniversePartyScope(memberID string) string {
	return "universe:party:" + strings.TrimSpace(memberID)
}

// StageParty returns the stage name for one party member.
func StageParty(memberID string) string {
	return "party:" + strings.TrimSpace(memberID)
}

// StageUniverse returns the stage name for one universe follow-up slot; n is
// clamped to at least 1.
func StageUniverse(n int) string {
	if n <= 0 {
		n = 1
	}
	return "universe:" + strconv.Itoa(n)
}

// Surface is one generation audience: the reply the prompt produces.
type Surface string

const (
	// User is the main scene reply to the user.
	User Surface = "user"
	// Party is party generation (piggyback or short).
	Party Surface = "party"
	// Universe is a universe reaction to one party member or a group.
	Universe Surface = "universe"
)

// Set is an ordered surface selection. An empty set means every surface.
type Set []Surface

// surfaces is the one canonical order.
var surfaces = [...]Surface{User, Party, Universe}

// All returns every surface in canonical order.
func All() Set {
	out := make(Set, len(surfaces))
	copy(out, surfaces[:])
	return out
}

// Normalize validates and canonicalizes a surface set. Empty means every
// surface; duplicates collapse; an explicit unknown value is an error.
func Normalize(raw []Surface) (Set, error) {
	seen := make(map[Surface]bool, len(raw))
	for _, item := range raw {
		value := Surface(strings.ToLower(strings.TrimSpace(string(item))))
		switch value {
		case "":
			continue
		case User, Party, Universe:
			seen[value] = true
		default:
			return nil, apperr.Validation(
				"invalid prompt scope",
				fmt.Sprintf("prompt scope %q must be user|party|universe", item),
			)
		}
	}
	if len(seen) == 0 {
		return All(), nil
	}
	out := make(Set, 0, len(seen))
	for _, surface := range surfaces {
		if seen[surface] {
			out = append(out, surface)
		}
	}
	return out, nil
}

// NormalizeStrings adapts untyped stored/request scope values to a Set.
func NormalizeStrings(raw []string) (Set, error) {
	converted := make([]Surface, len(raw))
	for i, item := range raw {
		converted[i] = Surface(item)
	}
	return Normalize(converted)
}

// Validate checks a stored scope slice for write admission. Empty is valid
// (every surface); an explicit unknown value is rejected.
func Validate(raw []string) error {
	_, err := NormalizeStrings(raw)
	return err
}

// FromStrings adapts an untyped adapter list to a Set. It does not normalize;
// call Normalize before storing.
func FromStrings(raw []string) Set {
	out := make(Set, 0, len(raw))
	for _, item := range raw {
		out = append(out, Surface(item))
	}
	return out
}

// Encode serializes a normalized set for storage.
func Encode(set Set) string {
	raw, err := json.Marshal(set)
	if err != nil {
		raw, _ = json.Marshal(All())
	}
	return string(raw)
}

// Decode reads a stored set. Missing or invalid data falls back to every
// surface so an old row keeps working.
func Decode(raw string) Set {
	if strings.TrimSpace(raw) == "" {
		return All()
	}
	var set Set
	if err := json.Unmarshal([]byte(raw), &set); err != nil {
		return All()
	}
	normalized, err := Normalize(set)
	if err != nil {
		return All()
	}
	return normalized
}

// Includes reports whether a surface is selected. An empty set includes every
// surface.
func (s Set) Includes(surface Surface) bool {
	if len(s) == 0 {
		return true
	}
	for _, item := range s {
		if item == surface {
			return true
		}
	}
	return false
}

// Equal reports whether two sets select the same surfaces in canonical order.
func (s Set) Equal(other Set) bool {
	if len(s) != len(other) {
		return false
	}
	for i := range s {
		if s[i] != other[i] {
			return false
		}
	}
	return true
}
