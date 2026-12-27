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
	// PromptTokens is the size of the warm call as the provider counted it.
	PromptTokens int64 `json:"prompt_tokens,omitempty"`
}

// InterpretInput carries the outcome plus the profile's usage-hit-signal
// capability and the miss cooldown from the resolved economics.
type InterpretInput struct {
	Err error
	// Action is the warm call that was made: probe or refresh.
	Action Action
	// StartSent says that a probe's text was sent on its own before. Some
	// caches keep whole requests only and never find a shorter start.
	StartSent bool
	// BlockTokens is the step in which the provider caches; 0 is unknown.
	BlockTokens      int64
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
//   - inconclusive (no cache usage fields, a probe the cache holds only in
//     part, or a miss of a start that was never sent on its own): no lifecycle change and a long cooldown.
//   - hit: touch warm.
//   - miss of a probe: mark cold (compact) and apply the miss cooldown.
//   - miss of a refresh: the call has just stored the whole prefix again, so
//     touch warm; the cooldown keeps a cache that forgets from being renewed
//     over and over.
func Interpret(in InterpretInput) Result {
	if in.Err != nil {
		return Result{Verdict: VerdictError, Lifecycle: LifecycleNone, CooldownSecs: ShortCooldownSecs}
	}
	if in.Usage.CacheReadTokens == nil {
		return Result{Verdict: VerdictInconclusive, Lifecycle: LifecycleNone, CooldownSecs: LongCooldownSecs}
	}
	read := *in.Usage.CacheReadTokens
	if in.Action == ActionRefresh {
		if in.HitSignal && read > 0 {
			return Result{Verdict: VerdictHit, Lifecycle: LifecycleTouchWarm}
		}
		return Result{Verdict: VerdictMiss, Lifecycle: LifecycleTouchWarm, CooldownSecs: in.MissCooldownSecs}
	}
	switch {
	case read <= 0 && in.StartSent:
		return Result{Verdict: VerdictMiss, Lifecycle: LifecycleMarkCold, CooldownSecs: in.MissCooldownSecs}
	case in.HitSignal && read > 0 && coversWholeBlocks(read, in.Usage.PromptTokens, in.BlockTokens):
		return Result{Verdict: VerdictHit, Lifecycle: LifecycleTouchWarm}
	}
	return Result{Verdict: VerdictInconclusive, Lifecycle: LifecycleNone, CooldownSecs: LongCooldownSecs}
}

// coversWholeBlocks reports whether a cache read holds every whole block of a
// request. The last block is never full, and the one before it may hold the
// chat template's closing tokens. Without a known block size, half of the
// request has to be there.
func coversWholeBlocks(read, prompt, block int64) bool {
	if block <= 0 {
		return 2*read >= prompt
	}
	return read > prompt-2*block
}
