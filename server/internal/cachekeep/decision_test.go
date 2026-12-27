package cachekeep

import (
	"slices"
	"strings"
	"testing"
)

// dsPolicy resolves the disk-prefix profile with the shared test pricing.
func dsPolicy(t *testing.T) Policy {
	t.Helper()
	return resolveProfile(t, testCatalog(), dsDescriptor, testPricing(), nil)
}

func mimoPolicy(t *testing.T) Policy {
	t.Helper()
	return resolveProfile(t, testCatalog(), mimoDescriptor, testPricing(), nil)
}

func genericPolicy(t *testing.T) Policy {
	t.Helper()
	return resolveProfile(t, testCatalog(), unknownDescriptor, testPricing(), nil)
}

func TestDecideBandMatrix(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name      string
		policy    func(t *testing.T) Policy
		idle      int64
		want      Action
		wantBand  Action
		bandIndex int
		openEnded bool
	}{
		{"disk none below 1h", dsPolicy, 1800, ActionNone, ActionNone, 0, false},
		{"disk probe 1-24h", dsPolicy, 7200, ActionProbe, ActionProbe, 1, false},
		{"disk compact above 24h", dsPolicy, 100000, ActionCompact, ActionCompact, 2, true},
		{"hybrid none below 240s", mimoPolicy, 100, ActionNone, ActionNone, 0, false},
		{"hybrid refresh 240-900s", mimoPolicy, 300, ActionRefresh, ActionRefresh, 1, false},
		{"hybrid probe above 900s", mimoPolicy, 1000, ActionProbe, ActionProbe, 2, true},
		{"generic none", genericPolicy, 100, ActionNone, ActionNone, 0, false},
		{"generic probe", genericPolicy, 300, ActionProbe, ActionProbe, 1, false},
		{"generic compact", genericPolicy, 600, ActionCompact, ActionCompact, 2, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			p := tc.policy(t)
			d := decideFor(p, tc.idle, nil)
			if d.Action != tc.want || d.BandAction != tc.wantBand || d.BandIndex != tc.bandIndex || d.BandOpenEnded != tc.openEnded {
				t.Fatalf("decision = %+v", d)
			}
			if d.Reason == "" {
				t.Fatal("reason missing")
			}
		})
	}
}

func TestDecideBandGapResolvesNone(t *testing.T) {
	t.Parallel()
	cat := testCatalog()
	cat.Profiles[2].Bands = []Band{
		{FromSecs: 0, UntilSecs: ptrInt64(100), Action: ActionNone},
		{FromSecs: 200, UntilSecs: ptrInt64(300), Action: ActionProbe},
	}
	p := mustResolve(t, ResolveInput{Descriptor: unknownDescriptor, Pricing: testPricing(), Catalog: cat})
	if d := decideFor(p, 150, nil); d.Action != ActionNone {
		t.Fatalf("gap decision = %+v", d)
	}
	if d := decideFor(p, 350, nil); d.Action != ActionNone {
		t.Fatalf("post-band decision = %+v", d)
	}
}

func TestDecideNoRefreshForDiskProfile(t *testing.T) {
	t.Parallel()
	// Even when an override adds a refresh band and refresh capability, the
	// disk-prefix profile never refreshes: the default (unset) warm-cost
	// budget is zero, so refresh fails closed and falls back to probe.
	ov := &Override{
		Bands:        []Band{{FromSecs: 3600, UntilSecs: ptrInt64(86400), Action: ActionRefresh}},
		Capabilities: &Capabilities{Refresh: ptrBool(true)},
	}
	p := resolveProfile(t, testCatalog(), dsDescriptor, testPricing(), ov)
	d := decideFor(p, 7200, nil)
	if d.Action != ActionProbe {
		t.Fatalf("decision = %+v", d)
	}
	found := false
	for _, denial := range d.Denied {
		if strings.HasPrefix(denial, "refresh:") {
			found = true
		}
	}
	if !found {
		t.Fatalf("refresh denial missing: %+v", d.Denied)
	}
}

