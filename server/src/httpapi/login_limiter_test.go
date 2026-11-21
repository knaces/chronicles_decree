package httpapi

import (
	"fmt"
	"testing"
	"time"
)

func newLoginLimiter() *globalHandlers {
	return &globalHandlers{attempts: map[string]*loginAttempt{}}
}

func TestLoginLimiterBlocksAfterLimit(t *testing.T) {
	h := newLoginLimiter()
	key := "alice|127.0.0.1"
	for i := 0; i < loginAttemptLimit; i++ {
		if !h.allowLogin(key) {
			t.Fatalf("blocked before attempt %d", i+1)
		}
		h.failLogin(key)
	}
	if h.allowLogin(key) {
		t.Fatal("allowed after the limit")
	}
	h.clearLogin(key)
	if !h.allowLogin(key) {
		t.Fatal("not allowed after a successful login cleared the entry")
	}
}

func TestLoginLimiterDropsExpiredEntry(t *testing.T) {
	h := newLoginLimiter()
	key := "bob|127.0.0.1"
	h.mu.Lock()
	h.attempts[key] = &loginAttempt{count: loginAttemptLimit, reset: time.Now().Add(-time.Second)}
	h.mu.Unlock()

	if !h.allowLogin(key) {
		t.Fatal("expired attempt still blocks login")
	}
	h.mu.Lock()
	_, exists := h.attempts[key]
	h.mu.Unlock()
	if exists {
		t.Fatal("expired entry was not removed")
	}
}

func TestLoginLimiterMapIsBounded(t *testing.T) {
	h := newLoginLimiter()
	for i := 0; i < loginAttemptsMax+200; i++ {
		h.failLogin(fmt.Sprintf("user-%d|10.0.0.%d", i, i%255))
	}
	h.mu.Lock()
	size := len(h.attempts)
	h.mu.Unlock()
	if size > loginAttemptsMax {
		t.Fatalf("attempts map = %d, want <= %d", size, loginAttemptsMax)
	}
}
