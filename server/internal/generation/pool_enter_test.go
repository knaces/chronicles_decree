package generation

import (
	"context"
	"testing"
	"time"
)

// TestEnterPoolHoldsRetriesToTheLoweredLimit proves a refusal makes the next
// attempt wait for room instead of keeping the place it had.
func TestEnterPoolHoldsRetriesToTheLoweredLimit(t *testing.T) {
	settings := defaultProfileSettings()
	env := newTestEnv(t, envConfig{settings: &settings})
	m := env.mgr
	ctx := context.Background()
	enter := func() <-chan func() {
		out := make(chan func(), 1)
		go func() {
			if leave, err := m.EnterPool(ctx, "ident"); err == nil {
				out <- leave
			}
		}()
		return out
	}
	get := func(ch <-chan func()) func() {
		t.Helper()
		select {
		case leave := <-ch:
			return leave
		case <-time.After(5 * time.Second):
			t.Fatal("never entered the pool")
			return nil
		}
	}
	first, refused := get(enter()), get(enter())
	m.NoteThrottle("ident", time.Second, false) // two in flight: limit 1
	refused()
	retry := enter()
	env.clock.Advance(10 * time.Second) // the cooldown is over, the other call is not
	select {
	case <-retry:
		t.Fatal("retry entered above the lowered limit")
	case <-time.After(1200 * time.Millisecond):
	}
	first()
	get(retry)()
}
