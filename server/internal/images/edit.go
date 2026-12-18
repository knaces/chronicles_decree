package images

import (
	"context"
	"errors"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/storage"
)

// ImageUpdate is the full replacement of a chat image row's editable metadata.
type ImageUpdate struct {
	Prompt   string
	Negative string
	Focus    string
}

// Neighbor identifies one positional neighbor for image row moves: a
// committed chat row (kind "row") or a chat image row (kind "image").
type Neighbor struct {
	Kind string
	ID   string
}

func isActiveImageStatus(status string) bool {
	return status == StatusQueued || status == StatusGenerating
}

func imageRevisionConflict(img Image) error {
	return apperr.Conflict("chat image revision conflict", img)
}

func imageActiveConflict(img Image) error {
	return apperr.Conflict("image row is still generating", img)
}

// getMutableImageTx reads one image row and enforces revision CAS and the
// active-row guard (queued/generating rows must be cancelled before editing).
func (m *Manager) getMutableImageTx(ctx context.Context, tx storage.Tx, imageID string, expectedRevision int64) (Image, error) {
	current, err := getImageTx(ctx, tx, imageID)
	if err != nil {
		return Image{}, err
	}
	if current.Revision != expectedRevision {
		return Image{}, imageRevisionConflict(current)
	}
	if isActiveImageStatus(current.Status) {
		return Image{}, imageActiveConflict(current)
	}
	return current, nil
}

// casMutateImageTx applies one revision-CAS UPDATE and returns the fresh row.
// An unmatched CAS re-reads the current row and returns the shared conflict
// shape.
func (m *Manager) casMutateImageTx(ctx context.Context, tx storage.Tx, imageID string, expectedRevision int64, query string, args ...any) (Image, error) {
	matched, err := storage.ExecCAS(ctx, tx, query, args...)
	if err != nil {
		return Image{}, err
	}
	if !matched {
		fresh, gerr := getImageTx(ctx, tx, imageID)
		if gerr != nil {
			return Image{}, gerr
		}
		return Image{}, imageRevisionConflict(fresh)
	}
	return getImageTx(ctx, tx, imageID)
}

