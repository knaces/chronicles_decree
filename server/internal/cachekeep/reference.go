package cachekeep

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
)

// ParseCatalog strictly decodes one reference behavior catalog document:
// {"profiles":[Profile...],"fallback":"id"}. Unknown fields and wrong types
// are errors (repo strict-decode idiom), and the decoded catalog must pass
// semantic validation. Shipped files wrap this document as the values payload
// of a JSONC defaults catalog; comments are stripped by the defaults loader
// before this function sees the bytes.
func ParseCatalog(data []byte) (Catalog, error) {
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 {
		return Catalog{}, fmt.Errorf("cachekeep: catalog is empty")
	}
	if trimmed[0] != '{' {
		return Catalog{}, fmt.Errorf("cachekeep: catalog must be a JSON object")
	}
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.DisallowUnknownFields()
	var doc struct {
		Profiles []Profile `json:"profiles"`
		Fallback string    `json:"fallback"`
	}
	if err := dec.Decode(&doc); err != nil {
		return Catalog{}, fmt.Errorf("cachekeep: decode catalog: %w", err)
	}
	var trailing any
	if err := dec.Decode(&trailing); err != io.EOF {
		return Catalog{}, fmt.Errorf("cachekeep: unexpected trailing data after catalog")
	}
	c := Catalog{Profiles: doc.Profiles, Fallback: doc.Fallback}
	if err := c.Validate(); err != nil {
		return Catalog{}, err
	}
	return c, nil
}

// Validate runs the semantic catalog rules: unique non-empty profile ids,
// known mechanism/action enums, ordered non-negative non-reversed
// non-overlapping bands (last band may be open-ended), non-negative
// economics, non-empty matcher patterns, and a fallback id that references
// an existing profile.
func (c Catalog) Validate() error {
	if c.Fallback == "" {
		return fmt.Errorf("cachekeep: fallback profile id is required")
	}
	seen := make(map[string]bool, len(c.Profiles))
	for i := range c.Profiles {
		p := &c.Profiles[i]
		if p.ID == "" {
			return fmt.Errorf("cachekeep: profiles[%d]: id is required", i)
		}
		if seen[p.ID] {
			return fmt.Errorf("cachekeep: profiles[%d]: duplicate id %q", i, p.ID)
		}
		seen[p.ID] = true
		if err := validateProfile(p); err != nil {
			return fmt.Errorf("cachekeep: profile %q: %w", p.ID, err)
		}
	}
	if _, ok := c.Profile(c.Fallback); !ok {
		return fmt.Errorf("cachekeep: fallback %q does not reference a profile", c.Fallback)
	}
	return nil
}

func validateProfile(p *Profile) error {
	if !p.Mechanism.valid() {
		return fmt.Errorf("unknown mechanism %q", string(p.Mechanism))
	}
	if err := validateMatcher(p.Match); err != nil {
		return err
	}
	if err := validateBands(p.Bands); err != nil {
		return err
	}
	if err := validateEconomics(p.Economics); err != nil {
		return err
	}
	if p.MinCacheTokens < 0 || p.WriteMultiplier < 0 {
		return fmt.Errorf("min_cache_tokens and write_multiplier must not be negative")
	}
	for i, id := range p.CatalogProviders {
		if id == "" {
			return fmt.Errorf("catalog_providers[%d] is empty", i)
		}
	}
	return nil
}

func validateMatcher(m *Matcher) error {
	if m == nil {
		return nil
	}
	groups := []struct {
		name     string
		patterns []string
	}{
		{"protocols", m.Protocols},
		{"host_patterns", m.HostPatterns},
		{"model_patterns", m.ModelPatterns},
		{"routing_providers", m.RoutingProviders},
		{"breakpoint_ttls", m.BreakpointTTLs},
	}
	for _, g := range groups {
		for i, pattern := range g.patterns {
			if pattern == "" {
				return fmt.Errorf("%s[%d] must not be empty", g.name, i)
			}
		}
	}
	return nil
}

// validateBands enforces order: non-negative from, until strictly greater
// than from, bands strictly increasing (non-overlapping, non-reversed), no
// band after an open-ended band, and known actions.
func validateBands(bands []Band) error {
	var prevUntil *int64
	for i := range bands {
		b := &bands[i]
		if b.FromSecs < 0 {
			return fmt.Errorf("bands[%d]: from_secs must not be negative", i)
		}
		if !b.Action.valid() {
			return fmt.Errorf("bands[%d]: unknown action %q", i, string(b.Action))
		}
		if b.UntilSecs != nil && *b.UntilSecs <= b.FromSecs {
			return fmt.Errorf("bands[%d]: until_secs must be greater than from_secs", i)
		}
		if i > 0 {
			if prevUntil == nil {
				return fmt.Errorf("bands[%d]: cannot follow an open-ended band", i)
			}
			if b.FromSecs < *prevUntil {
				return fmt.Errorf("bands[%d]: from_secs %d overlaps or precedes the previous band end %d", i, b.FromSecs, *prevUntil)
			}
		}
		prevUntil = b.UntilSecs
	}
	return nil
}

