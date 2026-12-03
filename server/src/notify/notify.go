// Package notify is the in-process change bus for cross-cutting cache
// invalidation.
//
// Managers publish after a successful write; the space wires one subscriber
// (Scroll) and maps changes to `Notify`/`NotifyAll`. Route handlers never
// decide what to invalidate, so a new write path cannot forget it.
package notify

import "sync"

// Kind is the data family that changed.
type Kind string

const (
	KindCharacters Kind = "characters"
	KindPromptbook Kind = "promptbook"
	KindUniverses  Kind = "universes"
	KindProfile    Kind = "profile"
	KindLorebook   Kind = "lorebook"
	// KindConnections marks a connection write. Scroll rebuilds open engines
	// because a connection owns its budget and cache lifecycle.
	KindConnections Kind = "connections"
)

// Scope is which lorebook home changed (KindLorebook only).
type Scope string

const (
	ScopeUser     Scope = "user"
	ScopeUniverse Scope = "universe"
	ScopeChat     Scope = "chat"
)

// Action is what happened to a lorebook entry or book.
type Action string

const (
	ActionAdded    Action = "added"
	ActionUpdated  Action = "updated"
	ActionDeleted  Action = "deleted"
	ActionReplaced Action = "replaced"
	// ActionCompressed marks a rendering-text change that must replace the
	// baked reference, not append an update directive.
	ActionCompressed Action = "compressed"
)

// Change is one published change.
type Change struct {
	Kind Kind
	// Scope/Target/ChatID/RefID/Action describe lorebook changes: the home,
	// its id (book name or numeric chat id), the chat id for ScopeChat, the
	// stored entry id (0 for whole-book writes), and the action.
	Scope  Scope
	Target string
	ChatID int64
	RefID  int64
	Action Action
}

// PublishFunc is the manager-facing side of the bus.
type PublishFunc func(Change)

// Publisher is the embeddable manager side of the bus: managers hold one,
// receive the publish function from the space wiring, and emit after a
// successful write. A manager without a notifier stays a no-op (tests that
// do not care about invalidation need no wiring).
type Publisher struct {
	publish PublishFunc
}

// SetNotifier installs the bus publish function (nil disables publishing).
func (p *Publisher) SetNotifier(fn PublishFunc) { p.publish = fn }

// Emit publishes one change. Safe on a nil/unset publisher.
func (p *Publisher) Emit(c Change) {
	if p == nil || p.publish == nil {
		return
	}
	p.publish(c)
}

// Bus broadcasts changes to its subscribers in registration order.
type Bus struct {
	mu   sync.Mutex
	subs []func(Change)
}

// New builds an empty bus.
func New() *Bus { return &Bus{} }

// Subscribe registers a listener and returns its cancel function.
func (b *Bus) Subscribe(fn func(Change)) func() {
	if b == nil || fn == nil {
		return func() {}
	}
	b.mu.Lock()
	b.subs = append(b.subs, fn)
	index := len(b.subs) - 1
	b.mu.Unlock()
	return func() {
		b.mu.Lock()
		defer b.mu.Unlock()
		// Stable removal: mark nil so indexes stay valid for other cancels.
		if index < len(b.subs) {
			b.subs[index] = nil
		}
	}
}

// Publish delivers one change. Subscribers run outside the lock so a
// listener can publish or subscribe safely.
func (b *Bus) Publish(c Change) {
	if b == nil {
		return
	}
	b.mu.Lock()
	subs := make([]func(Change), 0, len(b.subs))
	for _, fn := range b.subs {
		if fn != nil {
			subs = append(subs, fn)
		}
	}
	b.mu.Unlock()
	for _, fn := range subs {
		fn(c)
	}
}
