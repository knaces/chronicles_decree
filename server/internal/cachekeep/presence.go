package cachekeep

import (
	"strings"
	"sync"
	"time"
)

// Interaction kinds a window can report for one chat.
const (
	InteractionNone          = "none"
	InteractionTyping        = "typing"
	InteractionScroll        = "scroll"
	InteractionWheel         = "wheel"
	InteractionPointer       = "pointer"
	InteractionKey           = "key"
	InteractionComposerFocus = "composer-focus"
)

// DefaultActivityWindowSecs is the presence expiry window used when no
// override is configured.
const DefaultActivityWindowSecs = 60

// IsActiveInteraction reports whether an interaction kind counts as recent
// user interaction. Composer focus alone never qualifies: it is focus, not
// interaction.
func IsActiveInteraction(kind string) bool {
	switch strings.ToLower(strings.TrimSpace(kind)) {
	case InteractionTyping, InteractionScroll, InteractionWheel, InteractionPointer, InteractionKey:
		return true
	default:
		return false
	}
}

// PresencePeer is one window's reported activity for one chat.
type PresencePeer struct {
	WindowID     string
	Visible      bool
	Interaction  string
	LastIntentAt int64
}

// Active reports whether the peer is visible, recently interacting, and
// within the activity window.
func (p PresencePeer) Active(now int64, windowMs int64) bool {
	if !p.Visible || !IsActiveInteraction(p.Interaction) {
		return false
	}
	if windowMs <= 0 {
		return true
	}
	return now-p.LastIntentAt <= windowMs
}

// PresenceCoordinator tracks per-chat window presence for one space. Peers are
// in-memory only: there is no durable presence state, feed, or row. Any peer
// that is visible and recently interacting qualifies the chat; there is no
// leader election and no peer preference.
type PresenceCoordinator struct {
	mu       sync.Mutex
	peers    map[string]map[string]PresencePeer
	clock    func() time.Time
	windowMs int64
}

// NewPresenceCoordinator builds a coordinator with the given activity window in
// seconds (0 uses the default).
func NewPresenceCoordinator(windowSecs int, clock func() time.Time) *PresenceCoordinator {
	if windowSecs <= 0 {
		windowSecs = DefaultActivityWindowSecs
	}
	if clock == nil {
		clock = time.Now
	}
	return &PresenceCoordinator{
		peers:    make(map[string]map[string]PresencePeer),
		clock:    clock,
		windowMs: int64(windowSecs) * 1000,
	}
}

// WindowMs is the activity window in milliseconds.
func (c *PresenceCoordinator) WindowMs() int64 { return c.windowMs }

// Record stores or refreshes one window's presence for one chat. A hidden
// window or a non-interaction report clears that peer's active state; the
// peer's last-seen time is still refreshed so a later interaction qualifies
// immediately.
func (c *PresenceCoordinator) Record(chatID, windowID string, visible bool, interaction string) {
	chatID = strings.TrimSpace(chatID)
	windowID = strings.TrimSpace(windowID)
	if chatID == "" || windowID == "" {
		return
	}
	interaction = strings.ToLower(strings.TrimSpace(interaction))
	if interaction == "" {
		interaction = InteractionNone
	}
	now := c.clock().UnixMilli()
	c.mu.Lock()
	defer c.mu.Unlock()
	windows := c.peers[chatID]
	if windows == nil {
		windows = make(map[string]PresencePeer)
		c.peers[chatID] = windows
	}
	windows[windowID] = PresencePeer{
		WindowID:     windowID,
		Visible:      visible,
		Interaction:  interaction,
		LastIntentAt: now,
	}
}

// HasActivePeer reports whether any window of the chat is visible and recently
// interacting within the activity window. Expired peers are dropped lazily.
func (c *PresenceCoordinator) HasActivePeer(chatID string) bool {
	chatID = strings.TrimSpace(chatID)
	now := c.clock().UnixMilli()
	c.mu.Lock()
	defer c.mu.Unlock()
	windows := c.peers[chatID]
	for id, peer := range windows {
		if peer.Active(now, c.windowMs) {
			return true
		}
		if now-peer.LastIntentAt > c.windowMs {
			delete(windows, id)
		}
	}
	if len(windows) == 0 {
		delete(c.peers, chatID)
	}
	return false
}

// ClearChat drops every peer of one chat (chat delete or forget).
func (c *PresenceCoordinator) ClearChat(chatID string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.peers, strings.TrimSpace(chatID))
}

// Clear drops every peer (space close).
func (c *PresenceCoordinator) Clear() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.peers = make(map[string]map[string]PresencePeer)
}
