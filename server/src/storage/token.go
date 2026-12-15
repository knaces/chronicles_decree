package storage

import (
	"sync"
	"time"
)

var (
	tokenMu   sync.Mutex
	lastToken time.Time
)

// writeToken returns the sub-second RFC3339Nano compare token stamped by every
// editor-facing write. Call it per write: it is the row's change token, so a
// value captured once at process start would never bump. The wall clock can
// stand still between two writes inside one tick, so the token is clamped to at
// least one nanosecond past the previous one: two writes are always ordered and
// distinguishable.
func writeToken() string {
	tokenMu.Lock()
	defer tokenMu.Unlock()
	now := time.Now().UTC()
	if !now.After(lastToken) {
		now = lastToken.Add(time.Nanosecond)
	}
	lastToken = now
	return now.Format(time.RFC3339Nano)
}

// WriteToken is the exported form of writeToken for packages that own their
// own token column (the universe card envelope lives in the card JSON, not the
// universe table). It returns the same process-wide strictly increasing value,
// so a bare time.Now() can never repeat on a coarse timer tick.
func WriteToken() string { return writeToken() }