func validateEconomics(e Economics) error {
	fields := []struct {
		name  string
		value *float64
	}{
		{"min_refresh_discount", e.MinRefreshDiscount},
		{"max_refresh_write_multiplier", e.MaxRefreshWriteMultiplier},
		{"max_warm_cost_ratio", e.MaxWarmCostRatio},
		{"max_probe_cost_ratio", e.MaxProbeCostRatio},
	}
	for _, f := range fields {
		if f.value != nil && *f.value < 0 {
			return fmt.Errorf("%s must not be negative", f.name)
		}
	}
	ints := []struct {
		name  string
		value *int64
	}{
		{"max_probe_tokens", e.MaxProbeTokens},
		{"min_interval_secs", e.MinIntervalSecs},
		{"miss_cooldown_secs", e.MissCooldownSecs},
		{"max_calls_per_hour", e.MaxCallsPerHour},
	}
	for _, f := range ints {
		if f.value != nil && *f.value < 0 {
			return fmt.Errorf("%s must not be negative", f.name)
		}
	}
	return nil
}

// DefaultProbeMaxTokens is the documented default probe token cap.
const DefaultProbeMaxTokens int64 = 2000

// WithDefaults returns a copy of the catalog with documented defaults
// applied (probe_max_tokens 2000 when unset) without mutating the source.
// Economics stays as authored: unset fields resolve to their documented
// neutral/fail-closed semantics inside the decision engine.
func (c Catalog) WithDefaults() Catalog {
	out := Catalog{Profiles: make([]Profile, len(c.Profiles)), Fallback: c.Fallback}
	for i := range c.Profiles {
		p := cloneProfile(&c.Profiles[i])
		if p.Capabilities.ProbeMaxTokens == nil {
			v := DefaultProbeMaxTokens
			p.Capabilities.ProbeMaxTokens = &v
		}
		out.Profiles[i] = p
	}
	return out
}

func cloneProfile(p *Profile) Profile {
	out := Profile{
		ID:          p.ID,
		Match:       nil,
		Mechanism:   p.Mechanism,
		Bands:       nil,
		BlockTokens: p.BlockTokens,

		MinCacheTokens:  p.MinCacheTokens,
		WriteMultiplier: p.WriteMultiplier,
	}
	if p.Match != nil {
		m := *p.Match
		m.Protocols = cloneStrings(p.Match.Protocols)
		m.HostPatterns = cloneStrings(p.Match.HostPatterns)
		m.ModelPatterns = cloneStrings(p.Match.ModelPatterns)
		m.RoutingProviders = cloneStrings(p.Match.RoutingProviders)
		m.BreakpointTTLs = cloneStrings(p.Match.BreakpointTTLs)
		out.Match = &m
	}
	out.Bands = cloneBands(p.Bands)
	out.Capabilities = cloneCapabilities(p.Capabilities)
	out.Economics = cloneEconomics(p.Economics)
	out.CatalogProviders = cloneStrings(p.CatalogProviders)
	return out
}

func cloneBands(bands []Band) []Band {
	if bands == nil {
		return nil
	}
	out := make([]Band, len(bands))
	for i := range bands {
		out[i] = bands[i]
		if bands[i].UntilSecs != nil {
			v := *bands[i].UntilSecs
			out[i].UntilSecs = &v
		}
	}
	return out
}

func cloneCapabilities(c Capabilities) Capabilities {
	out := c
	if c.Probe != nil {
		v := *c.Probe
		out.Probe = &v
	}
	if c.Refresh != nil {
		v := *c.Refresh
		out.Refresh = &v
	}
	if c.ProbeMaxTokens != nil {
		v := *c.ProbeMaxTokens
		out.ProbeMaxTokens = &v
	}
	if c.UsageHitSignal != nil {
		v := *c.UsageHitSignal
		out.UsageHitSignal = &v
	}
	if c.RequiresPromptCacheKey != nil {
		v := *c.RequiresPromptCacheKey
		out.RequiresPromptCacheKey = &v
	}
	return out
}

func cloneEconomics(e Economics) Economics {
	out := e
	if e.MinRefreshDiscount != nil {
		v := *e.MinRefreshDiscount
		out.MinRefreshDiscount = &v
	}
	if e.MaxRefreshWriteMultiplier != nil {
		v := *e.MaxRefreshWriteMultiplier
		out.MaxRefreshWriteMultiplier = &v
	}
	if e.MaxWarmCostRatio != nil {
		v := *e.MaxWarmCostRatio
		out.MaxWarmCostRatio = &v
	}
	if e.MaxProbeCostRatio != nil {
		v := *e.MaxProbeCostRatio
		out.MaxProbeCostRatio = &v
	}
	if e.MaxProbeTokens != nil {
		v := *e.MaxProbeTokens
		out.MaxProbeTokens = &v
	}
	if e.MinIntervalSecs != nil {
		v := *e.MinIntervalSecs
		out.MinIntervalSecs = &v
	}
	if e.MissCooldownSecs != nil {
		v := *e.MissCooldownSecs
		out.MissCooldownSecs = &v
	}
	if e.MaxCallsPerHour != nil {
		v := *e.MaxCallsPerHour
		out.MaxCallsPerHour = &v
	}
	return out
}

func cloneStrings(in []string) []string {
	if in == nil {
		return nil
	}
	out := make([]string, len(in))
	copy(out, in)
	return out
}
