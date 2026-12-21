package cachekeep

import (
	"fmt"
	"math"
)

// econCaps holds the effective economics values after applying the
// documented unset-field semantics.
type econCaps struct {
	minRefreshDiscount        float64
	maxRefreshWriteMultiplier float64
	maxWarmCostRatio          float64
	maxProbeCostRatio         float64
	maxProbeTokens            int64
	hasMaxProbeTokens         bool
	minIntervalSecs           int64
	missCooldownSecs          int64
	maxCallsPerHour           int64
}

func effectiveEconomics(e Economics) econCaps {
	c := econCaps{}
	if e.MinRefreshDiscount != nil {
		c.minRefreshDiscount = *e.MinRefreshDiscount
	}
	if e.MaxRefreshWriteMultiplier != nil {
		c.maxRefreshWriteMultiplier = *e.MaxRefreshWriteMultiplier
	}
	if e.MaxWarmCostRatio != nil {
		c.maxWarmCostRatio = *e.MaxWarmCostRatio
	}
	if e.MaxProbeCostRatio != nil {
		c.maxProbeCostRatio = *e.MaxProbeCostRatio
	}
	if e.MaxProbeTokens != nil {
		c.maxProbeTokens = *e.MaxProbeTokens
		c.hasMaxProbeTokens = true
	}
	if e.MinIntervalSecs != nil {
		c.minIntervalSecs = *e.MinIntervalSecs
	}
	if e.MissCooldownSecs != nil {
		c.missCooldownSecs = *e.MissCooldownSecs
	}
	if e.MaxCallsPerHour != nil {
		c.maxCallsPerHour = *e.MaxCallsPerHour
	}
	return c
}

// positiveInput returns the input price only when it is present and > 0.
func positiveInput(p Pricing) (float64, bool) {
	if p.InputCostPerToken == nil || *p.InputCostPerToken <= 0 {
		return 0, false
	}
	return *p.InputCostPerToken, true
}

// positiveCacheRead returns the cache-read price only when it is present
// and > 0.
func positiveCacheRead(p Pricing) (float64, bool) {
	if p.CacheReadInputCostPerToken == nil || *p.CacheReadInputCostPerToken <= 0 {
		return 0, false
	}
	return *p.CacheReadInputCostPerToken, true
}

// discountOf computes discount = 1 - cache_read/input. Unknown, missing, or
// non-positive input or cache-read pricing fails closed (ok=false), denying
// both probe and refresh.
func discountOf(p Pricing) (float64, bool) {
	in, okIn := positiveInput(p)
	read, okRead := positiveCacheRead(p)
	if !okIn || !okRead {
		return 0, false
	}
	return 1 - read/in, true
}

// writeMultiplierOf computes cache_creation/input, or 0 when no
// cache-creation price exists (no write premium is charged). An unknown or
// non-positive input price with a cache-creation price fails closed to
// +Inf so the refresh gate denies.
func writeMultiplierOf(p Pricing) float64 {
	if p.CacheCreationInputCostPerToken == nil {
		return 0
	}
	in, ok := positiveInput(p)
	if !ok {
		return math.Inf(1)
	}
	return *p.CacheCreationInputCostPerToken / in
}

// cacheCreationRate is the write rate charged per prompt token: the
// cache-creation price when the provider charges one, else the plain input
// rate.
func cacheCreationRate(p Pricing) float64 {
	in, okIn := positiveInput(p)
	if p.CacheCreationInputCostPerToken != nil {
		if cc := *p.CacheCreationInputCostPerToken; okIn && cc > 0 {
			return cc
		}
	}
	if !okIn {
		return 0
	}
	return in
}

// refreshCostOf is the worst-case cost of one refresh warm call: the full
// prefix billed at the write rate (cacheCreationRate). Warm calls carry no
// hit guarantee, so the estimate never assumes a cache hit.
func refreshCostOf(p Pricing, prefixTokens int64) float64 {
	rate := cacheCreationRate(p)
	if rate <= 0 {
		return 0
	}
	return rate * float64(prefixTokens)
}

// missSavingsOf is the next real turn's cost avoided when the cache stays
// warm: prefixTokens * (input + cache_creation - cache_read), counting a
// missing cache-creation price as 0 (frozen spec formula). Without the
// write premium this reduces to the plain input-vs-read miss delta.
func missSavingsOf(p Pricing, prefixTokens int64) float64 {
	in, okIn := positiveInput(p)
	read, okRead := positiveCacheRead(p)
	if !okIn || !okRead {
		return 0
	}
	savings := in - read
	if p.CacheCreationInputCostPerToken != nil && *p.CacheCreationInputCostPerToken > 0 {
		savings += *p.CacheCreationInputCostPerToken
	}
	return savings * float64(prefixTokens)
}

// probeCostOf is the worst-case probe cost: base tokens charged at the full
// input price. The estimate never assumes a hit while the cache state is
// uncertain (documented assumption, mirrored in tests).
func probeCostOf(p Pricing, baseTokens int64) float64 {
	in, ok := positiveInput(p)
	if !ok {
		return 0
	}
	return in * float64(baseTokens)
}

// probeSavingsOf is the full-prefix miss the probe would avoid next turn,
// conservatively ignoring any write premium: prefixTokens * (input -
// cache_read).
func probeSavingsOf(p Pricing, prefixTokens int64) float64 {
	in, okIn := positiveInput(p)
	read, okRead := positiveCacheRead(p)
	if !okIn || !okRead {
		return 0
	}
	return (in - read) * float64(prefixTokens)
}

// validatePricing rejects negative prices (fail loud, not silent).
func validatePricing(p Pricing) error {
	fields := []struct {
		name  string
		value *float64
	}{
		{"input_cost_per_token", p.InputCostPerToken},
		{"output_cost_per_token", p.OutputCostPerToken},
		{"cache_read_input_cost_per_token", p.CacheReadInputCostPerToken},
		{"cache_creation_input_cost_per_token", p.CacheCreationInputCostPerToken},
	}
	for _, f := range fields {
		if f.value != nil && *f.value < 0 {
			return fmt.Errorf("cachekeep: pricing %s must not be negative", f.name)
		}
	}
	return nil
}
