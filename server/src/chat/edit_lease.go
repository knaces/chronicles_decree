// Edit leases: a UI editor that opens a committed post tells the server to
// keep the background compressor away from that turn. A lease is in-memory
// (edits are short-lived), expires on its own, and is cleared by a successful
// save or an explicit close. The compressor checks leases before and after
// its provider call; the storage write also verifies the source text, so a
// stale result can never land.
package chat

import (
	"context"
	"time"
)

// editLeaseTTL bounds a forgotten lease (closed tab, lost connection). It is
// deliberately longer than any practical inline edit and short enough that a
// post is not blocked from background compression for long. Change here if
// the editor gains longer-lived sessions.
const editLeaseTTL = 10 * time.Minute

// SetTurnEditing starts or ends an edit lease for one committed turn.
func (m *Manager) SetTurnEditing(ctx context.Context, chatID, turnID int64, editing bool) error {
	if editing {
		if _, err := m.store.ChatTurnByID(ctx, chatID, turnID); err != nil {
			return err
		}
	}
	m.editMu.Lock()
	if editing {
		turns := m.editLeases[chatID]
		if turns == nil {
			turns = map[int64]time.Time{}
			m.editLeases[chatID] = turns
		}
		turns[turnID] = m.now().Add(editLeaseTTL)
	} else if turns := m.editLeases[chatID]; turns != nil {
		delete(turns, turnID)
		if len(turns) == 0 {
			delete(m.editLeases, chatID)
		}
	}
	m.editMu.Unlock()

	if editing {
		if m.compressCancel != nil {
			m.compressCancel(chatID, turnID)
		}
		return nil
	}
	// Re-run the scan: the save may have cleared compression, and the turn
	// is allowed again.
	if m.compress != nil {
		m.compress(chatID)
	}
	return nil
}

// IsEditing reports whether a turn currently holds a live edit lease. The
// compressor calls this before and after a provider call.
func (m *Manager) IsEditing(chatID, turnID int64) bool {
	m.editMu.Lock()
	defer m.editMu.Unlock()
	turns := m.editLeases[chatID]
	if turns == nil {
		return false
	}
	expires, ok := turns[turnID]
	if !ok {
		return false
	}
	if !m.now().Before(expires) {
		delete(turns, turnID)
		if len(turns) == 0 {
			delete(m.editLeases, chatID)
		}
		return false
	}
	return true
}

// clearEditLease drops a lease without enqueueing (the save path enqueues
// through touchActivity after the edit lands).
func (m *Manager) clearEditLease(chatID, turnID int64) {
	m.editMu.Lock()
	defer m.editMu.Unlock()
	turns := m.editLeases[chatID]
	if turns == nil {
		return
	}
	delete(turns, turnID)
	if len(turns) == 0 {
		delete(m.editLeases, chatID)
	}
}
