package scroll

import (
	"sort"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/promptscope"
)

// GroupRows collapses committed rows into logical history groups.
//
// full_round: a user row opens a group and following replies join it until the
// next user row or greeting. party_rows: user and party-member rows group
// together; main/universe/system rows are singletons. A greeting is always a
// singleton boundary in both modes. messages: every row is a group.
func GroupRows(rows []Row, grouping Grouping) [][]Row {
	if len(rows) == 0 {
		return nil
	}
	rows = orderedRows(rows)
	mode := NormalizedGrouping(grouping)
	var groups [][]Row
	var current []Row
	flush := func() {
		if len(current) > 0 {
			groups = append(groups, current)
			current = nil
		}
	}
	if mode == GroupingMessages {
		for i := range rows {
			groups = append(groups, rows[i:i+1:i+1])
		}
		return groups
	}
	if mode == GroupingPartyRows {
		for _, row := range rows {
			if isGreetingRow(row) {
				flush()
				groups = append(groups, []Row{row})
				continue
			}
			if isUserRow(row) || isPartyMemberRow(row) {
				current = append(current, row)
			} else {
				flush()
				groups = append(groups, []Row{row})
			}
		}
		flush()
		return groups
	}
	for _, row := range rows {
		if isGreetingRow(row) {
			flush()
			groups = append(groups, []Row{row})
			continue
		}
		if isUserRow(row) && len(current) > 0 {
			flush()
		}
		current = append(current, row)
	}
	flush()
	return groups
}

// orderedRows returns rows in position order when positions are populated.
// Fixtures without positions keep their supplied order.
func orderedRows(rows []Row) []Row {
	hasPosition := false
	for _, row := range rows {
		if row.Position != 0 {
			hasPosition = true
			break
		}
	}
	if !hasPosition {
		return rows
	}
	out := append([]Row(nil), rows...)
	sort.SliceStable(out, func(i, j int) bool {
		return out[i].Position < out[j].Position
	})
	return out
}

func isGreetingRow(row Row) bool {
	return strings.EqualFold(strings.TrimSpace(row.Origin), "greeting")
}

func isUserRow(row Row) bool {
	return strings.EqualFold(strings.TrimSpace(row.Role), "user")
}

func isPartyMemberRow(row Row) bool {
	origin := strings.ToLower(strings.TrimSpace(row.Origin))
	if origin == "greeting" || origin == "universe" {
		return false
	}
	member := strings.TrimSpace(row.Member)
	if origin == "party" {
		return true
	}
	return member != "" && member != "0"
}

// ValidateGrouping validates an explicit grouping enum value.
func ValidateGrouping(g Grouping) error {
	switch strings.TrimSpace(string(g)) {
	case "", string(GroupingFullRound), string(GroupingPartyRows):
		return nil
	default:
		return apperr.Validation(
			"invalid turn grouping: must be full_round|party_rows", "grouping")
	}
}

func normalizedExplicitGrouping(g Grouping) (Grouping, error) {
	if err := ValidateGrouping(g); err != nil {
		return "", err
	}
	switch Grouping(strings.TrimSpace(string(g))) {
	case GroupingFullRound:
		return GroupingFullRound, nil
	case GroupingPartyRows:
		return GroupingPartyRows, nil
	default:
		return "", nil
	}
}

// ResolveGrouping resolves the effective grouping for one pull. A chat whose
// turns are its messages keeps them in every call; otherwise:
// explicit Window.Grouping -> chat setting override -> profile default
// (party-short/universe-short use party_turn_grouping, others turn_grouping).
func ResolveGrouping(win Window, settings ChatSettings, scroll ScrollSettings, profile ProfileKind) (Grouping, error) {
	if settings.Grouping == GroupingMessages {
		return GroupingMessages, nil
	}
	if strings.TrimSpace(string(win.Grouping)) != "" {
		g, err := normalizedExplicitGrouping(win.Grouping)
		if err != nil {
			return "", err
		}
		if g != "" {
			return g, nil
		}
	}
	if strings.TrimSpace(string(settings.Grouping)) != "" {
		g, err := normalizedExplicitGrouping(settings.Grouping)
		if err != nil {
			return "", err
		}
		if g != "" {
			return g, nil
		}
	}
	profile = profile.Normalized()
	shortShape := profile == ProfilePartyShort || profile == ProfileUniverseShort
	var raw Grouping
	var fallback Grouping
	if shortShape {
		raw = scroll.PartyTurnGrouping
		fallback = GroupingPartyRows
	} else {
		raw = scroll.TurnGrouping
		fallback = GroupingFullRound
	}
	if strings.TrimSpace(string(raw)) == "" {
		return fallback, nil
	}
	g, err := normalizedExplicitGrouping(raw)
	if err != nil {
		return "", err
	}
	if g == "" {
		return fallback, nil
	}
	return g, nil
}

// DefaultScopeID returns the stable default scope ID for a profile kind.
func DefaultScopeID(profile ProfileKind) string {
	switch profile.Normalized() {
	case ProfileImageTextgen:
		return promptscope.ScopeImage
	case ProfileDraft:
		return promptscope.ScopeDraft
	case ProfilePartyPiggyback, ProfilePartyShort:
		return promptscope.ScopePartyGroup
	case ProfileUniverseParty, ProfileUniverseShort:
		return promptscope.ScopeUniverseUser
	default:
		return promptscope.ScopeMain
	}
}

// NormalizeSurface resolves an empty window surface from the profile and
// canonicalizes a valid explicit surface. Call ValidateSurface first; this
// only applies defaults and casing.
func NormalizeSurface(surface promptscope.Surface, profile ProfileKind) promptscope.Surface {
	trimmed := promptscope.Surface(strings.TrimSpace(string(surface)))
	if trimmed == "" {
		return SurfaceForProfile(profile)
	}
	if set, err := promptscope.Normalize([]promptscope.Surface{trimmed}); err == nil && len(set) == 1 {
		return set[0]
	}
	return trimmed
}
