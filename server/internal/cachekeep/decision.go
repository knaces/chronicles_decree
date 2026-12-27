package cachekeep

import "fmt"

// EntryState is the scroll entry lifecycle state the caller observes when
// deciding. A cold entry never needs a warm call: the next Pull already
// rebuilds normally.
type EntryState string

const (
	EntryStateWarm    EntryState = "warm"
	EntryStateCold    EntryState = "cold"
	EntryStateUnknown EntryState = "unknown"
)

// DecideInput is one pure decision request. Cooldowns/caps and the billing
// transform arrive as explicit inputs; the engine owns no config decoding.
// Nil pointer intervals mean "never" (no gate trip).
type DecideInput struct {
	IdleSecs     int64
	ActiveIntent bool
	EntryState   EntryState

	// Safety inputs: deny (never retry) when any gate trips.
	SingleFlightBusy  bool
	LockConflict      bool // live text/job target lock conflict
	SecsSinceLastCall *int64
	SecsSinceMiss     *int64
	CallsLastHour     int64

	BillingMode BillingMode
	Keepalive   Keepalive

	Policy Policy

	BaseTokens   int64
	PrefixTokens int64
}

// Decision is the keepalive decision plus human-readable reason and
// diagnostics (band, discount, cost estimates/ratios, denials).
type Decision struct {
	Action Action
	Reason string

	BandIndex     int // -1 when no band matched
	BandAction    Action
	BandFromSecs  int64
	BandUntilSecs int64
	BandOpenEnded bool

	Discount        float64
	DiscountKnown   bool
	WriteMultiplier float64
	ProbeCost       float64
	ProbeSavings    float64
	RefreshCost     float64
	MissSavings     float64

	// Denied lists the named gate failures that led to the outcome.
	Denied []string
}

// Decide resolves the keepalive action for one idle entry. Order: keepalive
// switch -> band selection -> cold state -> hard safety gates -> billing
// transform -> economics gate. A denied refresh falls back to probe when
// probe is capable and affordable, else none. The function is pure and
// deterministic; it never retries and never mutates its inputs.
func Decide(in DecideInput) Decision {
	d := Decision{BandIndex: -1, BandAction: ActionNone}

	if in.Keepalive != KeepaliveAuto {
		d.Action = ActionNone
		d.Reason = "keepalive is off: no provider spend"
		return d
	}

	idx, band, matched := selectBand(in.Policy.Bands, in.IdleSecs)
	if !matched {
		d.Action = ActionNone
		d.Reason = "idle time falls before the first band or in a gap: none"
		return d
	}
	d.BandIndex = idx
	d.BandAction = band.Action
	d.BandFromSecs = band.FromSecs
	if band.UntilSecs != nil {
		d.BandUntilSecs = *band.UntilSecs
	} else {
		d.BandOpenEnded = true
	}
	d.Action = band.Action

	switch band.Action {
	case ActionNone:
		d.Reason = "band none: let the provider cache work or accept a miss"
		return d
	case ActionCompact:
		d.Reason = "band compact: normal scroll rebuild on the next Pull"
		return d
	}

	if in.EntryState == EntryStateCold {
		d.Action = ActionNone
		d.Reason = "entry already cold: next Pull rebuilds normally"
		return d
	}

	// Hard safety gates: deny (no retry) when any trips.
	if !in.ActiveIntent {
		d.Action = ActionNone
		d.Denied = append(d.Denied, "intent")
		d.Reason = "denied: no active user intent"
		return d
	}
	if in.LockConflict {
		d.Action = ActionNone
		d.Denied = append(d.Denied, "lock-conflict")
		d.Reason = "denied: live text/job target lock conflict"
		return d
	}
	if in.SingleFlightBusy {
		d.Action = ActionNone
		d.Denied = append(d.Denied, "single-flight")
		d.Reason = "denied: another warm call is in flight"
		return d
	}
	econ := effectiveEconomics(in.Policy.Economics)
	if in.SecsSinceLastCall != nil && *in.SecsSinceLastCall < econ.minIntervalSecs {
		d.Action = ActionNone
		d.Denied = append(d.Denied, "min-interval")
		d.Reason = fmt.Sprintf("denied: last warm call %.0fs ago is below min_interval_secs %d", float64(*in.SecsSinceLastCall), econ.minIntervalSecs)
		return d
	}
	if in.SecsSinceMiss != nil && *in.SecsSinceMiss < econ.missCooldownSecs {
		d.Action = ActionNone
		d.Denied = append(d.Denied, "miss-cooldown")
		d.Reason = fmt.Sprintf("denied: miss %.0fs ago is inside miss_cooldown_secs %d", float64(*in.SecsSinceMiss), econ.missCooldownSecs)
		return d
	}
	if econ.maxCallsPerHour > 0 && in.CallsLastHour >= econ.maxCallsPerHour {
		d.Action = ActionNone
		d.Denied = append(d.Denied, "max-calls")
		d.Reason = fmt.Sprintf("denied: %d calls in the last hour reached max_calls_per_hour %d", in.CallsLastHour, econ.maxCallsPerHour)
		return d
	}

	// Billing transform: subscription bills cached tokens as full input, so
	// any paid action becomes the no-call compact path.
	if in.BillingMode != BillingPayG {
		d.Action = ActionCompact
		d.Reason = "billing_mode is subscription: cached tokens bill as full input, warm calls become compact"
		return d
	}

	// Economics.
	d.Discount, d.DiscountKnown = discountOf(in.Policy.Pricing)
	d.WriteMultiplier = writeMultiplierOf(in.Policy.Pricing)
	d.ProbeCost = probeCostOf(in.Policy.Pricing, in.BaseTokens)
	d.ProbeSavings = probeSavingsOf(in.Policy.Pricing, in.PrefixTokens)
	d.RefreshCost = refreshCostOf(in.Policy.Pricing, in.PrefixTokens)
	d.MissSavings = missSavingsOf(in.Policy.Pricing, in.PrefixTokens)

	// No setting of the caps lets a call through that cannot save anything.
	if d.DiscountKnown && d.Discount <= 0 {
		d.Action = ActionNone
		d.Denied = append(d.Denied, "no-discount")
		d.Reason = "cached input is not cheaper than normal input"
		return d
	}

	if band.Action == ActionRefresh {
		if why := refreshDenial(econ, in, d); why == "" {
			d.Action = ActionRefresh
			d.Reason = "refresh passes the economics gate"
			return d
		} else {
			d.Denied = append(d.Denied, "refresh: "+why)
		}
	}

	if why := probeDenial(econ, in, d); why == "" {
		d.Action = ActionProbe
		d.Reason = "probe passes the economics gate"
		return d
	} else {
		d.Denied = append(d.Denied, "probe: "+why)
	}
	d.Action = ActionNone
	d.Reason = "denied by economics: paid warm calls fail closed"
	return d
}

