package cachekeep

// ShareInput compares a prompt that reuses a cached prefix with a shorter
// prompt of its own.
type ShareInput struct {
	Policy         Policy
	BillingMode    BillingMode
	IdleSecs       int64 // since the provider last saw the prefix
	CachedTokens   int64
	NewTokens      int64
	SeparateTokens int64
}

// ShareIsCheaper reports whether the reusing prompt costs less. It is false
// when cached tokens bill in full, a price is unknown, or the prefix is
// too short for the cache or has probably left it.
func ShareIsCheaper(in ShareInput) bool {
	if in.BillingMode != BillingPayG || in.CachedTokens < in.Policy.MinCacheTokens {
		return false
	}
	if _, band, ok := selectBand(in.Policy.Bands, in.IdleSecs); ok && band.Action == ActionCompact {
		return false
	}
	input, okIn := positiveInput(in.Policy.Pricing)
	read, okRead := positiveCacheRead(in.Policy.Pricing)
	if !okIn || !okRead {
		return false
	}
	shared := float64(in.CachedTokens)*read + float64(in.NewTokens)*cacheCreationRate(in.Policy.Pricing)
	return shared < float64(in.SeparateTokens)*input
}