// Without a lower price for cached input a warm call saves nothing, whatever
// the caps say and whatever writing the cache costs.
func TestDecideNeverPaysWithoutDiscount(t *testing.T) {
	t.Parallel()
	open := &Override{Economics: &Economics{
		MinRefreshDiscount: ptrFloat64(0), MaxRefreshWriteMultiplier: ptrFloat64(10),
		MaxWarmCostRatio: ptrFloat64(10), MaxProbeCostRatio: ptrFloat64(10),
	}}
	for _, read := range []float64{1.0, 1.5} {
		pricing := testPricing()
		pricing.CacheReadInputCostPerToken = &read
		pricing.CacheCreationInputCostPerToken = ptrFloat64(1.0)
		p := resolveProfile(t, testCatalog(), mimoDescriptor, pricing, open)
		for _, idle := range []int64{300, 1000} { // refresh band, probe band
			if d := decideFor(p, idle, nil); d.Action != ActionNone || !slices.Contains(d.Denied, "no-discount") {
				t.Fatalf("read %v idle %d: %+v", read, idle, d)
			}
		}
	}
}

func TestDecideHybridRefreshEconomics(t *testing.T) {
	t.Parallel()
	// discount 0.75 >= 0.5, write multiplier 0 (no creation price) <= 1.0,
	// refresh cost 4096 <= 2.0 x miss savings 3072 = 6144.
	p := mimoPolicy(t)
	if d := decideFor(p, 300, nil); d.Action != ActionRefresh {
		t.Fatalf("decision = %+v", d)
	}
	// Tighter warm-cost budget denies refresh; denied refresh falls back to
	// probe when probe is capable and affordable.
	ov := &Override{Economics: &Economics{MaxWarmCostRatio: ptrFloat64(1.0)}}
	tight := resolveProfile(t, testCatalog(), mimoDescriptor, testPricing(), ov)
	if d := decideFor(tight, 300, nil); d.Action != ActionProbe {
		t.Fatalf("denied refresh decision = %+v", d)
	}
	// Discount too small denies refresh -> probe.
	pricing := testPricing()
	pricing.CacheReadInputCostPerToken = ptrFloat64(0.75) // discount 0.25 < 0.5
	small := resolveProfile(t, testCatalog(), mimoDescriptor, pricing, nil)
	if d := decideFor(small, 300, nil); d.Action != ActionProbe {
		t.Fatalf("small discount decision = %+v", d)
	}
	// A cache-creation price above the tolerated write multiplier denies
	// refresh -> probe.
	pricing = testPricing()
	pricing.CacheCreationInputCostPerToken = ptrFloat64(2.0) // multiplier 2.0 > 1.0
	priced := resolveProfile(t, testCatalog(), mimoDescriptor, pricing, nil)
	d := decideFor(priced, 300, nil)
	if d.Action != ActionProbe {
		t.Fatalf("write multiplier decision = %+v", d)
	}
	if d.WriteMultiplier != 2.0 || d.RefreshCost != 8192 || d.MissSavings != 11264 {
		t.Fatalf("diagnostics = %+v", d)
	}
}

func TestDecideFailClosed(t *testing.T) {
	t.Parallel()
	t.Run("missing pricing denies probe and refresh", func(t *testing.T) {
		for _, idle := range []int64{300, 7200} {
			p := resolveProfile(t, testCatalog(), dsDescriptor, Pricing{}, nil)
			d := decideFor(p, idle, nil)
			if d.Action != ActionNone {
				t.Fatalf("idle %d: decision = %+v", idle, d)
			}
			if d.DiscountKnown {
				t.Fatalf("idle %d: discount should be unknown: %+v", idle, d)
			}
		}
	})
	t.Run("non-positive input denies", func(t *testing.T) {
		pricing := testPricing()
		pricing.InputCostPerToken = ptrFloat64(0)
		p := resolveProfile(t, testCatalog(), dsDescriptor, pricing, nil)
		if d := decideFor(p, 7200, nil); d.Action != ActionNone {
			t.Fatalf("decision = %+v", d)
		}
	})
	t.Run("probe not capable denies", func(t *testing.T) {
		cat := testCatalog()
		cat.Profiles[0].Capabilities.Probe = ptrBool(false)
		p := resolveProfile(t, cat, dsDescriptor, testPricing(), nil)
		if d := decideFor(p, 7200, nil); d.Action != ActionNone {
			t.Fatalf("decision = %+v", d)
		}
	})
	t.Run("base tokens over probe_max_tokens denies", func(t *testing.T) {
		p := dsPolicy(t)
		d := decideFor(p, 7200, func(in *DecideInput) { in.BaseTokens = 3000 })
		if d.Action != ActionNone {
			t.Fatalf("decision = %+v", d)
		}
	})
	t.Run("probe cost ratio denies", func(t *testing.T) {
		pricing := testPricing()
		pricing.CacheReadInputCostPerToken = ptrFloat64(0.99) // savings tiny
		p := resolveProfile(t, testCatalog(), dsDescriptor, pricing, nil)
		d := decideFor(p, 7200, nil)
		if d.Action != ActionNone {
			t.Fatalf("decision = %+v", d)
		}
	})
}

