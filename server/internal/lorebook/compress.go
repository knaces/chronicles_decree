package lorebook

import (
	"context"

	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/storage"
)

// CompressionCandidates returns up to limit entries that need compressed text,
// in book order, without the texts skip leaves out.
func (m *Manager) CompressionCandidates(ctx context.Context, minChars, limit int, skip func(text string) bool) ([]lore.CompressionCandidate, error) {
	out := []lore.CompressionCandidate{}
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		books, err := m.ListBooksTx(ctx, tx)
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

// WriteCompressed stores model output for an entry whose description is still
// source. The revision stays the same and no change is published: compressed
// text is derived, so it neither conflicts with an open editor nor rebuilds a
// prompt that already holds the original text.
func (m *Manager) WriteCompressed(ctx context.Context, cand lore.CompressionCandidate, text, model string) (bool, error) {
	written := false
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		entry, err := m.GetEntryTx(ctx, tx, cand.BookID, cand.EntryID)
		if err != nil {
			return err
		}
		spec, changed, err := lore.SetCompressed(entry.Spec, cand.Text, text, model, m.clock().UnixMilli())
		if err != nil || !changed {
			return err
		}
		written, err = storage.ExecCAS(ctx, tx, `UPDATE lorebook_entry SET spec_json = ? WHERE id = ? AND revision = ?`,
			string(spec), entry.ID, entry.Revision)
		return err
	})
	return written && err == nil, err
}
