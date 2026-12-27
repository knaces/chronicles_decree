// Package cachekeep owns the pure prompt-cache keepalive policy layer:
// reference behavior profiles, matcher affinity, pricing merge, the
// economics/decision engine, and warm-call result interpretation. The
// package is stateless and side-effect free: no runtime, no HTTP, no
// connection/storage access. Provider behavior, pricing, and thresholds are
// data (reference catalog + overrides); Go logic contains no provider names
// and no price constants. Catalog JSON is strict (unknown fields and wrong
// types are errors); override pricing uses the config-override key spelling
// while the modelinfo layer keeps LiteLLM key names.
package cachekeep

// Action is one keepalive decision outcome for an idle scroll cache entry.
type Action string

const (
	// ActionNone lets the provider cache work on its own (or accepts a miss).
	ActionNone Action = "none"
	// ActionProbe sends the base/static prefix only (max_tokens:1) to test
	// whether the cache is still warm.
	ActionProbe Action = "probe"
	// ActionRefresh sends the exact full prefix boundary (max_tokens:1) to
	// keep the cache warm.
	ActionRefresh Action = "refresh"
	// ActionCompact performs no provider call; the next Pull performs the
	// normal scroll rebuild/trim.
	ActionCompact Action = "compact"
)

func (a Action) valid() bool {
	switch a {
	case ActionNone, ActionProbe, ActionRefresh, ActionCompact:
		return true
	}
	return false
}

// Mechanism is the cache mechanism a profile assumes for matching providers.
type Mechanism string

const (
	MechanismAutoPrefix     Mechanism = "auto-prefix"
	MechanismDiskPrefix     Mechanism = "disk-prefix"
	MechanismPromptCacheKey Mechanism = "prompt-cache-key"
	MechanismResponseChain  Mechanism = "response-chain"
	MechanismNone           Mechanism = "none"

	// MechanismExplicitBreakpoint: only prefixes marked by a breakpoint in the
	// request are cached, so warm calls must carry the same breakpoints.
	MechanismExplicitBreakpoint Mechanism = "explicit-breakpoint"
)

func (m Mechanism) valid() bool {
	switch m {
	case MechanismAutoPrefix, MechanismDiskPrefix, MechanismPromptCacheKey,
		MechanismResponseChain, MechanismNone, MechanismExplicitBreakpoint:
		return true
	}
	return false
}

// Matcher selects a profile for one connection descriptor. Every non-empty
// group must match (AND); inside a group any pattern matching counts (OR).
// Patterns are case-insensitive globs (`*` crosses `/`, `?` one byte) matched
// against the normalized protocol, base-URL host/path, model slug, and
// provider routing facts. A profile whose routing_providers is non-empty
// never matches a descriptor that reports no routing providers.
type Matcher struct {
	Protocols        []string `json:"protocols,omitempty"`
	HostPatterns     []string `json:"host_patterns,omitempty"`
	ModelPatterns    []string `json:"model_patterns,omitempty"`
	RoutingProviders []string `json:"routing_providers,omitempty"`
	// BreakpointTTLs matches the exact TTL of the explicit breakpoints the
	// connection sends; a connection that sends none never matches.
	BreakpointTTLs []string `json:"breakpoint_ttls,omitempty"`
}

// Band is one idle-time band. until_secs is exclusive and nil marks the band
// open-ended; gaps between bands resolve to ActionNone.
type Band struct {
	FromSecs  int64  `json:"from_secs"`
	UntilSecs *int64 `json:"until_secs,omitempty"`
	Action    Action `json:"action"`
}

// Capabilities declares which warm calls a profile supports. Every field is
// a pointer so overrides can merge partial capability sets without touching
// unset fields; nil booleans read as false.
type Capabilities struct {
	Probe                  *bool  `json:"probe,omitempty"`
	Refresh                *bool  `json:"refresh,omitempty"`
	ProbeMaxTokens         *int64 `json:"probe_max_tokens,omitempty"`
	UsageHitSignal         *bool  `json:"usage_hit_signal,omitempty"`
	RequiresPromptCacheKey *bool  `json:"requires_prompt_cache_key,omitempty"`
}

// ProbeEnabled reports whether probe warm calls are capable.
func (c Capabilities) ProbeEnabled() bool { return c.Probe != nil && *c.Probe }