func TestDecideBillingAndKeepalive(t *testing.T) {
	t.Parallel()
	t.Run("subscription turns paid bands into compact", func(t *testing.T) {
		for _, tc := range []struct {
			policy func(t *testing.T) Policy
			idle   int64
		}{
			{dsPolicy, 7200},
			{mimoPolicy, 300},
		} {
			d := decideFor(tc.policy(t), tc.idle, func(in *DecideInput) { in.BillingMode = BillingSubscription })
			if d.Action != ActionCompact {
				t.Fatalf("idle %d: decision = %+v", tc.idle, d)
			}
		}
	})
	t.Run("subscription keeps none and compact bands", func(t *testing.T) {
		d := decideFor(dsPolicy(t), 1800, func(in *DecideInput) { in.BillingMode = BillingSubscription })
		if d.Action != ActionNone {
			t.Fatalf("decision = %+v", d)
		}
		d = decideFor(dsPolicy(t), 100000, func(in *DecideInput) { in.BillingMode = BillingSubscription })
		if d.Action != ActionCompact {
			t.Fatalf("decision = %+v", d)
		}
	})
	t.Run("unknown billing mode fails closed to subscription", func(t *testing.T) {
		d := decideFor(dsPolicy(t), 7200, func(in *DecideInput) { in.BillingMode = "bogus" })
		if d.Action != ActionCompact {
			t.Fatalf("decision = %+v", d)
		}
	})
	t.Run("keepalive off forces none", func(t *testing.T) {
		for _, idle := range []int64{300, 7200, 100000} {
			d := decideFor(dsPolicy(t), idle, func(in *DecideInput) { in.Keepalive = KeepaliveOff })
			if d.Action != ActionNone {
				t.Fatalf("idle %d: decision = %+v", idle, d)
			}
		}
	})
	t.Run("unknown keepalive fails closed", func(t *testing.T) {
		d := decideFor(dsPolicy(t), 7200, func(in *DecideInput) { in.Keepalive = "maybe" })
		if d.Action != ActionNone {
			t.Fatalf("decision = %+v", d)
		}
	})
}

func TestDecideSafetyGates(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name   string
		ov     *Override
		mutate func(*DecideInput)
	}{
		{"no active intent", nil, func(in *DecideInput) { in.ActiveIntent = false }},
		{"single flight busy", nil, func(in *DecideInput) { in.SingleFlightBusy = true }},
		{"lock conflict", nil, func(in *DecideInput) { in.LockConflict = true }},
		{"min interval", &Override{Economics: &Economics{MinIntervalSecs: ptrInt64(120)}},
			func(in *DecideInput) { v := int64(10); in.SecsSinceLastCall = &v }},
		{"miss cooldown", nil, func(in *DecideInput) { v := int64(60); in.SecsSinceMiss = &v }},
		{"max calls per hour", &Override{Economics: &Economics{MaxCallsPerHour: ptrInt64(100)}},
			func(in *DecideInput) { in.CallsLastHour = 100 }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			p := resolveProfile(t, testCatalog(), mimoDescriptor, testPricing(), tc.ov)
			d := decideFor(p, 300, tc.mutate)
			if d.Action != ActionNone || len(d.Denied) == 0 {
				t.Fatalf("decision = %+v", d)
			}
		})
	}
	t.Run("gates pass inside limits", func(t *testing.T) {
		p := mimoPolicy(t)
		d := decideFor(p, 300, func(in *DecideInput) {
			v := int64(120)
			m := int64(120)
			in.SecsSinceLastCall = &v
			in.SecsSinceMiss = &m
			in.CallsLastHour = 5
		})
		if d.Action != ActionRefresh {
			t.Fatalf("decision = %+v", d)
		}
	})
	t.Run("cold entry skips paid calls", func(t *testing.T) {
		d := decideFor(mimoPolicy(t), 300, func(in *DecideInput) { in.EntryState = EntryStateCold })
		if d.Action != ActionNone {
			t.Fatalf("decision = %+v", d)
		}
	})
	t.Run("unknown entry state proceeds", func(t *testing.T) {
		d := decideFor(dsPolicy(t), 7200, func(in *DecideInput) { in.EntryState = EntryStateUnknown })
		if d.Action != ActionProbe {
			t.Fatalf("decision = %+v", d)
		}
	})
}
