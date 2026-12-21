package cachekeep

import "testing"

func TestInterpret(t *testing.T) {
	t.Parallel()
	tokens := int64(2048)
	zero := int64(0)
	cases := []struct {
		name         string
		in           InterpretInput
		wantVerdict  Verdict
		wantCycle    Lifecycle
		wantCooldown int64
	}{
		{
			name:        "hit touches warm",
			in:          InterpretInput{Usage: Usage{CacheReadTokens: &tokens}, HitSignal: true},
			wantVerdict: VerdictHit, wantCycle: LifecycleTouchWarm,
		},
		{
			name:        "zero cache-read is a miss",
			in:          InterpretInput{Usage: Usage{CacheReadTokens: &zero}, HitSignal: true, MissCooldownSecs: 120},
			wantVerdict: VerdictMiss, wantCycle: LifecycleMarkCold, wantCooldown: 120,
		},
		{
			name:        "unsupported signal with zero tokens is a miss",
			in:          InterpretInput{Usage: Usage{CacheReadTokens: &zero}, HitSignal: false},
			wantVerdict: VerdictMiss, wantCycle: LifecycleMarkCold,
		},
		{
			name:        "no cache usage fields is inconclusive",
			in:          InterpretInput{Usage: Usage{}, HitSignal: true},
			wantVerdict: VerdictInconclusive, wantCycle: LifecycleNone, wantCooldown: LongCooldownSecs,
		},
		{
			name:        "error never retries with short cooldown",
			in:          InterpretInput{Err: errStub{}, HitSignal: true},
			wantVerdict: VerdictError, wantCycle: LifecycleNone, wantCooldown: ShortCooldownSecs,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := Interpret(tc.in)
			if got.Verdict != tc.wantVerdict || got.Lifecycle != tc.wantCycle || got.CooldownSecs != tc.wantCooldown {
				t.Fatalf("result = %+v", got)
			}
			if got.Retry {
				t.Fatalf("result = %+v", got)
			}
		})
	}
}

type errStub struct{}

func (errStub) Error() string { return "upstream failure" }
