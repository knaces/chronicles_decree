package scroll

import (
	"fmt"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/promptscope"
)

// ValidateProfileKind validates an explicit profile shape; empty inherits the
// scene shape. Unknown values are rejected instead of silently degrading.
func ValidateProfileKind(k ProfileKind) error {
	switch ProfileKind(strings.TrimSpace(string(k))) {
	case "", ProfileScene, ProfilePartyPiggyback, ProfilePartyShort,
		ProfileUniverseParty, ProfileUniverseShort, ProfileImageTextgen, ProfileDraft:
		return nil
	default:
		return apperr.Validation(
			fmt.Sprintf("invalid profile %q: must be scene|party-piggyback|party-short|universe-party|universe-short|image-textgen|draft", string(k)),
			"profile")
	}
}

// ValidateSurface validates an explicit prompt surface; empty inherits from the
// profile. Unknown values are rejected instead of silently degrading.
func ValidateSurface(s promptscope.Surface) error {
	if strings.TrimSpace(string(s)) == "" {
		return nil
	}
	if _, err := promptscope.Normalize([]promptscope.Surface{s}); err != nil {
		return apperr.Validation(
			fmt.Sprintf("invalid surface %q: must be user|party|universe", string(s)),
			"surface")
	}
	return nil
}

// ValidateMainKind validates an explicit main kind; empty means continue.
func ValidateMainKind(k MainKind) error {
	switch MainKind(strings.TrimSpace(string(k))) {
	case "", MainContinue, MainText, MainTurnRefs:
		return nil
	default:
		return apperr.Validation(
			fmt.Sprintf("invalid main kind %q: must be continue|text|turn_refs", string(k)),
			"main")
	}
}

// ValidateWindow validates the explicit shape inputs on a Window before any
// assembly or preview mutation happens.
func ValidateWindow(win Window) error {
	if err := ValidateProfileKind(win.Profile); err != nil {
		return err
	}
	if err := ValidateSurface(win.Surface); err != nil {
		return err
	}
	if err := ValidateMainKind(win.Main.Kind); err != nil {
		return err
	}
	if err := ValidateGrouping(win.Grouping); err != nil {
		return err
	}
	return nil
}