// RefreshEnabled reports whether refresh warm calls are capable.
func (c Capabilities) RefreshEnabled() bool { return c.Refresh != nil && *c.Refresh }

// UsageHitSignalEnabled reports whether normalized cache-read usage is a
// supported hit signal.
func (c Capabilities) UsageHitSignalEnabled() bool {
	return c.UsageHitSignal != nil && *c.UsageHitSignal
}

// RequiresPromptCacheKeyEnabled reports whether the mechanism needs the
// prompt cache key to stay identical to the next Pull.
func (c Capabilities) RequiresPromptCacheKeyEnabled() bool {
	return c.RequiresPromptCacheKey != nil && *c.RequiresPromptCacheKey
}

// ProbeMaxTokensOrDefault returns the probe token cap, or def when unset.
func (c Capabilities) ProbeMaxTokensOrDefault(def int64) int64 {
	if c.ProbeMaxTokens != nil {
		return *c.ProbeMaxTokens
	}
	return def
}

// merge applies one partial capability override over c without mutating
// either source.
func (c Capabilities) merge(over *Capabilities) Capabilities {
	out := c
	if over == nil {
		return out
	}
	if over.Probe != nil {
		v := *over.Probe
		out.Probe = &v
	}
	if over.Refresh != nil {
		v := *over.Refresh
		out.Refresh = &v
	}
	if over.ProbeMaxTokens != nil {
		v := *over.ProbeMaxTokens
		out.ProbeMaxTokens = &v
	}
	if over.UsageHitSignal != nil {
		v := *over.UsageHitSignal
		out.UsageHitSignal = &v
	}
	if over.RequiresPromptCacheKey != nil {
		v := *over.RequiresPromptCacheKey
		out.RequiresPromptCacheKey = &v
	}
	return out
}

// Economics gates paid warm calls. Every field is a pointer for partial
// overrides. Unset fields resolve to neutral-but-fail-closed defaults:
// zero ratio/multiplier caps deny paid calls, an absent max_probe_tokens
// applies no token cap, and zero interval/cooldown/call caps disable those
// operational safety gates.
type Economics struct {
	MinRefreshDiscount        *float64 `json:"min_refresh_discount,omitempty"`
	MaxRefreshWriteMultiplier *float64 `json:"max_refresh_write_multiplier,omitempty"`
	MaxWarmCostRatio          *float64 `json:"max_warm_cost_ratio,omitempty"`
	MaxProbeCostRatio         *float64 `json:"max_probe_cost_ratio,omitempty"`
	MaxProbeTokens            *int64   `json:"max_probe_tokens,omitempty"`
	MinIntervalSecs           *int64   `json:"min_interval_secs,omitempty"`
	MissCooldownSecs          *int64   `json:"miss_cooldown_secs,omitempty"`
	MaxCallsPerHour           *int64   `json:"max_calls_per_hour,omitempty"`
}

// merge applies one partial economics override over e without mutating
// either source.
func (e Economics) merge(over *Economics) Economics {
	out := e
	if over == nil {
		return out
	}
	if over.MinRefreshDiscount != nil {
		v := *over.MinRefreshDiscount
		out.MinRefreshDiscount = &v
	}
	if over.MaxRefreshWriteMultiplier != nil {
		v := *over.MaxRefreshWriteMultiplier
		out.MaxRefreshWriteMultiplier = &v
	}
	if over.MaxWarmCostRatio != nil {
		v := *over.MaxWarmCostRatio
		out.MaxWarmCostRatio = &v
	}
	if over.MaxProbeCostRatio != nil {
		v := *over.MaxProbeCostRatio
		out.MaxProbeCostRatio = &v
	}
	if over.MaxProbeTokens != nil {
		v := *over.MaxProbeTokens
		out.MaxProbeTokens = &v
	}
	if over.MinIntervalSecs != nil {
		v := *over.MinIntervalSecs
		out.MinIntervalSecs = &v
	}
	if over.MissCooldownSecs != nil {
		v := *over.MissCooldownSecs
		out.MissCooldownSecs = &v
	}
	if over.MaxCallsPerHour != nil {
		v := *over.MaxCallsPerHour
		out.MaxCallsPerHour = &v
	}
	return out
}

