package cachekeep

import "fmt"

// Policy is the fully resolved keepalive policy for one connection
// descriptor: the selected profile (possibly merged with an override), the
// merged pricing, and the mechanism/capabilities/economics the decision
// engine consumes.
type Policy struct {
	// ProfileID is the resolved profile id (override target, matched
	// profile, or catalog fallback).
	ProfileID string
	// Source records how the profile was selected.
	Source string

	Mechanism        Mechanism
	Bands            []Band
	Capabilities     Capabilities
	BlockTokens      int64
	MinCacheTokens   int64
	Economics        Economics
	Pricing          Pricing
	CatalogProviders []string
}

// Policy source values (diagnostics).
const (
	// PolicySourceOverrideProfile: the override named this profile id.
	PolicySourceOverrideProfile = "override-profile"
	// PolicySourceOverrideMerge: no explicit profile id; override bands/
	// capabilities/pricing/economics merged over the matched profile.
	PolicySourceOverrideMerge = "override-merge"
	// PolicySourceMatch: first matcher hit in catalog order.
	PolicySourceMatch = "match"
	// PolicySourceFallback: no matcher hit (or unknown override profile id);
	// the catalog fallback profile applies.
	PolicySourceFallback = "fallback"
)

// ResolveInput carries one descriptor, the modelinfo-derived pricing
// (mapped by the caller from typed Entry fields), the connection-level
// override, and the profile-fallback-level override used when the
// connection override is absent or empty.
type ResolveInput struct {
	Descriptor       Descriptor
	Pricing          Pricing
	Override         *Override
	FallbackOverride *Override
	Catalog          Catalog
}

// Resolve applies the frozen precedence: connection override profile ->
// profile fallback override -> first reference match in catalog order ->
// catalog fallback profile. Unknown/unmatched behaves as the fallback. The
// selected override's bands/capabilities/pricing/economics merge over the
// selected profile; an unknown override profile id selects the catalog
// fallback profile and still merges the override content over it.
func Resolve(in ResolveInput) (Policy, error) {
	base := in.Catalog.WithDefaults()
	if err := base.Validate(); err != nil {
		return Policy{}, fmt.Errorf("cachekeep: catalog invalid: %w", err)
	}

	ov := in.Override
	if ov.empty() {
		ov = in.FallbackOverride
	}

	var selected Profile
	var source string
	switch {
	case ov != nil && ov.Profile != "":
		if p, ok := base.Profile(ov.Profile); ok {
			selected, source = p, PolicySourceOverrideProfile
		} else {
			selected, source = fallbackProfile(base), PolicySourceFallback
		}
	case ov != nil:
		if p := firstMatch(base, in.Descriptor); p != nil {
			selected, source = *p, PolicySourceOverrideMerge
		} else {
			selected, source = fallbackProfile(base), PolicySourceFallback
		}
	default:
		if p := firstMatch(base, in.Descriptor); p != nil {
			selected, source = *p, PolicySourceMatch
		} else {
			selected, source = fallbackProfile(base), PolicySourceFallback
		}
	}

	policy := Policy{
		ProfileID:        selected.ID,
		Source:           source,
		Mechanism:        selected.Mechanism,
		Bands:            cloneBands(selected.Bands),
		Capabilities:     cloneCapabilities(selected.Capabilities),
		BlockTokens:      selected.BlockTokens,
		MinCacheTokens:   selected.MinCacheTokens,
		Economics:        cloneEconomics(selected.Economics),
		Pricing:          in.Pricing,
		CatalogProviders: cloneStrings(selected.CatalogProviders),
	}
	if ov != nil {
		if ov.Bands != nil {
			policy.Bands = cloneBands(ov.Bands)
		}
		policy.Capabilities = policy.Capabilities.merge(ov.Capabilities)
		policy.Economics = policy.Economics.merge(ov.Economics)
		policy.Pricing = policy.Pricing.merge(ov.Pricing)
	}

	if err := validatePricing(policy.Pricing); err != nil {
		return Policy{}, err
	}
	if input, ok := positiveInput(policy.Pricing); ok && policy.Pricing.CacheCreationInputCostPerToken == nil && selected.WriteMultiplier > 0 {
		write := input * selected.WriteMultiplier
		policy.Pricing.CacheCreationInputCostPerToken = &write
	}
	if err := validateBands(policy.Bands); err != nil {
		return Policy{}, fmt.Errorf("cachekeep: profile %q: %w", policy.ProfileID, err)
	}
	if err := validateEconomics(policy.Economics); err != nil {
		return Policy{}, fmt.Errorf("cachekeep: profile %q: %w", policy.ProfileID, err)
	}
	return policy, nil
}

func firstMatch(c Catalog, d Descriptor) *Profile {
	for i := range c.Profiles {
		if c.Profiles[i].Match.matches(d) {
			return &c.Profiles[i]
		}
	}
	return nil
}

// fallbackProfile returns the catalog fallback profile; Resolve validates
// the catalog first, so the lookup always succeeds here.
func fallbackProfile(c Catalog) Profile {
	p, _ := c.Profile(c.Fallback)
	return p
}

// GoneAfterSecs is the idle time after which the provider's cache counts as
// gone: where the open-ended compact band starts. 0 means it never does.
func (p Policy) GoneAfterSecs() int64 {
	for _, band := range p.Bands {
		if band.Action == ActionCompact && band.UntilSecs == nil {
			return band.FromSecs
		}
	}
	return 0
}
