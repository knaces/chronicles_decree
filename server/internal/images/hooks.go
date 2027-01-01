package images

import (
	"context"
	"errors"
	"path"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/storage"
)

// BranchHookTx copies source chat_image rows anchored to copied rows or
// positioned within the copied prefix into the branch destination, copying
// stored media bytes with a compensating destination owner cleanup on error.
func (m *Manager) BranchHookTx(ctx context.Context, in chat.BranchHookTx) error {
	if m == nil || m.deps.Store == nil {
		return apperr.Internal(errors.New("images: media store is not configured"))
	}
	if in.SourceTx == nil || in.DestTx == nil {
		return apperr.Internal(errors.New("images: branch transactions are required"))
	}
	if ctx == nil {
		ctx = context.Background()
	}
	copied := make(map[string]bool, len(in.CopiedRowIDs))
	for _, id := range in.CopiedRowIDs {
		copied[id] = true
	}
	cleanup := func() {
		_ = m.deps.Store.DeleteChatOwner(context.WithoutCancel(ctx), in.DestChatID)
	}

	rows, err := in.SourceTx.Query(ctx, imageColumns+` ORDER BY position ASC, id ASC`)
	if err != nil {
		return err
	}
	var source []Image
	for rows.Next() {
		img, serr := scanImage(rows)
		if serr != nil {
			_ = rows.Close()
			return serr
		}
		source = append(source, img)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}

	for _, img := range source {
		if img.Removed {
			continue
		}
		included := false
		if img.AnchorTurnID != nil && copied[strings.TrimSpace(*img.AnchorTurnID)] {
			included = true
		}
		if img.Position < in.ThroughPosition ||
			(img.Position == in.ThroughPosition && img.ID <= in.ThroughRowID) {
			included = true
		}
		if !included {
			continue
		}
		copyRow := img
		copyRow.AnchorTurnID = copyAnchor(img.AnchorTurnID)
		if strings.TrimSpace(copyRow.StoragePath) != "" {
			ext := ""
			if e, ok := media.MIMEExt(copyRow.MIME); ok {
				ext = e
			} else {
				ext = strings.TrimPrefix(path.Ext(copyRow.StoragePath), ".")
			}
			dstRel, perr := media.ChatImageRelPath(in.DestChatID, copyRow.ID, ext)
			if perr != nil {
				cleanup()
				return perr
			}
			if cerr := m.deps.Store.Copy(ctx, copyRow.StoragePath, dstRel); cerr != nil && !apperr.Is(cerr, apperr.CodeNotFound) {
				cleanup()
				return cerr
			}
			copyRow.StoragePath = dstRel
		}
		if ierr := insertImageTx(ctx, in.DestTx, &copyRow); ierr != nil {
			cleanup()
			return ierr
		}
	}
	return nil
}

// RollbackBranch removes destination chat image bytes best-effort after a
// branch failure.
func (m *Manager) RollbackBranch(ctx context.Context, in chat.BranchHookInfo) {
	if m == nil || m.deps.Store == nil {
		return
	}
	_ = m.deps.Store.DeleteChatOwner(context.WithoutCancel(ctx), in.DestChatID)
}

// DeleteChat removes the chat's image owner directory. It is idempotent and
// propagates store errors for retryable chat deletion.
func (m *Manager) DeleteChat(ctx context.Context, chatID string) error {
	if m == nil || m.deps.Store == nil {
		return apperr.Internal(errors.New("images: media store is not configured"))
	}
	if ctx == nil {
		ctx = context.Background()
	}
	return m.deps.Store.DeleteChatOwner(ctx, chatID)
}

// Recover marks queued/generating image rows left behind by a prior process
// as error='job_lost' across registered chats. Missing chat data files are
// skipped; the operation is idempotent.
func (m *Manager) Recover(ctx context.Context) error {
	if err := requireChat(m); err != nil {
		return err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	chats, err := m.deps.Chat.List(ctx)
	if err != nil {
		return err
	}
	for _, c := range chats {
		now := m.nowMs()
		err := m.deps.Chat.WriteTx(ctx, c.ID, func(tx storage.Tx) error {
			_, uerr := tx.Exec(context.WithoutCancel(ctx),
				`UPDATE chat_image SET status = 'error', error = 'job_lost', updated_at = ?, revision = revision + 1
				 WHERE status IN ('queued', 'generating')`, now)
			return uerr
		})
		if err != nil {
			if apperr.Is(err, apperr.CodeNotFound) {
				continue
			}
			// One damaged chat must not keep the whole profile from opening.
			m.logger.Error("images: recover interrupted images failed", "chat", c.ID, "error", err)
		}
	}
	return nil
}