// Pricing is one resolved cache price set in cost-per-token units. JSON keys
// use the config-override spelling; the modelinfo layer deliberately keeps
// the LiteLLM key names (e.g. cache_read_input_token_cost) and callers map
// between the two. Pointer nil = unknown -> the economics gate fails closed.
type Pricing struct {
	InputCostPerToken              *float64 `json:"input_cost_per_token,omitempty"`
	OutputCostPerToken             *float64 `json:"output_cost_per_token,omitempty"`
	CacheReadInputCostPerToken     *float64 `json:"cache_read_input_cost_per_token,omitempty"`
	CacheCreationInputCostPerToken *float64 `json:"cache_creation_input_cost_per_token,omitempty"`
}

// merge applies one partial pricing override over p without mutating either
// source; explicitly set override values win, unset ones keep the base.
func (p Pricing) merge(over *Pricing) Pricing {
	out := p
	if over == nil {
		return out
	}
	if over.InputCostPerToken != nil {
		v := *over.InputCostPerToken
		out.InputCostPerToken = &v
	}
	if over.OutputCostPerToken != nil {
		v := *over.OutputCostPerToken
		out.OutputCostPerToken = &v
	}
	if over.CacheReadInputCostPerToken != nil {
		v := *over.CacheReadInputCostPerToken
		out.CacheReadInputCostPerToken = &v
	}
	if over.CacheCreationInputCostPerToken != nil {
		v := *over.CacheCreationInputCostPerToken
		out.CacheCreationInputCostPerToken = &v
	}
	return out
}

// Profile is one reference behavior profile: matcher affinity, mechanism,
// ordered idle bands, capabilities, informational block granularity,
// economics defaults, and the modelinfo provider slugs used for pricing
// lookup. Profiles are data, never Go literals.
type Profile struct {
	ID           string       `json:"id"`
	Match        *Matcher     `json:"match,omitempty"`
	Mechanism    Mechanism    `json:"mechanism"`
	Bands        []Band       `json:"bands,omitempty"`
	Capabilities Capabilities `json:"capabilities,omitempty"`
	BlockTokens  int64        `json:"block_tokens,omitempty"`
	// MinCacheTokens is the shortest prompt start the provider caches.
	MinCacheTokens int64 `json:"min_cache_tokens,omitempty"`
	// WriteMultiplier is the price of writing to the cache relative to plain
	// input, for a model whose own details do not state it.
	WriteMultiplier  float64   `json:"write_multiplier,omitempty"`
	Economics        Economics `json:"economics,omitempty"`
	CatalogProviders []string  `json:"catalog_providers,omitempty"`
}

// Catalog is the ordered reference profile set plus the fallback profile id.
// First match wins in order; unknown/unmatched descriptors behave as the
// fallback profile.
type Catalog struct {
	Profiles []Profile `json:"profiles"`
	Fallback string    `json:"fallback"`
}

// Profile returns the profile with the given id.
func (c Catalog) Profile(id string) (Profile, bool) {
	for _, p := range c.Profiles {
		if p.ID == id {
			return p, true
		}
	}
	return Profile{}, false
}

// Override is the user-facing strict override object carried by connection
// cache config. Profile selects a catalog profile by id; bands, capabilities,
// pricing, and economics merge partially over the selected profile.
type Override struct {
	Profile      string        `json:"profile,omitempty"`
	Bands        []Band        `json:"bands,omitempty"`
	Capabilities *Capabilities `json:"capabilities,omitempty"`
	Pricing      *Pricing      `json:"pricing,omitempty"`
	Economics    *Economics    `json:"economics,omitempty"`
}

// empty reports whether the override carries no content at all.
func (o *Override) empty() bool {
	if o == nil {
		return true
	}
	return o.Profile == "" && o.Bands == nil && o.Capabilities == nil &&
		o.Pricing == nil && o.Economics == nil
}

// BillingMode is the connection billing mode (explicit Decide input; the
// engine never decodes config). Anything other than the payg constant is
// treated as the restrictive subscription mode.
type BillingMode string

const (
	BillingPayG         BillingMode = "payg"
	BillingSubscription BillingMode = "subscription"
)

// Keepalive is the connection keepalive switch (explicit Decide input).
// Anything other than the auto constant is treated as off.
type Keepalive string

const (
	KeepaliveAuto Keepalive = "auto"
	KeepaliveOff  Keepalive = "off"
)