// Update replaces one chat image row's editable metadata (prompt, negative,
// focus) with revision CAS. Generation provenance and bytes are untouched.
func (m *Manager) Update(ctx context.Context, chatID, imageID string, expectedRevision int64, in ImageUpdate) (Image, error) {
	if err := requireChat(m); err != nil {
		return Image{}, err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	prompt := strings.TrimSpace(in.Prompt)
	negative := strings.TrimSpace(in.Negative)
	focus := strings.TrimSpace(in.Focus)
	var out Image
	err := m.deps.Chat.WriteTx(ctx, chatID, func(tx storage.Tx) error {
		current, err := m.getMutableImageTx(ctx, tx, imageID, expectedRevision)
		if err != nil {
			return err
		}
		now := m.nowMs()
		updated, err := m.casMutateImageTx(ctx, tx, current.ID, expectedRevision,
			`UPDATE chat_image SET prompt = ?, negative = ?, focus = ?, updated_at = ?, revision = revision + 1
			 WHERE id = ? AND revision = ?`,
			prompt, negative, focus, now, current.ID, expectedRevision)
		if err != nil {
			return err
		}
		out = updated
		return nil
	})
	if err != nil {
		return Image{}, err
	}
	return out, nil
}

// SetAnchor sets or detaches one chat image row's anchor boundary turn with
// revision CAS. A nil anchor (detach) writes SQL NULL and never re-resolves the
// latest boundary; a non-nil anchor must be a non-empty boundary row id.
func (m *Manager) SetAnchor(ctx context.Context, chatID, imageID string, expectedRevision int64, anchorTurnID *string) (Image, error) {
	if err := requireChat(m); err != nil {
		return Image{}, err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	detach := anchorTurnID == nil
	explicit := ""
	if !detach {
		explicit = strings.TrimSpace(*anchorTurnID)
		if explicit == "" {
			return Image{}, apperr.Validation("invalid image anchor", "anchor_turn_id must not be empty")
		}
	}
	var out Image
	err := m.deps.Chat.WriteTx(ctx, chatID, func(tx storage.Tx) error {
		current, err := m.getMutableImageTx(ctx, tx, imageID, expectedRevision)
		if err != nil {
			return err
		}
		var anchor *string
		if !detach {
			id, verr := m.validateAnchorRowTx(ctx, tx, explicit)
			if verr != nil {
				return verr
			}
			anchor = &id
		}
		now := m.nowMs()
		updated, err := m.casMutateImageTx(ctx, tx, current.ID, expectedRevision,
			`UPDATE chat_image SET anchor_turn_id = ?, updated_at = ?, revision = revision + 1
			 WHERE id = ? AND revision = ?`,
			anchorValue(anchor), now, current.ID, expectedRevision)
		if err != nil {
			return err
		}
		out = updated
		return nil
	})
	if err != nil {
		return Image{}, err
	}
	return out, nil
}

func normalizeMoveNeighbor(n *Neighbor) (Neighbor, bool, error) {
	if n == nil {
		return Neighbor{}, false, nil
	}
	kind := strings.TrimSpace(n.Kind)
	id := strings.TrimSpace(n.ID)
	switch kind {
	case "row", "image":
	default:
		return Neighbor{}, false, apperr.Validation("invalid image move", "neighbor kind must be row or image")
	}
	if id == "" {
		return Neighbor{}, false, apperr.Validation("invalid image move", "neighbor id is required")
	}
	return Neighbor{Kind: kind, ID: id}, true, nil
}

type resolvedNeighbor struct {
	position int64
	id       string
}

func neighborOrderLess(a, b resolvedNeighbor) bool {
	if a.position != b.position {
		return a.position < b.position
	}
	return a.id < b.id
}

// Move repositions one chat image row before and/or after a chat row or image
// row neighbor with revision CAS. One neighbor sets position +/- PositionGap;
// both neighbors require ordered neighbors and use the integer midpoint
// (gap <= 1 rejects). The computed position must be within [0,
// MaxHistoryPosition], differ from the current position, and be free on the
// shared history allocator. Anchor, bytes, and provenance are untouched.
func (m *Manager) Move(ctx context.Context, chatID, imageID string, expectedRevision int64, before, after *Neighbor) (Image, error) {
	if err := requireChat(m); err != nil {
		return Image{}, err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	targetID := strings.TrimSpace(imageID)
	bNorm, hasBefore, err := normalizeMoveNeighbor(before)
	if err != nil {
		return Image{}, err
	}
	aNorm, hasAfter, err := normalizeMoveNeighbor(after)
	if err != nil {
		return Image{}, err
	}
	if !hasBefore && !hasAfter {
		return Image{}, apperr.Validation("invalid image move", "before or after neighbor is required")
	}
	if hasBefore && bNorm.Kind == "image" && bNorm.ID == targetID {
		return Image{}, apperr.Validation("invalid image move", "neighbors must differ from the moved image")
	}
	if hasAfter && aNorm.Kind == "image" && aNorm.ID == targetID {
		return Image{}, apperr.Validation("invalid image move", "neighbors must differ from the moved image")
	}
	if hasBefore && hasAfter && bNorm == aNorm {
		return Image{}, apperr.Validation("invalid image move", "before and after neighbors must differ")
	}
	var out Image
	err = m.deps.Chat.WriteTx(ctx, chatID, func(tx storage.Tx) error {
		current, err := m.getMutableImageTx(ctx, tx, targetID, expectedRevision)
		if err != nil {
			return err
		}
		resolve := func(n Neighbor) (resolvedNeighbor, error) {
			switch n.Kind {
			case "row":
				pos, rerr := m.deps.Chat.RowPositionTx(ctx, tx, n.ID)
				if rerr != nil {
					return resolvedNeighbor{}, rerr
				}
				return resolvedNeighbor{position: pos, id: n.ID}, nil
			case "image":
				img, gerr := getImageTx(ctx, tx, n.ID)
				if gerr != nil {
					return resolvedNeighbor{}, gerr
				}
				return resolvedNeighbor{position: img.Position, id: img.ID}, nil
			default:
				return resolvedNeighbor{}, apperr.Validation("invalid image move", "neighbor kind must be row or image")
			}
		}
		var beforeRes, afterRes resolvedNeighbor
		if hasBefore {
			beforeRes, err = resolve(bNorm)
			if err != nil {
				return err
			}
		}
		if hasAfter {
			afterRes, err = resolve(aNorm)
			if err != nil {
				return err
			}
		}
		var newPos int64
		switch {
		case !hasBefore:
			newPos = afterRes.position - chat.PositionGap
		case !hasAfter:
			newPos = beforeRes.position + chat.PositionGap
		default:
			if !neighborOrderLess(beforeRes, afterRes) {
				return apperr.Validation("invalid image move", "before neighbor must precede after neighbor")
			}
			gap := afterRes.position - beforeRes.position
			if gap <= 1 {
				return apperr.Validation("invalid image move", "no position gap between neighbors")
			}
			newPos = beforeRes.position + gap/2
			if newPos <= beforeRes.position || newPos >= afterRes.position {
				return apperr.Validation("invalid image move", "no position gap between neighbors")
			}
		}
		if newPos < 0 {
			return apperr.Validation("invalid image move", "computed position must be >= 0")
		}
		if newPos > chat.MaxHistoryPosition {
			return apperr.Validation("invalid image move", "computed position overflow")
		}
		if newPos == current.Position {
			return apperr.Validation("invalid image move", "computed position equals current position")
		}
		if err := m.deps.Chat.EnsureHistoryPositionFreeTx(ctx, tx, newPos, ""); err != nil {
			return err
		}
		now := m.nowMs()
		updated, err := m.casMutateImageTx(ctx, tx, current.ID, expectedRevision,
			`UPDATE chat_image SET position = ?, updated_at = ?, revision = revision + 1
			 WHERE id = ? AND revision = ?`,
			newPos, now, current.ID, expectedRevision)
		if err != nil {
			return err
		}
		out = updated
		return nil
	})
	if err != nil {
		return Image{}, err
	}
	return out, nil
}

// registerImageRollbackRestore registers a post-rollback compensation that
// restores deleted image bytes captured before the in-transaction delete.
func (m *Manager) registerImageRollbackRestore(tx storage.Tx, ctx context.Context, path string, data []byte) error {
	hooks, ok := tx.(storage.CommitHooks)
	if !ok {
		return apperr.Internal(errors.New("images: transaction does not support commit hooks"))
	}
	restoreCtx := context.WithoutCancel(ctx)
	store := m.deps.Store
	logger := m.logger
	hooks.AfterRollback(func() {
		if err := store.Write(restoreCtx, path, data); err != nil {
			logger.Error("images: restore image bytes after rollback failed", "path", path, "error", err)
		}
	})
	return nil
}

// deleteImageRowTx deletes one chat image row with revision CAS and removes its
// stored bytes inside the caller's transaction. Bytes are backed up first and
// restored by an AfterRollback compensation if the transaction rolls back.
func (m *Manager) deleteImageRowTx(ctx context.Context, tx storage.Tx, row Image) error {
	path := strings.TrimSpace(row.StoragePath)
	var backup []byte
	hadBackup := false
	if path != "" {
		b, rerr := m.deps.Store.Read(ctx, path)
		if rerr == nil {
			backup = b
			hadBackup = true
		} else if !apperr.Is(rerr, apperr.CodeNotFound) {
			return rerr
		}
	}
	matched, err := storage.ExecCAS(ctx, tx, `DELETE FROM chat_image WHERE id = ? AND revision = ?`, row.ID, row.Revision)
	if err != nil {
		return err
	}
	if !matched {
		fresh, gerr := getImageTx(ctx, tx, row.ID)
		if gerr != nil {
			return gerr
		}
		return imageRevisionConflict(fresh)
	}
	if path != "" {
		if hadBackup {
			if err := m.registerImageRollbackRestore(tx, ctx, path, backup); err != nil {
				return err
			}
		}
		if err := m.deps.Store.Delete(ctx, path); err != nil {
			return err
		}
	}
	return nil
}

// Delete removes one chat image row with revision CAS and compensating bytes
// cleanup. Active rows and root rows that still own variants are refused with
// a conflict carrying the current row (use DeleteGroup for variant groups).
func (m *Manager) Delete(ctx context.Context, chatID, imageID string, expectedRevision int64) error {
	if err := requireChat(m); err != nil {
		return err
	}
	if err := requireStore(m); err != nil {
		return err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	return m.deps.Chat.WriteTx(ctx, chatID, func(tx storage.Tx) error {
		current, err := m.getMutableImageTx(ctx, tx, imageID, expectedRevision)
		if err != nil {
			return err
		}
		if strings.TrimSpace(current.VariantOf) == "" {
			var one int
			err := tx.QueryRow(ctx, `SELECT 1 FROM chat_image WHERE variant_of = ? LIMIT 1`, current.ID).Scan(&one)
			if err == nil {
				return apperr.Conflict("image has variants; use group-delete", current)
			}
			if !errors.Is(err, storage.ErrNoRows) {
				return err
			}
		}
		return m.deleteImageRowTx(ctx, tx, current)
	})
}

func listImageGroupTx(ctx context.Context, tx storage.Tx, root string) ([]Image, error) {
	rows, err := tx.Query(ctx, imageColumns+` WHERE id = ? OR variant_of = ? ORDER BY position ASC, id ASC`, root, root)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Image{}
	for rows.Next() {
		img, serr := scanImage(rows)
		if serr != nil {
			return nil, serr
		}
		out = append(out, img)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// DeleteGroup removes the variant group rooted at imageID's group root (root
// row plus rows whose variant_of is the root) with target revision CAS.
// Any active member rejects with a conflict carrying that row. Deleted ids are
// returned in deterministic (position, id) ascending order and each member's
// bytes are removed with rollback compensation.
func (m *Manager) DeleteGroup(ctx context.Context, chatID, imageID string, expectedRevision int64) ([]string, error) {
	if err := requireChat(m); err != nil {
		return nil, err
	}
	if err := requireStore(m); err != nil {
		return nil, err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	var deleted []string
	err := m.deps.Chat.WriteTx(ctx, chatID, func(tx storage.Tx) error {
		target, err := m.getMutableImageTx(ctx, tx, imageID, expectedRevision)
		if err != nil {
			return err
		}
		root := strings.TrimSpace(target.VariantOf)
		if root == "" {
			root = target.ID
		}
		members, err := listImageGroupTx(ctx, tx, root)
		if err != nil {
			return err
		}
		for _, member := range members {
			if isActiveImageStatus(member.Status) {
				return imageActiveConflict(member)
			}
		}
		if len(members) == 0 {
			return apperr.NotFound("image not found")
		}
		deleted = make([]string, 0, len(members))
		for _, member := range members {
			if err := m.deleteImageRowTx(ctx, tx, member); err != nil {
				return err
			}
			deleted = append(deleted, member.ID)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if deleted == nil {
		deleted = []string{}
	}
	return deleted, nil
}
