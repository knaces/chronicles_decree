package cachekeep

import (
	"strings"
	"testing"
)

func TestResolvePrecedence(t *testing.T) {
	t.Parallel()
	cat := testCatalog()

	t.Run("first match in order", func(t *testing.T) {
		p := mustResolve(t, ResolveInput{Descriptor: dsDescriptor, Pricing: testPricing(), Catalog: cat})
		if p.ProfileID != "ds-disk" || p.Source != PolicySourceMatch {
			t.Fatalf("policy = %+v", p)
		}
	})
	t.Run("later match when earlier rejected", func(t *testing.T) {
		p := mustResolve(t, ResolveInput{Descriptor: mimoDescriptor, Pricing: testPricing(), Catalog: cat})
		if p.ProfileID != "mimo-hybrid" || p.Source != PolicySourceMatch {
			t.Fatalf("policy = %+v", p)
		}
	})
	t.Run("unmatched descriptor resolves the generic fallback profile", func(t *testing.T) {
		p := mustResolve(t, ResolveInput{Descriptor: unknownDescriptor, Pricing: testPricing(), Catalog: cat})
		if p.ProfileID != "generic-memory" {
			t.Fatalf("policy = %+v", p)
		}
		if p.Capabilities.ProbeMaxTokensOrDefault(0) != DefaultProbeMaxTokens {
			t.Fatalf("fallback probe_max_tokens = %d", p.Capabilities.ProbeMaxTokensOrDefault(0))
		}
	})
	t.Run("override profile wins over match", func(t *testing.T) {
		p := mustResolve(t, ResolveInput{
			Descriptor: dsDescriptor, Pricing: testPricing(), Catalog: cat,
			Override: &Override{Profile: "mimo-hybrid"},
		})
		if p.ProfileID != "mimo-hybrid" || p.Source != PolicySourceOverrideProfile {
			t.Fatalf("policy = %+v", p)
		}
	})
	t.Run("unknown override profile behaves as fallback and merges", func(t *testing.T) {
		ov := &Override{
			Profile: "nope",
			Bands:   []Band{{FromSecs: 0, Action: ActionCompact}},
		}
		p := mustResolve(t, ResolveInput{Descriptor: dsDescriptor, Pricing: testPricing(), Catalog: cat, Override: ov})
		if p.ProfileID != "generic-memory" || p.Source != PolicySourceFallback {
			t.Fatalf("policy = %+v", p)
		}
		if len(p.Bands) != 1 || p.Bands[0].Action != ActionCompact {
			t.Fatalf("override bands not merged: %+v", p.Bands)
		}
	})
	t.Run("fallback override applies when connection override empty", func(t *testing.T) {
		p := mustResolve(t, ResolveInput{
			Descriptor:       dsDescriptor,
			Pricing:          testPricing(),
			Catalog:          cat,
			Override:         &Override{},
			FallbackOverride: &Override{Profile: "mimo-hybrid"},
		})
		if p.ProfileID != "mimo-hybrid" || p.Source != PolicySourceOverrideProfile {
			t.Fatalf("policy = %+v", p)
		}
	})
	t.Run("connection override beats fallback override", func(t *testing.T) {
		p := mustResolve(t, ResolveInput{
			Descriptor:       dsDescriptor,
			Pricing:          testPricing(),
			Catalog:          cat,
			Override:         &Override{Profile: "mimo-hybrid"},
			FallbackOverride: &Override{Profile: "generic-memory"},
		})
		if p.ProfileID != "mimo-hybrid" {
			t.Fatalf("policy = %+v", p)
		}
	})
	t.Run("override merge keeps profile economics", func(t *testing.T) {
		ov := &Override{Economics: &Economics{MaxWarmCostRatio: ptrFloat64(3.0)}}
		p := mustResolve(t, ResolveInput{Descriptor: mimoDescriptor, Pricing: testPricing(), Catalog: cat, Override: ov})
		if got := p.Economics.MinRefreshDiscount; got == nil || *got != 0.5 {
			t.Fatalf("profile min_refresh_discount lost: %+v", p.Economics.MinRefreshDiscount)
		}
		if got := p.Economics.MaxWarmCostRatio; got == nil || *got != 3.0 {
			t.Fatalf("override max_warm_cost_ratio lost: %+v", p.Economics.MaxWarmCostRatio)
		}
	})
	t.Run("override capabilities merge partially", func(t *testing.T) {
		ov := &Override{Capabilities: &Capabilities{Refresh: ptrBool(true), ProbeMaxTokens: ptrInt64(500)}}
		p := mustResolve(t, ResolveInput{Descriptor: dsDescriptor, Pricing: testPricing(), Catalog: cat, Override: ov})
		if !p.Capabilities.RefreshEnabled() {
			t.Fatal("override refresh not merged")
		}
		if got := p.Capabilities.ProbeMaxTokensOrDefault(0); got != 500 {
			t.Fatalf("probe_max_tokens = %d, want override 500", got)
		}
		if !p.Capabilities.UsageHitSignalEnabled() {
			t.Fatal("profile usage_hit_signal lost")
		}
	})
	t.Run("override pricing merges over modelinfo pricing", func(t *testing.T) {
		pricing := testPricing()
		ov := &Override{Pricing: &Pricing{
			CacheReadInputCostPerToken: ptrFloat64(0.5),
			InputCostPerToken:          ptrFloat64(4.0),
		}}
		p := mustResolve(t, ResolveInput{Descriptor: dsDescriptor, Pricing: pricing, Catalog: cat, Override: ov})
		if got := p.Pricing.InputCostPerToken; got == nil || *got != 4.0 {
			t.Fatalf("override input lost: %+v", p.Pricing.InputCostPerToken)
		}
		if got := p.Pricing.CacheReadInputCostPerToken; got == nil || *got != 0.5 {
			t.Fatalf("override cache read lost: %+v", p.Pricing.CacheReadInputCostPerToken)
		}
		if got := p.Pricing.OutputCostPerToken; got == nil || *got != 2.0 {
			t.Fatalf("modelinfo output lost: %+v", p.Pricing.OutputCostPerToken)
		}
	})
	t.Run("override bands replace and validate", func(t *testing.T) {
		ov := &Override{Bands: []Band{
			{FromSecs: 0, UntilSecs: ptrInt64(60), Action: ActionProbe},
			{FromSecs: 60, Action: ActionCompact},
		}}
		p := mustResolve(t, ResolveInput{Descriptor: dsDescriptor, Pricing: testPricing(), Catalog: cat, Override: ov})
		if len(p.Bands) != 2 || p.Bands[1].Action != ActionCompact {
			t.Fatalf("bands = %+v", p.Bands)
		}
	})
	t.Run("override bands invalid fail loud", func(t *testing.T) {
		ov := &Override{Bands: []Band{
			{FromSecs: 100, UntilSecs: ptrInt64(50), Action: ActionProbe},
		}}
		_, err := Resolve(ResolveInput{Descriptor: dsDescriptor, Pricing: testPricing(), Catalog: cat, Override: ov})
		if err == nil || !strings.Contains(err.Error(), "until_secs") {
			t.Fatalf("err = %v", err)
		}
	})
	t.Run("negative pricing fails loud", func(t *testing.T) {
		pricing := testPricing()
		pricing.InputCostPerToken = ptrFloat64(-1)
		_, err := Resolve(ResolveInput{Descriptor: dsDescriptor, Pricing: pricing, Catalog: cat})
		if err == nil || !strings.Contains(err.Error(), "must not be negative") {
			t.Fatalf("err = %v", err)
		}
	})
	t.Run("catalog providers preserved", func(t *testing.T) {
		p := mustResolve(t, ResolveInput{Descriptor: dsDescriptor, Pricing: testPricing(), Catalog: cat})
		if len(p.CatalogProviders) != 1 || p.CatalogProviders[0] != "dsvendor" {
			t.Fatalf("catalog_providers = %v", p.CatalogProviders)
		}
	})
	t.Run("mechanism and block tokens carried", func(t *testing.T) {
		p := mustResolve(t, ResolveInput{Descriptor: dsDescriptor, Pricing: testPricing(), Catalog: cat})
		if p.Mechanism != MechanismDiskPrefix || p.BlockTokens != 64 {
			t.Fatalf("policy = %+v", p)
		}
	})
}

