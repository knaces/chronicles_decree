package cachekeep

import (
	"testing"
	"time"
)

func TestIsActiveInteraction(t *testing.T) {
	t.Parallel()
	for _, kind := range []string{InteractionTyping, InteractionScroll, InteractionWheel, InteractionPointer, InteractionKey} {
		if !IsActiveInteraction(kind) {
			t.Fatalf("%q must count as active interaction", kind)
		}
	}
	for _, kind := range []string{InteractionNone, InteractionComposerFocus, "", "unknown"} {
		if IsActiveInteraction(kind) {
			t.Fatalf("%q must not count as active interaction", kind)
		}
	}
}

func TestPresenceCoordinatorActivePeerRules(t *testing.T) {
	t.Parallel()
	now := time.Unix(1700000000, 0)
	clock := now
	c := NewPresenceCoordinator(60, func() time.Time { return clock })

	if c.HasActivePeer("chat-1") {
		t.Fatal("empty coordinator reported an active peer")
	}
	// Hidden window never qualifies.
	c.Record("chat-1", "win-1", false, InteractionTyping)
	if c.HasActivePeer("chat-1") {
		t.Fatal("hidden window qualified")
	}
	// Visible but not interacting never qualifies.
	c.Record("chat-1", "win-1", true, InteractionNone)
	if c.HasActivePeer("chat-1") {
		t.Fatal("non-interaction window qualified")
	}
	// Composer focus alone never qualifies.
	c.Record("chat-1", "win-1", true, InteractionComposerFocus)
	if c.HasActivePeer("chat-1") {
		t.Fatal("composer focus qualified as interaction")
	}
	// Real interaction qualifies.
	c.Record("chat-1", "win-1", true, InteractionTyping)
	if !c.HasActivePeer("chat-1") {
		t.Fatal("visible interacting window did not qualify")
	}
	// A second hidden peer does not disqualify an active one.
	c.Record("chat-1", "win-2", false, InteractionNone)
	if !c.HasActivePeer("chat-1") {
		t.Fatal("hidden peer disqualified an active peer")
	}
	// A hidden peer in another chat never qualifies that chat.
	c.Record("chat-2", "win-3", false, InteractionTyping)
	if c.HasActivePeer("chat-2") {
		t.Fatal("hidden window qualified in another chat")
	}
}

func TestPresenceCoordinatorExpiry(t *testing.T) {
	t.Parallel()
	clock := time.Unix(1700000000, 0)
	c := NewPresenceCoordinator(60, func() time.Time { return clock })
	c.Record("chat-1", "win-1", true, InteractionTyping)
	if !c.HasActivePeer("chat-1") {
		t.Fatal("peer not active")
	}
	clock = clock.Add(61 * time.Second)
	if c.HasActivePeer("chat-1") {
		t.Fatal("expired peer still active")
	}
	// A fresh interaction after expiry qualifies again.
	c.Record("chat-1", "win-1", true, InteractionTyping)
	if !c.HasActivePeer("chat-1") {
		t.Fatal("peer not active after refresh")
	}
}

func TestPresenceCoordinatorClear(t *testing.T) {
	t.Parallel()
	clock := time.Unix(1700000000, 0)
	c := NewPresenceCoordinator(60, func() time.Time { return clock })
	c.Record("chat-1", "win-1", true, InteractionTyping)
	c.Record("chat-2", "win-2", true, InteractionTyping)
	c.ClearChat("chat-1")
	if c.HasActivePeer("chat-1") {
		t.Fatal("cleared chat still active")
	}
	if !c.HasActivePeer("chat-2") {
		t.Fatal("clearing one chat dropped another")
	}
	c.Clear()
	if c.HasActivePeer("chat-2") {
		t.Fatal("cleared coordinator still active")
	}
}
