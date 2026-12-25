package chat

import (
	"context"

	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/storage"
)

// LoreCompressionCandidates returns up to limit chat lorebook entries that need
// compressed text, in book order, without the texts skip leaves out.
func (m *Manager) LoreCompressionCandidates(ctx context.Context, chatID string, minChars, limit int, skip func(text string) bool) ([]lore.CompressionCandidate, error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return nil, err
	}
	defer sess.Release()
	out := []lore.CompressionCandidate{}
	err = sess.DB.Read(ctx, func(tx storage.Tx) error {
		books, err := m.listBooksTx(ctx, tx)
		if err != nil {
			return err
		}
		for _, book := range books {
			entries, err := m.listEntriesTx(ctx, tx, book.ID)
			if err != nil {
				return err
			}
			for _, entry := range entries {
				if limit > 0 && len(out) >= limit {
					return nil
				}
				if text, ok := lore.CompressionText(entry.Spec, minChars); ok && !skip(text) {
					out = append(out, lore.CompressionCandidate{BookID: book.ID, EntryID: entry.ID, Text: text})
				}
			}
		}
		return nil
	})
	return out, err
}

// WriteLoreCompressed stores model output for a chat lorebook entry whose
// description is still the candidate's text. Like the profile lorebook writer
// it keeps the revision and publishes nothing.
func (m *Manager) WriteLoreCompressed(ctx context.Context, chatID string, cand lore.CompressionCandidate, text, model string) (bool, error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return false, err
	}
	defer sess.Release()
	written := false
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		entry, err := m.getEntryTx(ctx, tx, cand.BookID, cand.EntryID)
		if err != nil {
			return err
		}
		spec, changed, err := lore.SetCompressed(entry.Spec, cand.Text, text, model, m.nowMs())
		if err != nil || !changed {
			return err
		}
		written, err = storage.ExecCAS(ctx, tx, `UPDATE chat_lorebook_entry SET spec_json = ? WHERE id = ? AND revision = ?`,
			string(spec), entry.ID, entry.Revision)
		return err
	})
	return written && err == nil, err
}