func TestResolveInvalidCatalog(t *testing.T) {
	t.Parallel()
	_, err := Resolve(ResolveInput{Catalog: Catalog{Profiles: []Profile{{ID: "a", Mechanism: MechanismNone}}, Fallback: "missing"}})
	if err == nil || !strings.Contains(err.Error(), "does not reference") {
		t.Fatalf("err = %v", err)
	}
}

func TestGoneAfterSecs(t *testing.T) {
	until := int64(480)
	for _, tc := range []struct {
		bands []Band
		want  int64
	}{
		{[]Band{{Action: ActionNone, UntilSecs: &until}, {FromSecs: 480, Action: ActionCompact}}, 480},
		{[]Band{{Action: ActionNone, UntilSecs: &until}, {FromSecs: 480, Action: ActionProbe}}, 0},
		{nil, 0},
	} {
		if got := (Policy{Bands: tc.bands}).GoneAfterSecs(); got != tc.want {
			t.Errorf("%+v = %d, want %d", tc.bands, got, tc.want)
		}
	}
}

// The reference's write price counts only where the model's details state none.
func TestReferenceWritePrice(t *testing.T) {
	catalog := Catalog{Profiles: []Profile{{ID: "a", Mechanism: MechanismAutoPrefix, WriteMultiplier: 1.25}}, Fallback: "a"}
	for name, tc := range map[string]struct {
		pricing Pricing
		want    float64
	}{
		"from the reference": {Pricing{InputCostPerToken: ptrFloat64(4)}, 5},
		"from the model":     {Pricing{InputCostPerToken: ptrFloat64(4), CacheCreationInputCostPerToken: ptrFloat64(8)}, 8},
	} {
		policy, err := Resolve(ResolveInput{Catalog: catalog, Pricing: tc.pricing})
		if err != nil || policy.Pricing.CacheCreationInputCostPerToken == nil || *policy.Pricing.CacheCreationInputCostPerToken != tc.want {
			t.Errorf("%s: %+v, %v", name, policy.Pricing, err)
		}
	}
}

func TestRefreshNeedsACacheablePrefix(t *testing.T) {
	policy := mimoPolicy(t)
	policy.MinCacheTokens = 1 << 40
	if d := decideFor(policy, 300, nil); d.Action != ActionNone {
		t.Fatalf("decision = %+v", d)
	}
}
