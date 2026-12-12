package chat

import (
	"context"
	"fmt"

	"chronicles-decree/server/src/scroll"
)

// CloseSession marks every ScrollCache entry for the chat stale. Re-entering
// rebuilds instead of trusting an old provider cache.
func (m *Manager) CloseSession(ctx context.Context, chatID int64) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	if err := m.store.TouchActivity(ctx, chatID); err != nil {
		return err
	}
	// A close settles the live turn before teardown: pending selections and
	// any streamed text commit, then the frontier drops. No provider call.
	if err := m.flushSelectionsLocked(ctx, chatID); err != nil {
		return err
	}
	if err := m.settleLocked(ctx, chatID, "", true); err != nil {
		return err
	}
	if s, ok := m.scroll.(interface{ Stale(int64) }); ok {
		s.Stale(chatID)
	}
	// Drop the in-memory frontier; the next access allocates a new epoch so
	// an open sync client knows to take a fresh snapshot.
	m.turns.ClearChat(chatID)
	// Release finished job views/logs/pools; active work keeps its state so a
	// close during generation cannot discard it.
	m.jobs.forgetChat(chatID)
	return nil
}

// ClearPayloads removes opt-in stored provider requests from a chat's turns
// records. Text and the rest of the metadata are untouched.
func (m *Manager) ClearPayloads(ctx context.Context, chatID int64) (int, error) {
	unlock := m.lockChat(chatID)
	defer unlock()
	return m.store.ClearPromptRequests(ctx, chatID)
}

// KeepAlive bumps the session activity and refreshes the scroll
// engine's same-session clock without forcing a rebuild.
func (m *Manager) KeepAlive(ctx context.Context, chatID int64) (int64, error) {
	if err := m.store.TouchActivity(ctx, chatID); err != nil {
		return 0, err
	}
	activity, err := m.store.LastActivity(ctx, chatID)
	if err != nil {
		return 0, err
	}
	if scrollEngine, ok := m.scroll.(interface{ RefreshActivity(int64, int64) }); ok {
		scrollEngine.RefreshActivity(chatID, activity)
	}
	if m.compress != nil {
		m.compress(chatID)
	}
	return activity, nil
}

// SetCompressor wires the background server-side compression enqueue hook.
func (m *Manager) SetCompressor(fn func(chatID int64)) { m.compress = fn }

// SetCompressorCancel wires cancellation of an in-flight compression call for
// one turn. Editors call it when a lease starts.
func (m *Manager) SetCompressorCancel(fn func(chatID, turnID int64)) { m.compressCancel = fn }

// notify reports a change to the scroll engine (no-op when unattached).
func (m *Manager) notify(chatID int64, change scroll.Change) {
	if m.scroll != nil {
		m.scroll.Notify(chatID, change)
	}
	switch change.Kind {
	case scroll.ChangeAppended, scroll.ChangeEdited, scroll.ChangeDeleted, scroll.ChangeReordered:
		if m.compress != nil {
			m.compress(chatID)
		}
	}
}

// scrollForgetter is optionally implemented by the scroll manager so
// deleting a chat can drop its engine without widening the main boundary.
type scrollForgetter interface {
	Forget(chatID int64)
}

// DeleteSession permanently removes a chat: Chat_[ID].db and its image assets
// are deleted, and the scroll engine is dropped.
func (m *Manager) DeleteSession(ctx context.Context, chatID int64) error {
	// Cancel/await jobs before taking the mutation lock: a finishing job
	// may still need the lock to append its turn.
	m.CancelChat(ctx, chatID)
	unlock := m.lockChat(chatID)
	defer unlock()
	m.turns.ClearChat(chatID)
	if err := m.store.DeleteChat(ctx, chatID); err != nil {
		return err
	}
	// The chat row is gone at this point; report a media failure (orphaned
	// files) without skipping the in-memory cleanup below.
	mediaErr := m.media.DeleteChat("images", chatID)
	if m.scroll != nil {
		if f, ok := m.scroll.(scrollForgetter); ok {
			f.Forget(chatID)
		}
	}
	// CancelChat above awaited active work; drop the chat's registry state too.
	m.jobs.forgetChat(chatID)
	if mediaErr != nil {
		return fmt.Errorf("chat: delete media for chat %d: %w", chatID, mediaErr)
	}
	return nil
}

// Close stops background work owned by the manager. Call it before closing
// storage.
func (m *Manager) Close(ctx context.Context) {
	if m.turns != nil {
		m.turns.closeAll()
	}
	if m.jobs != nil {
		m.jobs.Close(ctx)
	}
}
