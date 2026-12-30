package chat

import (
	"errors"
	"fmt"
	"log/slog"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// Why a chat cannot be opened (Chat.Unreadable).
const (
	UnreadableOlder   = "older"
	UnreadableNewer   = "newer"
	UnreadableDamaged = "damaged"
)

// UnreadableError is a chat whose own database this binary cannot read. It
// concerns that chat alone: the profile and every other chat stay usable. A
// failure that says nothing about the file, such as a full disk, is not one.
type UnreadableError struct {
	ChatID string
	Reason string
	Err    error
}

func (e *UnreadableError) Error() string {
	return fmt.Sprintf("chat: open chat %q (%s): %v", e.ChatID, e.Reason, e.Err)
}

func (e *UnreadableError) Unwrap() error { return e.Err }

// SkipReason says why Skip passes over a chat: one of the Unreadable reasons,
// "missing", or nothing when it does not.
func SkipReason(chatID string, err error) string {
	if bad, ok := errors.AsType[*UnreadableError](err); ok {
		return bad.Reason
	}
	if apperr.Is(err, apperr.CodeNotFound) {
		return "missing"
	}
	if Skip(chatID, err) {
		return UnreadableDamaged
	}
	return ""
}

// Skip reports whether work over many chats goes on without this one: its file
// is gone, or cannot be read. Every such loop asks here, so that one chat never
// stops the profile or the others; any other error is the loop's to return.
func Skip(chatID string, err error) bool {
	if apperr.Is(err, apperr.CodeNotFound) {
		return true
	}
	if _, ok := errors.AsType[*UnreadableError](err); ok {
		return true // logged when the store found it
	}
	if storage.IsDamaged(err) {
		slog.Warn("chat: damaged chat skipped", "chat", chatID, "error", err)
		return true
	}
	return false
}

// openFailed turns a failed open into the error to return, and remembers a chat
// that cannot be read, which the chat list then marks.
func (s *Store) openFailed(chatID string, err error) error {
	reason := ""
	switch {
	case errors.Is(err, storage.ErrSchemaTooOld):
		reason = UnreadableOlder
	case errors.Is(err, storage.ErrSchemaTooNew):
		reason = UnreadableNewer
	case storage.IsDamaged(err):
		reason = UnreadableDamaged
	default:
		return fmt.Errorf("chat: open chat %q: %w", chatID, err)
	}
	s.mu.Lock()
	known := s.unreadable[chatID] == reason
	s.unreadable[chatID] = reason
	s.mu.Unlock()
	if !known {
		slog.Warn("chat: a chat cannot be read; the others are not affected", "chat", chatID, "reason", reason, "error", err)
	}
	return &UnreadableError{ChatID: chatID, Reason: reason, Err: err}
}

// markUnreadable fills in which of the chats could not be opened. Opening a
// profile opens each of its chats once, so the list knows without doing it.
func (m *Manager) markUnreadable(chats []Chat) {
	m.store.mu.Lock()
	defer m.store.mu.Unlock()
	for i := range chats {
		chats[i].Unreadable = m.store.unreadable[chats[i].ID]
	}
}
