package chat

import (
	"context"
	"time"

	"chronicles-decree/server/internal/compress"
	"chronicles-decree/server/internal/scroll"
)

// AcquireCompressionLease grants or refreshes the compression lease for a chat
// turn while holding the per-chat session lock across the compress call. The
// ttl is in milliseconds. Missing chats/data return NotFound; conflicts come
// from compress.Acquire.
func (m *Manager) AcquireCompressionLease(ctx context.Context, chatID, turnID, owner string, ttlMs int64) (compress.Lease, error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return compress.Lease{}, err
	}
	lease, lerr := compress.Acquire(ctx, sess.DB, turnID, owner, time.Duration(ttlMs)*time.Millisecond, m.clock())
	sess.Release()
	if lerr != nil {
		return compress.Lease{}, lerr
	}
	return lease, nil
}

// ReleaseCompressionLease deletes the compression lease when token matches
// while holding the per-chat session lock across the compress call. Missing
// chats/data return NotFound; a missing lease or token mismatch is a no-op.
func (m *Manager) ReleaseCompressionLease(ctx context.Context, chatID, turnID, token string) error {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	rerr := compress.Release(ctx, sess.DB, turnID, token)
	sess.Release()
	return rerr
}

// WriteCompressed conditionally writes a turn's non-empty compressed text
// through compress.WriteCompressed (persisting model to compressed_model;
// empty model is allowed) while holding the per-chat session lock across the
// compress call. A successful written==true write publishes ChangeCompression
// after the session is released; a no-op write publishes nothing. Unknown
// turns return compress's NotFound error.
func (m *Manager) WriteCompressed(ctx context.Context, chatID, turnID, source, text, leaseToken, model string) (bool, error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return false, err
	}
	written, werr := compress.WriteCompressed(ctx, sess.DB, turnID, source, text, leaseToken, model, m.clock())
	sess.Release()
	if werr != nil {
		return false, werr
	}
	if written {
		m.publish(scroll.Change{
			ChatID:        chatID,
			Kind:          scroll.ChangeCompression,
			OldestTouched: turnID,
			RefID:         turnID,
			AtRebuild:     true,
		})
	}
	return written, nil
}

// ScanCompressed runs compress.Scan for a chat turn selection through the
// manager's per-chat session lock so scans serialize with row edits/deletes
// and other compression calls. Compression workers call this instead of
// compress.Scan directly. Missing chats/data return typed NotFound; the clock
// is the manager clock.
func (m *Manager) ScanCompressed(ctx context.Context, chatID string, policy compress.ScanPolicy) ([]compress.Candidate, error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return nil, err
	}
	defer sess.Release()
	return compress.Scan(ctx, sess.DB, policy, m.clock())
}

// ClearCompressed clears a turn's compressed columns and revokes its lease
// through compress.ClearCompressed while holding the per-chat session lock.
// Empty compressed rows, absent rows, and absent leases are no-ops returning
// changed=false and publishing nothing. When row compression state or a lease
// changed it publishes ChangeCompression after the session is released.
// Missing chats/data return typed NotFound.
func (m *Manager) ClearCompressed(ctx context.Context, chatID, turnID string) (bool, error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return false, err
	}
	changed, cerr := compress.ClearCompressed(ctx, sess.DB, turnID, m.clock())
	sess.Release()
	if cerr != nil {
		return false, cerr
	}
	if changed {
		m.publish(scroll.Change{
			ChatID:        chatID,
			Kind:          scroll.ChangeCompression,
			OldestTouched: turnID,
			RefID:         turnID,
		})
	}
	return changed, nil
}
