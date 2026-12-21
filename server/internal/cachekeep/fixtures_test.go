package cachekeep

import "testing"

// testCatalog builds the inline reference fixture set: a disk-prefix style
// provider profile, a hybrid refresh/probe profile, and the generic-memory
// fallback. All provider/model tokens here live in test data only.
func testCatalog() Catalog {
	return Catalog{
		Profiles: []Profile{
			{
				ID:        "ds-disk",
				Match:     &Matcher{HostPatterns: []string{"*.dsvendor.com"}, ModelPatterns: []string{"ds-*"}},
				Mechanism: MechanismDiskPrefix,
				Bands: []Band{
					{FromSecs: 0, UntilSecs: ptrInt64(3600), Action: ActionNone},
					{FromSecs: 3600, UntilSecs: ptrInt64(86400), Action: ActionProbe},
					{FromSecs: 86400, Action: ActionCompact},
				},
				Capabilities: Capabilities{
					Probe:          ptrBool(true),
					UsageHitSignal: ptrBool(true),
					ProbeMaxTokens: ptrInt64(2000),
				},
				BlockTokens:      64,
				Economics:        Economics{MaxProbeCostRatio: ptrFloat64(0.5)},
				CatalogProviders: []string{"dsvendor"},
			},
			{
				ID:        "mimo-hybrid",
				Match:     &Matcher{ModelPatterns: []string{"*mimo*"}},
				Mechanism: MechanismAutoPrefix,
				Bands: []Band{
					{FromSecs: 0, UntilSecs: ptrInt64(240), Action: ActionNone},
					{FromSecs: 240, UntilSecs: ptrInt64(900), Action: ActionRefresh},
					{FromSecs: 900, Action: ActionProbe},
				},
				Capabilities: Capabilities{
					Probe:          ptrBool(true),
					Refresh:        ptrBool(true),
					UsageHitSignal: ptrBool(true),
					ProbeMaxTokens: ptrInt64(2000),
				},
				Economics: Economics{
					MinRefreshDiscount:        ptrFloat64(0.5),
					MaxRefreshWriteMultiplier: ptrFloat64(1.0),
					MaxWarmCostRatio:          ptrFloat64(2.0),
					MaxProbeCostRatio:         ptrFloat64(0.5),
					MissCooldownSecs:          ptrInt64(120),
				},
				CatalogProviders: []string{"mimovendor"},
			},
			{
				ID:        "generic-memory",
				Mechanism: MechanismAutoPrefix,
				Bands: []Band{
					{FromSecs: 0, UntilSecs: ptrInt64(240), Action: ActionNone},
					{FromSecs: 240, UntilSecs: ptrInt64(480), Action: ActionProbe},
					{FromSecs: 480, Action: ActionCompact},
				},
				Capabilities: Capabilities{
					Probe:          ptrBool(true),
					UsageHitSignal: ptrBool(true),
				},
				Economics: Economics{MaxProbeCostRatio: ptrFloat64(1.0)},
			},
		},
		Fallback: "generic-memory",
	}
}

// testPricing is a clean binary-exact price set: input 1.0, cache-read 0.25
// (discount 0.75), no cache-creation price.
func testPricing() Pricing {
	return Pricing{
		InputCostPerToken:          ptrFloat64(1.0),
		OutputCostPerToken:         ptrFloat64(2.0),
		CacheReadInputCostPerToken: ptrFloat64(0.25),
	}
}

func ptrBool(v bool) *bool          { return &v }
func ptrInt64(v int64) *int64       { return &v }
func ptrFloat64(v float64) *float64 { return &v }

func mustResolve(t *testing.T, in ResolveInput) Policy {
	t.Helper()
	p, err := Resolve(in)
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}
	return p
}

// resolveProfile resolves one fixture profile by descriptor for decision
// tests; overrides and pricing are optional.
func resolveProfile(t *testing.T, cat Catalog, d Descriptor, pricing Pricing, ov *Override) Policy {
	t.Helper()
	return mustResolve(t, ResolveInput{Descriptor: d, Pricing: pricing, Override: ov, Catalog: cat})
}

func decideFor(p Policy, idle int64, mutate func(*DecideInput)) Decision {
	in := DecideInput{
		IdleSecs:     idle,
		ActiveIntent: true,
		EntryState:   EntryStateWarm,
		BillingMode:  BillingPayG,
		Keepalive:    KeepaliveAuto,
		Policy:       p,
		BaseTokens:   512,
		PrefixTokens: 4096,
	}
	if mutate != nil {
		mutate(&in)
	}
	return Decide(in)
}

var (
	dsDescriptor   = Descriptor{Protocol: "genericproto", Endpoint: "api.dsvendor.com", Model: "ds-chat"}
	mimoDescriptor = Descriptor{Protocol: "genericproto", Endpoint: "gateway.example.com", Model: "mimo-x"}
	// No fixture matcher accepts this descriptor.
	unknownDescriptor = Descriptor{Protocol: "genericproto", Endpoint: "other.example.com", Model: "plain-model"}
)
