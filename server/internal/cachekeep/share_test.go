package cachekeep

import "testing"

func TestShareIsCheaper(t *testing.T) {
	compactAfter := []Band{{FromSecs: 0, UntilSecs: ptrInt64(300), Action: ActionNone}, {FromSecs: 300, Action: ActionCompact}}
	base := ShareInput{
		Policy: Policy{Bands: compactAfter, Pricing: Pricing{
			InputCostPerToken: ptrFloat64(1), CacheReadInputCostPerToken: ptrFloat64(0.1), CacheCreationInputCostPerToken: ptrFloat64(1.25)}},
		BillingMode: BillingPayG, CachedTokens: 20000, NewTokens: 800, SeparateTokens: 4000,
	}
	if !ShareIsCheaper(base) { // 2000 + 1000 < 4000
		t.Fatal("a cheap cached prefix was not shared")
	}
	for name, change := range map[string]func(*ShareInput){
		"long prefix":            func(in *ShareInput) { in.CachedTokens = 31000 },
		"idle too long":          func(in *ShareInput) { in.IdleSecs = 301 },
		"subscription":           func(in *ShareInput) { in.BillingMode = BillingSubscription },
		"too short to be cached": func(in *ShareInput) { in.Policy.MinCacheTokens = 20001 },
		"no read price":          func(in *ShareInput) { in.Policy.Pricing.CacheReadInputCostPerToken = nil },
	} {
		in := base
		change(&in)
		if ShareIsCheaper(in) {
			t.Errorf("%s: shared", name)
		}
	}
}
