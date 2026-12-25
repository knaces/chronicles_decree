package chat

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

func cloneSettingsTx(ctx context.Context, srcTx, dstTx storage.Tx) error {
	var (
		dataJSON  string
		createdAt int64
		updatedAt int64
		revision  int64
	)
	err := srcTx.QueryRow(ctx,
		`SELECT data_json, created_at, updated_at, revision FROM chat_settings WHERE id = 1`).
		Scan(&dataJSON, &createdAt, &updatedAt, &revision)
	if errors.Is(err, storage.ErrNoRows) {
		return apperr.NotFound("chat settings not found")
	}
	if err != nil {
		return err
	}
	_, err = dstTx.Exec(ctx,
		`INSERT INTO chat_settings (id, data_json, created_at, updated_at, revision) VALUES (1, ?, ?, ?, ?)`,
		dataJSON, createdAt, updatedAt, revision)
	return err
}

type rawChatRow struct {
	id, role, text, summary, compressedText, compressedModel, origin, memberID, metaJSON, variantsJSON string
	variantIndex, position, compressedAt, createdAt, updatedAt, revision                               int64
}

func cloneRowsTx(ctx context.Context, srcTx, dstTx storage.Tx, throughPos int64, throughID string) ([]string, error) {
	rows, err := srcTx.Query(ctx,
		`SELECT id, position, role, text, summary, compressed_text, compressed_at, compressed_model,
		        origin, member_id, meta_json, created_at, updated_at, revision, variants_json, variant_index
		 FROM chat_row
		 WHERE position < ? OR (position = ? AND id <= ?)
		 ORDER BY position ASC, id ASC`,
		throughPos, throughPos, throughID)
	if err != nil {
		return nil, err
	}
	var copied []rawChatRow
	for rows.Next() {
		var r rawChatRow
		if err := rows.Scan(&r.id, &r.position, &r.role, &r.text, &r.summary, &r.compressedText,
			&r.compressedAt, &r.compressedModel, &r.origin, &r.memberID, &r.metaJSON,
			&r.createdAt, &r.updatedAt, &r.revision, &r.variantsJSON, &r.variantIndex); err != nil {
			_ = rows.Close()
			return nil, err
		}
		copied = append(copied, r)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, err
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(copied))
	for _, r := range copied {
		if _, err := dstTx.Exec(ctx,
			`INSERT INTO chat_row (id, position, role, text, summary, compressed_text, compressed_at,
			 compressed_model, origin, member_id, meta_json, created_at, updated_at, revision,
			 variants_json, variant_index)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			r.id, r.position, r.role, r.text, r.summary, r.compressedText, r.compressedAt,
			r.compressedModel, r.origin, r.memberID, r.metaJSON, r.createdAt, r.updatedAt, r.revision,
			r.variantsJSON, r.variantIndex); err != nil {
			return nil, err
		}
		if _, err := dstTx.Exec(ctx, `INSERT INTO chat_row_fts (row_id, text) VALUES (?, ?)`, r.id, r.text); err != nil {
			return nil, err
		}
		ids = append(ids, r.id)
	}
	return ids, nil
}

func rowIDsNotIn(ctx context.Context, tx storage.Tx, keep []string) ([]string, error) {
	rows, err := tx.Query(ctx, `SELECT id FROM chat_row ORDER BY position ASC, id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		if !slices.Contains(keep, id) {
			out = append(out, id)
		}
	}
	return out, rows.Err()
}

func cloneLorebooksTx(ctx context.Context, srcTx, dstTx storage.Tx) error {
	type rawBook struct {
		id, name                       string
		createdAt, updatedAt, revision int64
	}
	type rawEntry struct {
		id, bookID, key, specJSON                string
		position, createdAt, updatedAt, revision int64
	}
	bookRows, err := srcTx.Query(ctx,
		`SELECT id, name, created_at, updated_at, revision FROM chat_lorebook ORDER BY name ASC, id ASC`)
	if err != nil {
		return err
	}
	var books []rawBook
	for bookRows.Next() {
		var b rawBook
		if err := bookRows.Scan(&b.id, &b.name, &b.createdAt, &b.updatedAt, &b.revision); err != nil {
			_ = bookRows.Close()
			return err
		}
		books = append(books, b)
	}
	if err := bookRows.Err(); err != nil {
		_ = bookRows.Close()
		return err
	}
	if err := bookRows.Close(); err != nil {
		return err
	}
	entriesByBook := make(map[string][]rawEntry, len(books))
	for _, b := range books {
		eRows, err := srcTx.Query(ctx,
			`SELECT id, book_id, entry_key, position, spec_json, created_at, updated_at, revision
			 FROM chat_lorebook_entry WHERE book_id = ? ORDER BY position ASC, id ASC`, b.id)
		if err != nil {
			return err
		}
		var list []rawEntry
		for eRows.Next() {
			var e rawEntry
			if err := eRows.Scan(&e.id, &e.bookID, &e.key, &e.position, &e.specJSON,
				&e.createdAt, &e.updatedAt, &e.revision); err != nil {
				_ = eRows.Close()
				return err
			}
			list = append(list, e)
		}
		if err := eRows.Err(); err != nil {
			_ = eRows.Close()
			return err
		}
		if err := eRows.Close(); err != nil {
			return err
		}
		entriesByBook[b.id] = list
	}
	for _, b := range books {
		if _, err := dstTx.Exec(ctx,
			`INSERT INTO chat_lorebook (id, name, created_at, updated_at, revision) VALUES (?, ?, ?, ?, ?)`,
			b.id, b.name, b.createdAt, b.updatedAt, b.revision); err != nil {
			return err
		}
		for _, e := range entriesByBook[b.id] {
			if _, err := dstTx.Exec(ctx,
				`INSERT INTO chat_lorebook_entry (id, book_id, entry_key, position, spec_json, created_at, updated_at, revision)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
				e.id, e.bookID, e.key, e.position, e.specJSON, e.createdAt, e.updatedAt, e.revision); err != nil {
				return err
			}
		}
	}
	return nil
}

func cloneStarredTx(ctx context.Context, srcTx, dstTx storage.Tx) error {
	type rawNote struct {
		id, entryID, bookID, bookScope, comment           string
		position, enabled, createdAt, updatedAt, revision int64
	}
	rows, err := srcTx.Query(ctx,
		`SELECT id, entry_id, book_id, book_scope, position, enabled, comment, created_at, updated_at, revision
		 FROM starred_note ORDER BY position ASC, id ASC`)
	if err != nil {
		return err
	}
	var notes []rawNote
	for rows.Next() {
		var n rawNote
		if err := rows.Scan(&n.id, &n.entryID, &n.bookID, &n.bookScope, &n.position, &n.enabled,
			&n.comment, &n.createdAt, &n.updatedAt, &n.revision); err != nil {
			_ = rows.Close()
			return err
		}
		notes = append(notes, n)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	for _, n := range notes {
		if _, err := dstTx.Exec(ctx,
			`INSERT INTO starred_note (id, entry_id, book_id, book_scope, position, enabled, comment, created_at, updated_at, revision)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			n.id, n.entryID, n.bookID, n.bookScope, n.position, n.enabled, n.comment,
			n.createdAt, n.updatedAt, n.revision); err != nil {
			return err
		}
	}
	return nil
}

// Branch creates a new chat whose database copies the source chat's settings,
// lorebook books/entries, starred notes, rows up to and including
// (position, id) <= throughRowID, CloneChat hook state, and BranchChat hook
// state in one destination write transaction (reading source through a source
// read transaction). After sessions are released, AfterBranch hooks run and
// the destination profile registry row is inserted. Any branch failure (copy
// transaction, AfterBranch, or registry insert) runs RollbackBranch hooks
// best-effort with a non-canceled context and removes the destination chat
// files. Source state is untouched; the branch does not re-run creation
// greetings or InitChat hooks. A mid-turn cut copies a shorter valid tail.
// Branch publishes nothing for the source (the new chat id has no cached
// state).
func (m *Manager) Branch(ctx context.Context, srcChatID, throughRowID, name string) (Chat, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return Chat{}, apperr.Validation("chat name is required", "name")
	}
	throughRowID = strings.TrimSpace(throughRowID)
	if throughRowID == "" {
		return Chat{}, apperr.Validation("invalid branch", "through_row_id is required")
	}
	if _, err := m.store.Path(srcChatID); err != nil {
		return Chat{}, err
	}
	srcSess, err := m.acquireExisting(ctx, srcChatID)
	if err != nil {
		return Chat{}, err
	}
	defer srcSess.Release()
	if err := m.checkLiveAction(ctx, srcChatID); err != nil {
		return Chat{}, err
	}
	var through Row
	err = srcSess.DB.Read(ctx, func(tx storage.Tx) error {
		var gerr error
		through, gerr = m.getRowTx(ctx, tx, throughRowID)
		return gerr
	})
	if err != nil {
		return Chat{}, err
	}

	destID := newOpaqueChatID()
	destSess, err := m.store.Acquire(ctx, destID)
	if err != nil {
		return Chat{}, err
	}
	var copiedIDs []string
	copyErr := destSess.DB.Write(ctx, func(dstTx storage.Tx) error {
		return srcSess.DB.Read(ctx, func(srcTx storage.Tx) error {
			if err := cloneSettingsTx(ctx, srcTx, dstTx); err != nil {
				return err
			}
			if err := cloneLorebooksTx(ctx, srcTx, dstTx); err != nil {
				return err
			}
			if err := cloneStarredTx(ctx, srcTx, dstTx); err != nil {
				return err
			}
			ids, err := cloneRowsTx(ctx, srcTx, dstTx, through.Position, through.ID)
			if err != nil {
				return err
			}
			copiedIDs = ids
			dropped, err := rowIDsNotIn(ctx, srcTx, ids)
			if err != nil {
				return err
			}
			for _, hook := range m.hooks.CloneChat {
				if hook == nil {
					continue
				}
				if err := hook(ctx, srcTx, dstTx); err != nil {
					return err
				}
			}
			// Values stored by replies left behind go back in the copy.
			if err := m.rowsGoneTx(ctx, dstTx, dropped); err != nil {
				return err
			}
			hookIn := BranchHookTx{
				SourceChatID:    srcChatID,
				DestChatID:      destID,
				ThroughRowID:    through.ID,
				ThroughPosition: through.Position,
				CopiedRowIDs:    append([]string(nil), copiedIDs...),
				SourceTx:        srcTx,
				DestTx:          dstTx,
			}
			for _, hook := range m.hooks.BranchChat {
				if hook == nil {
					continue
				}
				if err := hook(ctx, hookIn); err != nil {
					return err
				}
			}
			return nil
		})
	})
	destSess.Release()
	srcSess.Release()
	info := BranchHookInfo{
		SourceChatID:    srcChatID,
		DestChatID:      destID,
		ThroughRowID:    through.ID,
		ThroughPosition: through.Position,
		CopiedRowIDs:    append([]string(nil), copiedIDs...),
	}
	if copyErr != nil {
		m.runBranchRollback(ctx, info)
		return Chat{}, m.cleanupBranchFailure(ctx, destID, copyErr)
	}
	for _, hook := range m.hooks.AfterBranch {
		if hook == nil {
			continue
		}
		if err := hook(ctx, info); err != nil {
			m.runBranchRollback(ctx, info)
			return Chat{}, m.cleanupBranchFailure(ctx, destID, err)
		}
	}

	now := m.nowMs()
	chat := Chat{ID: destID, Name: name, CreatedAt: now, UpdatedAt: now, Revision: 1}
	if insertErr := m.insertChat(ctx, chat); insertErr != nil {
		m.runBranchRollback(ctx, info)
		return Chat{}, m.cleanupBranchFailure(ctx, destID, insertErr)
	}
	return chat, nil
}

// runBranchRollback invokes RollbackBranch hooks best-effort in registration
// order with a non-canceled context.
func (m *Manager) runBranchRollback(ctx context.Context, info BranchHookInfo) {
	rollbackCtx := context.WithoutCancel(ctx)
	for _, hook := range m.hooks.RollbackBranch {
		if hook == nil {
			continue
		}
		hook(rollbackCtx, info)
	}
}

// cleanupBranchFailure removes destination branch files with a non-canceled
// context and joins any cleanup failure with cause.
func (m *Manager) cleanupBranchFailure(ctx context.Context, destID string, cause error) error {
	cleanupErr := m.store.Delete(context.WithoutCancel(ctx), destID)
	if cleanupErr != nil {
		return errors.Join(cause, fmt.Errorf("chat: cleanup failed branch %q: %w", destID, cleanupErr))
	}
	return cause
}
