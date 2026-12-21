package cachekeep

// Verdict classifies one warm-call outcome.
type Verdict string

const (
	VerdictHit          Verdict = "hit"
	VerdictMiss         Verdict = "miss"
	VerdictInconclusive Verdict = "inconclusive"
	VerdictError        Verdict = "error"
)

// Lifecycle is the scroll cache lifecycle effect of a warm-call outcome.
// mark-cold IS the compact action: it makes the next Pull perform the
// normal scroll rebuild/trim (no compressor, no provider call).
type Lifecycle string

const (
	LifecycleTouchWarm Lifecycle = "touch-warm"
	LifecycleMarkCold  Lifecycle = "mark-cold"
	LifecycleNone      Lifecycle = "none"
)

// Default cooldowns for no-signal and error outcomes. They are data, not
// provider logic; a later phase may tune them, but exported constants keep
// every caller consistent.
const (
	ShortCooldownSecs int64 = 30
	LongCooldownSecs  int64 = 600
)

// Usage is the normalized warm-call usage relevant to hit detection.
type Usage struct {
	// CacheReadTokens is the normalized cache-read token count; nil means
	// no cache usage fields were present in the response.
	CacheReadTokens *int64 `json:"cache_read_tokens,omitempty"`
}

// InterpretInput carries the outcome plus the profile's usage-hit-signal
// capability and the miss cooldown from the resolved economics.
type InterpretInput struct {
	Err              error
	Usage            Usage
	HitSignal        bool
	MissCooldownSecs int64
}

// Result is the interpretation: verdict, lifecycle effect, cooldown, and
// the never-retry flag.
type Result struct {
	Verdict      Verdict
	Lifecycle    Lifecycle
	CooldownSecs int64
	Retry        bool
}

// Interpret maps one warm-call outcome to lifecycle effects:
//   - error: no retry, short cooldown, no lifecycle change.
//   - hit (cache-read tokens > 0 and the hit signal is supported): touch warm.
//   - inconclusive (no cache usage fields present): no lifecycle change and a
//     long cooldown.
//   - miss (everything else): mark cold (compact) and apply the miss
//     cooldown.
func Interpret(in InterpretInput) Result {
	if in.Err != nil {
		return Result{Verdict: VerdictError, Lifecycle: LifecycleNone, CooldownSecs: ShortCooldownSecs}
	}
	if in.Usage.CacheReadTokens == nil {
		return Result{Verdict: VerdictInconclusive, Lifecycle: LifecycleNone, CooldownSecs: LongCooldownSecs}
	}
	if in.HitSignal && *in.Usage.CacheReadTokens > 0 {
		return Result{Verdict: VerdictHit, Lifecycle: LifecycleTouchWarm}
	}
	return Result{Verdict: VerdictMiss, Lifecycle: LifecycleMarkCold, CooldownSecs: in.MissCooldownSecs}
}
