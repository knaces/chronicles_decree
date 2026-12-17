// Package notify owns the in-process per-space pub/sub notify bus. Managers
// publish after committing; the bus never writes state.
package notify

import "sync"

// Event is one notification published on a topic.
type Event struct {
	Topic   string
	Payload any
}

// NotifyBufferSize is the per-subscriber channel buffer depth. Publish never
// blocks: events for a full subscriber channel are dropped.
const NotifyBufferSize = 32

type subscriber struct {
	ch   chan Event
	once sync.Once
}

func (s *subscriber) close() {
	s.once.Do(func() { close(s.ch) })
}

// Bus is an in-process per-space pub/sub bus. Managers publish after
// committing; the bus never writes state. Delivery is non-blocking and
// buffered per subscriber; unsubscribe and Close close subscriber channels.
type Bus struct {
	mu     sync.RWMutex
	subs   map[string]map[*subscriber]struct{}
	closed bool
}

// New creates an empty notify bus.
func New() *Bus {
	return &Bus{subs: make(map[string]map[*subscriber]struct{})}
}

// Subscribe returns a receive-only channel of events for topic and an
// idempotent unsubscribe function that removes the subscription and closes
// the channel. Subscribing to a closed bus returns an already-closed channel.
func (b *Bus) Subscribe(topic string) (<-chan Event, func()) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed {
		ch := make(chan Event)
		close(ch)
		return ch, func() {}
	}
	sub := &subscriber{ch: make(chan Event, NotifyBufferSize)}
	set := b.subs[topic]
	if set == nil {
		set = make(map[*subscriber]struct{})
		b.subs[topic] = set
	}
	set[sub] = struct{}{}
	var once sync.Once
	unsubscribe := func() {
		once.Do(func() {
			b.mu.Lock()
			defer b.mu.Unlock()
			if set, ok := b.subs[topic]; ok {
				delete(set, sub)
				if len(set) == 0 {
					delete(b.subs, topic)
				}
			}
			sub.close()
		})
	}
	return sub.ch, unsubscribe
}

// Publish delivers payload to every current subscriber of topic without
// blocking. A subscriber whose buffer is full misses the event. Publishing on
// a closed bus is a no-op.
func (b *Bus) Publish(topic string, payload any) {
	if b == nil {
		return
	}
	b.mu.RLock()
	defer b.mu.RUnlock()
	if b.closed {
		return
	}
	set := b.subs[topic]
	if len(set) == 0 {
		return
	}
	ev := Event{Topic: topic, Payload: payload}
	for sub := range set {
		select {
		case sub.ch <- ev:
		default:
		}
	}
}

// Close closes every subscriber channel and rejects future subscriptions. It
// is idempotent.
func (b *Bus) Close() {
	if b == nil {
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed {
		return
	}
	b.closed = true
	for _, set := range b.subs {
		for sub := range set {
			sub.close()
		}
	}
	b.subs = make(map[string]map[*subscriber]struct{})
}
