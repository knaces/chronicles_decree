package defaults

// EnsureBudget fills the arithmetic floor for a missing or partial budget.
//
// This is not a config owner: real profiles carry the materialized Scroll seed
// (C3) and this only applies when a side is absent or zero. The literals mirror
// the shipped `configs/scroll.json` values so a fixture built without the seed
// catalog still produces a sane plan; they are intentionally the only remaining
// code-side budget numbers.
func EnsureBudget(b Budget) Budget {
	if b.Mode == "" {
		b.Mode = "simple"
	}
	if b.Preset == "" {
		b.Preset = "balanced"
	}
	if b.Compression == "" {
		b.Compression = "middle"
	}
	if b.CurrentTurnPercent <= 0 && b.CurrentTurnTokens <= 0 {
		b.CurrentTurnPercent = 5
	}
	if b.RecentRounds <= 0 {
		b.RecentRounds = 4
	}
	if b.LorePercent <= 0 && b.LoreTokens <= 0 {
		b.LorePercent = 25
	}
	if b.LoreTransientPercent <= 0 {
		b.LoreTransientPercent = 40
	}
	if b.LoreAppendTokens <= 0 && b.LoreAppendPercent <= 0 {
		b.LoreAppendPercent = 10
	}
	if b.RampMin <= 0 {
		b.RampMin = 8192
	}
	if b.RampMax <= b.RampMin {
		b.RampMax = 65536
	}
	return b
}
