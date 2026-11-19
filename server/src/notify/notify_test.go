package notify_test

import (
	"testing"

	"chronicles-decree/server/src/notify"
)

func TestBusPublishAndCancel(t *testing.T) {
	bus := notify.New()
	var got []notify.Change
	bus.Subscribe(func(c notify.Change) { got = append(got, c) })
	cancel := bus.Subscribe(func(c notify.Change) { got = append(got, c) })

	bus.Publish(notify.Change{Kind: notify.KindProfile})
	if len(got) != 2 {
		t.Fatalf("deliveries = %d, want 2", len(got))
	}
	cancel()
	bus.Publish(notify.Change{Kind: notify.KindPromptbook})
	if len(got) != 3 {
		t.Fatalf("after cancel = %d, want 3", len(got))
	}
}

func TestBusNilSafety(t *testing.T) {
	var bus *notify.Bus
	bus.Publish(notify.Change{Kind: notify.KindProfile})
	cancel := bus.Subscribe(func(notify.Change) {})
	cancel()
}

func TestBusCancelIsStable(t *testing.T) {
	bus := notify.New()
	var a, b int
	cancelA := bus.Subscribe(func(notify.Change) { a++ })
	bus.Subscribe(func(notify.Change) { b++ })
	cancelA()
	bus.Publish(notify.Change{})
	if a != 0 || b != 1 {
		t.Fatalf("a=%d b=%d, want a=0 b=1", a, b)
	}
}