// selectBand returns the band whose window contains idleSecs (until_secs
// exclusive, last band may be open-ended). Gaps and pre-band idle times
// match nothing.
func selectBand(bands []Band, idleSecs int64) (int, Band, bool) {
	for i := range bands {
		b := bands[i]
		if idleSecs < b.FromSecs {
			return 0, Band{}, false
		}
		if b.UntilSecs == nil || idleSecs < *b.UntilSecs {
			return i, b, true
		}
	}
	return 0, Band{}, false
}

// refreshDenial returns "" when refresh passes the economics gate, else a
// short denial reason.
func refreshDenial(econ econCaps, in DecideInput, d Decision) string {
	if !in.Policy.Capabilities.RefreshEnabled() {
		return "refresh not capable"
	}
	if in.PrefixTokens < in.Policy.MinCacheTokens {
		return fmt.Sprintf("prefix tokens %d below min_cache_tokens %d", in.PrefixTokens, in.Policy.MinCacheTokens)
	}
	if !d.DiscountKnown {
		return "pricing unknown (input or cache-read missing/non-positive)"
	}
	if d.Discount < econ.minRefreshDiscount {
		return fmt.Sprintf("discount %.3f below min_refresh_discount %.3f", d.Discount, econ.minRefreshDiscount)
	}
	if d.WriteMultiplier > econ.maxRefreshWriteMultiplier {
		return fmt.Sprintf("write multiplier %.3f above max_refresh_write_multiplier %.3f", d.WriteMultiplier, econ.maxRefreshWriteMultiplier)
	}
	if econ.hasMaxProbeTokens && in.PrefixTokens > econ.maxProbeTokens {
		return fmt.Sprintf("prefix tokens %d exceed max_probe_tokens %d", in.PrefixTokens, econ.maxProbeTokens)
	}
	budget := econ.maxWarmCostRatio * d.MissSavings
	if d.RefreshCost > budget {
		return fmt.Sprintf("estimated refresh cost %.2f exceeds max_warm_cost_ratio %.3f x miss savings %.2f = %.2f", d.RefreshCost, econ.maxWarmCostRatio, d.MissSavings, budget)
	}
	return ""
}

// probeDenial returns "" when probe passes the economics gate, else a short
// denial reason.
func probeDenial(econ econCaps, in DecideInput, d Decision) string {
	if !in.Policy.Capabilities.ProbeEnabled() {
		return "probe not capable"
	}
	if in.BaseTokens < in.Policy.MinCacheTokens {
		return fmt.Sprintf("base tokens %d below min_cache_tokens %d", in.BaseTokens, in.Policy.MinCacheTokens)
	}
	probeMax := in.Policy.Capabilities.ProbeMaxTokensOrDefault(DefaultProbeMaxTokens)
	if in.BaseTokens > probeMax {
		return fmt.Sprintf("base tokens %d exceed probe_max_tokens %d", in.BaseTokens, probeMax)
	}
	if !d.DiscountKnown {
		return "pricing unknown (input or cache-read missing/non-positive)"
	}
	budget := econ.maxProbeCostRatio * d.ProbeSavings
	if d.ProbeCost > budget {
		return fmt.Sprintf("probe cost %.2f exceeds max_probe_cost_ratio %.3f x probe savings %.2f = %.2f", d.ProbeCost, econ.maxProbeCostRatio, d.ProbeSavings, budget)
	}
	return ""
}
