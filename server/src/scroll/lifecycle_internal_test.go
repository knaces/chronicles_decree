package scroll

import (
	"testing"
	"time"
)

// TestDeadEnginesArePruned pins the cache death TTL sweep: an expired engine is
// dropped on the next pull and recreated fresh, while a live engine (and one
// with death disabled) is kept.
func TestDeadEnginesArePruned(t *testing.T) {
	t.Parallel()
	m := &Manager{engines: map[engineKey]*Engine{}}
	deadKey := engineKey{chatID: 1, identity: "dead"}
	dead := &Engine{chatID: 1, identity: "dead", built: true, deathAt: time.Now().Add(-time.Hour).UnixMilli()}
	liveKey := engineKey{chatID: 1, identity: "live"}
	live := &Engine{chatID: 1, identity: "live", built: true}
	m.engines[deadKey] = dead
	m.engines[liveKey] = live

	if got := m.engineFor(1, connectionIdentity{key: "dead"}); got == dead {
		t.Fatal("expired engine was reused")
	}
	if got := m.engineFor(1, connectionIdentity{key: "live"}); got != live {
		t.Fatal("live engine was replaced")
	}
	if _, ok := m.engines[deadKey]; !ok {
		t.Fatal("fresh engine for the dead identity was not registered")
	}
}
