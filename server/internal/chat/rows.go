package chat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/compress"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

// RowMeta is the DTO-facing row metadata stored in chat_row.meta_json.
type RowMeta struct {
	Phase string `json:"phase,omitempty"`
	JobID string `json:"job_id,omitempty"`
}

// Row is one committed chat log row plus derived parent/turn fields. Author is
// persisted internally in meta_json (the table has no author column).
type Row struct {
	ID              string  `json:"id"`
	Position        int64   `json:"position"`
	Parent          string  `json:"parent"`
	Role            string  `json:"role"`
	Author          string  `json:"author"`
	MemberID        string  `json:"member_id"`
	Text            string  `json:"text"`
	Origin          string  `json:"origin"`
	Meta            RowMeta `json:"meta"`
	TurnOrdinal     int     `json:"turn_ordinal"`
	Summary         string  `json:"-"`
	CompressedText  string  `json:"-"`
	CompressedAt    int64   `json:"-"`
	CompressedModel string  `json:"-"`
	CreatedAt       int64   `json:"created_at"`
	UpdatedAt       int64   `json:"updated_at"`
	Revision        int64   `json:"revision"`
}

// rowMetaRecord is the internal meta_json envelope (phase, job_id, author).
type rowMetaRecord struct {
	Phase  string `json:"phase,omitempty"`
	JobID  string `json:"job_id,omitempty"`
	Author string `json:"author,omitempty"`
}

// RowInput is the append surface for one committed row. Position nil allocates
// from the shared allocator while excluding current overlay reservations.
type RowInput struct {
	Role     string
	Author   string
	MemberID string
	Text     string
	Origin   string
	Meta     RowMeta
	Position *int64
}

const rowColumns = `SELECT id, position, role, text, summary, compressed_text, compressed_at,
	compressed_model, origin, member_id, meta_json, created_at, updated_at, revision FROM chat_row`

func validateRowFields(role, origin string, meta RowMeta) error {
	switch role {
	case "user", "assistant", "system":
	default:
		return apperr.Validation("invalid chat row", fmt.Sprintf("role %q must be user, assistant, or system", role))
	}
	switch origin {
	case "", "greeting", "party", "universe":
	default:
		return apperr.Validation("invalid chat row", fmt.Sprintf("origin %q is not allowed", origin))
	}
	switch meta.Phase {
	case "", "reply", "party", "universe", "continue", "greeting":
	default:
		return apperr.Validation("invalid chat row", fmt.Sprintf("meta.phase %q is not allowed", meta.Phase))
	}
	return nil
}

func encodeRowMeta(r Row) (string, error) {
	raw, err := json.Marshal(rowMetaRecord{Phase: r.Meta.Phase, JobID: r.Meta.JobID, Author: r.Author})
	if err != nil {
		return "", apperr.Internal(err)
	}
	return string(raw), nil
}

func scanRow(sc storage.Row) (Row, error) {
	var (
		r        Row
		metaJSON string
	)
	if err := sc.Scan(
		&r.ID, &r.Position, &r.Role, &r.Text, &r.Summary, &r.CompressedText,
		&r.CompressedAt, &r.CompressedModel, &r.Origin, &r.MemberID,
		&metaJSON, &r.CreatedAt, &r.UpdatedAt, &r.Revision,
	); err != nil {
		return Row{}, err
	}
	if strings.TrimSpace(metaJSON) != "" && strings.TrimSpace(metaJSON) != "null" {
		var meta rowMetaRecord
		if err := json.Unmarshal([]byte(metaJSON), &meta); err != nil {
			return Row{}, apperr.Internal(fmt.Errorf("chat row meta: %w", err))
		}
		r.Meta = RowMeta{Phase: meta.Phase, JobID: meta.JobID}
		r.Author = meta.Author
	}
	return r, nil
}

func (m *Manager) getRowTx(ctx context.Context, tx storage.Tx, id string) (Row, error) {
	r, err := scanRow(tx.QueryRow(ctx, rowColumns+` WHERE id = ?`, strings.TrimSpace(id)))
	if errors.Is(err, storage.ErrNoRows) {
		return Row{}, apperr.NotFound("chat row not found")
	}
	if err != nil {
		return Row{}, err
	}
	return r, nil
}

func (m *Manager) listAllRowsTx(ctx context.Context, tx storage.Tx) ([]Row, error) {
	rows, err := tx.Query(ctx, rowColumns+` ORDER BY position ASC, id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Row{}
	for rows.Next() {
		r, err := scanRow(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

func (m *Manager) deriveRowTx(ctx context.Context, tx storage.Tx, id string) (Row, error) {
	rows, err := m.listAllRowsTx(ctx, tx)
	if err != nil {
		return Row{}, err
	}
	deriveRows(rows)
	for _, r := range rows {
		if r.ID == id {
			return r, nil
		}
	}
	return Row{}, apperr.NotFound("chat row not found")
}

// occupiedPositionTx reports the first registered position source occupying
// position and, for chat_row collisions, the occupying row id.
func (m *Manager) occupiedPositionTx(ctx context.Context, tx storage.Tx, position int64) (source, rowID string, occupied bool, err error) {
	source, occupied, err = m.alloc.Occupied(ctx, tx, position)
	if err != nil || !occupied {
		return source, "", occupied, err
	}
	if source == chatRowSourceName {
		rerr := tx.QueryRow(ctx,
			`SELECT id FROM chat_row WHERE position = ? ORDER BY id ASC LIMIT 1`, position).Scan(&rowID)
		if rerr != nil {
			if errors.Is(rerr, storage.ErrNoRows) {
				return source, "", true, nil
			}
			return "", "", false, rerr
		}
	}
	return source, rowID, true, nil
}

// NextHistoryPositionTx allocates the next free history position for chatID
// inside the caller's transaction using the single allocator over all
// registered position sources plus the chat's in-memory overlay stage
// reservations. W5 image rows call it from chat.WriteTx or another held
// Session transaction; the caller must hold the per-chat session lock across
// the allocation and insert (the raw allocator is not exposed). The same
// allocation rules apply as AppendRow: 0 when no source has rows/reservations,
// otherwise max + PositionGap with the overflow guard.
func (m *Manager) NextHistoryPositionTx(ctx context.Context, chatID string, tx storage.Tx) (int64, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	return m.alloc.Next(ctx, tx, m.reservedPositions(chatID))
}

// PositionOccupiedTx reports whether position is occupied by any registered
// position source or by an in-memory overlay stage reservation for chatID
// inside the caller's transaction. Callers hold the per-chat session lock like
// NextHistoryPositionTx.
func (m *Manager) PositionOccupiedTx(ctx context.Context, chatID string, tx storage.Tx, position int64) (bool, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	_, occupied, err := m.alloc.Occupied(ctx, tx, position)
	if err != nil || occupied {
		return occupied, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if ov := m.overlays[chatID]; ov != nil {
		for _, st := range ov.stages {
			if st.position == position {
				return true, nil
			}
		}
	}
	return false, nil
}

// RowPositionTx returns the committed position of one chat row inside the
// caller's transaction. Missing rows return typed NotFound. Callers hold the
// per-chat session lock like other tx-scoped owner helpers.
func (m *Manager) RowPositionTx(ctx context.Context, tx storage.Tx, rowID string) (int64, error) {
	if tx == nil {
		return 0, apperr.Internal(errors.New("chat: transaction is required"))
	}
	if ctx == nil {
		ctx = context.Background()
	}
	row, err := m.getRowTx(ctx, tx, rowID)
	if err != nil {
		return 0, err
	}
	return row.Position, nil
}

// EnsureHistoryPositionFreeTx rejects position when a committed chat row
// (other than ignoreRowID) or any other registered position source occupies it
// inside the caller's transaction. Chat-row collisions carry the existing_row
// detail; other source collisions carry the typed existing_source detail
// (PositionConflictDetailSource).
func (m *Manager) EnsureHistoryPositionFreeTx(ctx context.Context, tx storage.Tx, position int64, ignoreRowID string) error {
	if tx == nil {
		return apperr.Internal(errors.New("chat: transaction is required"))
	}
	if ctx == nil {
		ctx = context.Background()
	}
	return m.ensurePositionFreeTx(ctx, tx, position, strings.TrimSpace(ignoreRowID))
}

// ensurePositionFreeTx rejects a position occupied by a committed chat row
// (other than ignoreRowID) or any other registered position source using the
// shared allocator conflict shape: chat-row collisions carry existing_row and
// other sources carry existing_source (PositionConflictDetailSource).
func (m *Manager) ensurePositionFreeTx(ctx context.Context, tx storage.Tx, position int64, ignoreRowID string) error {
	var id string
	err := tx.QueryRow(ctx,
		`SELECT id FROM chat_row WHERE position = ? AND id <> ? ORDER BY id ASC LIMIT 1`,
		position, ignoreRowID).Scan(&id)
	if err == nil {
		return stagePositionConflict(position, chatRowSourceName, id)
	}
	if !errors.Is(err, storage.ErrNoRows) {
		return err
	}
	source, occupied, err := m.alloc.OccupiedExcept(ctx, tx, position, chatRowSourceName)
	if err != nil {
		return err
	}
	if occupied {
		return stagePositionConflict(position, source, "")
	}
	return nil
}

func (m *Manager) insertFTS(ctx context.Context, tx storage.Tx, rowID, text string) error {
	_, err := tx.Exec(ctx, `INSERT INTO chat_row_fts (row_id, text) VALUES (?, ?)`, rowID, text)
	return err
}

func (m *Manager) deleteFTS(ctx context.Context, tx storage.Tx, rowID string) error {
	_, err := tx.Exec(ctx, `DELETE FROM chat_row_fts WHERE row_id = ?`, rowID)
	return err
}

func (m *Manager) replaceFTS(ctx context.Context, tx storage.Tx, rowID, text string) error {
	if err := m.deleteFTS(ctx, tx, rowID); err != nil {
		return err
	}
	return m.insertFTS(ctx, tx, rowID, text)
}

// insertRowTx inserts one row and its FTS entry in the caller's transaction.
func (m *Manager) insertRowTx(ctx context.Context, tx storage.Tx, r Row) error {
	if err := validateRowFields(r.Role, r.Origin, r.Meta); err != nil {
		return err
	}
	if err := m.ensurePositionFreeTx(ctx, tx, r.Position, ""); err != nil {
		return err
	}
	metaJSON, err := encodeRowMeta(r)
	if err != nil {
		return err
	}
	if _, err := tx.Exec(ctx,
		`INSERT INTO chat_row (id, position, role, text, summary, compressed_text, compressed_at,
		 compressed_model, origin, member_id, meta_json, created_at, updated_at, revision)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		r.ID, r.Position, r.Role, r.Text, r.Summary, r.CompressedText, r.CompressedAt,
		r.CompressedModel, r.Origin, r.MemberID, metaJSON, r.CreatedAt, r.UpdatedAt, r.Revision); err != nil {
		return err
	}
	return m.insertFTS(ctx, tx, r.ID, r.Text)
}

// editRowTx replaces a row's text with revision CAS, clearing summary and
// compressed columns, refreshing FTS, and revoking any compression lease in
// the same transaction.
func (m *Manager) editRowTx(ctx context.Context, tx storage.Tx, id string, expectedRevision int64, text string, now int64) (Row, error) {
	current, err := m.getRowTx(ctx, tx, id)
	if err != nil {
		return Row{}, err
	}
	if current.Revision != expectedRevision {
		derived, derr := m.deriveRowTx(ctx, tx, current.ID)
		if derr != nil {
			return Row{}, derr
		}
		return Row{}, apperr.Conflict("chat row revision conflict", derived)
	}
	matched, err := storage.ExecCAS(ctx, tx,
		`UPDATE chat_row
		 SET text = ?, summary = '', compressed_text = '', compressed_at = 0, compressed_model = '',
		     updated_at = ?, revision = revision + 1
		 WHERE id = ? AND revision = ?`,
		text, now, current.ID, expectedRevision)
	if err != nil {
		return Row{}, err
	}
	if !matched {
		fresh, gerr := m.deriveRowTx(ctx, tx, current.ID)
		if gerr != nil {
			return Row{}, gerr
		}
		return Row{}, apperr.Conflict("chat row revision conflict", fresh)
	}
	if err := m.replaceFTS(ctx, tx, current.ID, text); err != nil {
		return Row{}, err
	}
	if err := compress.RevokeLeaseTx(ctx, tx, current.ID); err != nil {
		return Row{}, err
	}
	updated := current
	updated.Text = text
	updated.Summary = ""
	updated.CompressedText = ""
	updated.CompressedAt = 0
	updated.CompressedModel = ""
	updated.UpdatedAt = now
	updated.Revision = current.Revision + 1
	return updated, nil
}

// editRowSummaryTx replaces one row's summary with revision CAS and a revision
// bump. It does not change text, compressed columns, or FTS. Missing rows
// return apperr.NotFound("turn not found").
func (m *Manager) editRowSummaryTx(ctx context.Context, tx storage.Tx, id string, expectedRevision int64, summary string, now int64) (Row, error) {
	current, err := m.getRowTx(ctx, tx, id)
	if err != nil {
		if apperr.Is(err, apperr.CodeNotFound) {
			return Row{}, apperr.NotFound("turn not found")
		}
		return Row{}, err
	}
	if current.Revision != expectedRevision {
		derived, derr := m.deriveRowTx(ctx, tx, current.ID)
		if derr != nil {
			return Row{}, derr
		}
		return Row{}, apperr.Conflict("chat row revision conflict", derived)
	}
	matched, err := storage.ExecCAS(ctx, tx,
		`UPDATE chat_row SET summary = ?, updated_at = ?, revision = revision + 1
		 WHERE id = ? AND revision = ?`,
		summary, now, current.ID, expectedRevision)
	if err != nil {
		return Row{}, err
	}
	if !matched {
		fresh, gerr := m.deriveRowTx(ctx, tx, current.ID)
		if gerr != nil {
			return Row{}, gerr
		}
		return Row{}, apperr.Conflict("chat row revision conflict", fresh)
	}
	derived, err := m.deriveRowTx(ctx, tx, current.ID)
	if err != nil {
		return Row{}, err
	}
	return derived, nil
}

// deleteRowRawTx deletes one chat_row row plus its FTS entry and compression
// lease in the caller's transaction.
func (m *Manager) deleteRowRawTx(ctx context.Context, tx storage.Tx, id string) error {
	if _, err := tx.Exec(ctx, `DELETE FROM chat_row WHERE id = ?`, id); err != nil {
		return err
	}
	if err := m.deleteFTS(ctx, tx, id); err != nil {
		return err
	}
	return compress.RevokeLeaseTx(ctx, tx, id)
}

// reservedPositions returns the current in-memory overlay positions for one
// chat. The caller must not hold m.mu.
func (m *Manager) reservedPositions(chatID string) []int64 {
	m.mu.Lock()
	defer m.mu.Unlock()
	ov := m.overlays[chatID]
	if ov == nil || len(ov.stages) == 0 {
		return nil
	}
	out := make([]int64, 0, len(ov.stages))
	for _, st := range ov.stages {
		out = append(out, st.position)
	}
	return out
}

// AppendRow appends one committed row. A nil position allocates through the
// shared allocator excluding overlay reservations. Pending overlay selections
// are flushed first (seal ordering). Row creation maintains FTS in the same
// transaction and publishes ChangeAppended after commit and session release.
func (m *Manager) AppendRow(ctx context.Context, chatID string, in RowInput) (Row, error) {
	if err := validateRowFields(in.Role, in.Origin, in.Meta); err != nil {
		return Row{}, err
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return Row{}, err
	}
	var pending []scroll.Change
	defer m.releaseAndPublish(sess, &pending)

	flushed, ferr := m.flushDirtyWithSession(ctx, sess, chatID)
	if ferr != nil {
		return Row{}, ferr
	}
	pending = flushed

	now := m.nowMs()
	var out Row
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		position := int64(0)
		if in.Position != nil {
			position = *in.Position
		} else {
			pos, err := m.alloc.Next(ctx, tx, m.reservedPositions(chatID))
			if err != nil {
				return err
			}
			position = pos
		}
		row := Row{
			ID:        library.NewID(),
			Position:  position,
			Role:      in.Role,
			Author:    in.Author,
			MemberID:  in.MemberID,
			Text:      in.Text,
			Origin:    in.Origin,
			Meta:      in.Meta,
			CreatedAt: now,
			UpdatedAt: now,
			Revision:  1,
		}
		if err := m.insertRowTx(ctx, tx, row); err != nil {
			return err
		}
		derived, err := m.deriveRowTx(ctx, tx, row.ID)
		if err != nil {
			return err
		}
		out = derived
		return nil
	})
	if err != nil {
		return Row{}, err
	}
	sess.Release()
	m.publishChanges(pending)
	pending = nil
	m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeAppended, RefID: out.ID})
	return out, nil
}

// EditRow edits one row's text with revision CAS. It refuses while a live
// action covers the chat (unless the context carries that action's owner id),
// flushes pending selections first, clears summary/compressed columns, updates
// FTS, revokes the compression lease in the same transaction, and publishes
// ChangeEdited with OldestTouched set to the row id after session release.
func (m *Manager) EditRow(ctx context.Context, chatID, rowID string, expectedRevision int64, text string) (Row, error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return Row{}, err
	}
	var pending []scroll.Change
	defer m.releaseAndPublish(sess, &pending)
	if err := m.checkLiveAction(ctx, chatID); err != nil {
		return Row{}, err
	}
	flushed, ferr := m.flushDirtyWithSession(ctx, sess, chatID)
	if ferr != nil {
		return Row{}, ferr
	}
	pending = flushed
	now := m.nowMs()
	var out Row
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		if _, err := m.editRowTx(ctx, tx, rowID, expectedRevision, text, now); err != nil {
			return err
		}
		derived, err := m.deriveRowTx(ctx, tx, rowID)
		if err != nil {
			return err
		}
		out = derived
		return nil
	})
	if err != nil {
		return Row{}, err
	}
	sess.Release()
	m.publishChanges(pending)
	pending = nil
	m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeEdited, OldestTouched: out.ID, RefID: out.ID})
	return out, nil
}

// DeleteRow deletes one row with revision CAS. Deleting a boundary row deletes
// its whole turn (the boundary and following rows until the next boundary) in
// the same transaction. All deleted rows lose their FTS entries and leases.
// Live actions refuse the mutation and pending selections flush first. Publishes
// ChangeDeleted with OldestTouched set to the earliest deleted row id after
// session release.
func (m *Manager) DeleteRow(ctx context.Context, chatID, rowID string, expectedRevision int64) error {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	var pending []scroll.Change
	defer m.releaseAndPublish(sess, &pending)
	if err := m.checkLiveAction(ctx, chatID); err != nil {
		return err
	}
	flushed, ferr := m.flushDirtyWithSession(ctx, sess, chatID)
	if ferr != nil {
		return ferr
	}
	pending = flushed
	var deletedIDs []string
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		current, err := m.getRowTx(ctx, tx, rowID)
		if err != nil {
			return err
		}
		if current.Revision != expectedRevision {
			derived, derr := m.deriveRowTx(ctx, tx, current.ID)
			if derr != nil {
				return derr
			}
			return apperr.Conflict("chat row revision conflict", derived)
		}
		rows, err := m.listAllRowsTx(ctx, tx)
		if err != nil {
			return err
		}
		idx := -1
		for i := range rows {
			if rows[i].ID == current.ID {
				idx = i
				break
			}
		}
		if idx < 0 {
			return apperr.NotFound("chat row not found")
		}
		end := idx + 1
		if isBoundaryRow(rows[idx]) {
			end = idx + 1
			for end < len(rows) && !isBoundaryRow(rows[end]) {
				end++
			}
		}
		for _, r := range rows[idx:end] {
			if err := m.deleteRowRawTx(ctx, tx, r.ID); err != nil {
				return err
			}
			deletedIDs = append(deletedIDs, r.ID)
		}
		return nil
	})
	if err != nil {
		return err
	}
	m.dropStagesForRows(chatID, deletedIDs)
	sess.Release()
	m.publishChanges(pending)
	pending = nil
	if len(deletedIDs) > 0 {
		m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeDeleted, OldestTouched: deletedIDs[0], RefID: deletedIDs[0]})
	}
	return nil
}

// DeleteRange deletes an inclusive row range bounded to one turn. Both ids
// must resolve and start must not follow end in (position, id) order. If start
// is a boundary row the entire turn (start through the row before the next
// boundary) is deleted; otherwise rows start..end are deleted inclusive and
// must stay within the same turn. Publishes ChangeDeleted with OldestTouched set
// to the earliest deleted row id after session release.
func (m *Manager) DeleteRange(ctx context.Context, chatID, startRowID, endRowID string) error {
	if strings.TrimSpace(startRowID) == "" || strings.TrimSpace(endRowID) == "" {
		return apperr.Validation("invalid delete range", "start_row_id and end_row_id are required")
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	var pending []scroll.Change
	defer m.releaseAndPublish(sess, &pending)
	if err := m.checkLiveAction(ctx, chatID); err != nil {
		return err
	}
	flushed, ferr := m.flushDirtyWithSession(ctx, sess, chatID)
	if ferr != nil {
		return ferr
	}
	pending = flushed
	var deletedIDs []string
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		rows, err := m.listAllRowsTx(ctx, tx)
		if err != nil {
			return err
		}
		startIdx, endIdx := -1, -1
		for i := range rows {
			if rows[i].ID == startRowID {
				startIdx = i
			}
			if rows[i].ID == endRowID {
				endIdx = i
			}
		}
		if startIdx < 0 || endIdx < 0 {
			return apperr.NotFound("chat row not found")
		}
		if startIdx > endIdx {
			return apperr.Validation("invalid delete range", "start row follows end row")
		}
		deriveRows(rows)
		startRow, endRow := rows[startIdx], rows[endIdx]
		delStart, delEnd := startIdx, endIdx+1
		if isBoundaryRow(startRow) {
			if endRow.TurnOrdinal != startRow.TurnOrdinal {
				return apperr.Validation("invalid delete range", "range spans multiple turns")
			}
			delEnd = startIdx + 1
			for delEnd < len(rows) && !isBoundaryRow(rows[delEnd]) {
				delEnd++
			}
		} else {
			if isBoundaryRow(endRow) {
				return apperr.Validation("invalid delete range", "range must not end on a boundary row")
			}
			if endRow.TurnOrdinal != startRow.TurnOrdinal {
				return apperr.Validation("invalid delete range", "range spans multiple turns")
			}
		}
		for _, r := range rows[delStart:delEnd] {
			if err := m.deleteRowRawTx(ctx, tx, r.ID); err != nil {
				return err
			}
			deletedIDs = append(deletedIDs, r.ID)
		}
		return nil
	})
	if err != nil {
		return err
	}
	m.dropStagesForRows(chatID, deletedIDs)
	sess.Release()
	m.publishChanges(pending)
	pending = nil
	if len(deletedIDs) > 0 {
		m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeDeleted, OldestTouched: deletedIDs[0], RefID: deletedIDs[0]})
	}
	return nil
}

// MoveRow repositions one row relative to a before and/or after neighbor (at
// least one; both allowed). With exactly one neighbor the computed position is
// that neighbor's position minus/plus PositionGap; with both neighbors before
// must precede after in (position, id) order and the new position is the
// integer midpoint of their positions. Computed positions must be non-negative
// and at most maxPosition (overflow rejects); moving before a row at position 0
// is rejected rather than renumbering other rows. The position must be free of
// committed chat rows and all other registered position sources. Only the
// moved row's position, updated_at, and revision change (text and FTS are
// untouched). Publishes ChangeReordered after session release.
func (m *Manager) MoveRow(ctx context.Context, chatID, rowID, beforeRowID, afterRowID string) (Row, error) {
	rowID = strings.TrimSpace(rowID)
	beforeRowID = strings.TrimSpace(beforeRowID)
	afterRowID = strings.TrimSpace(afterRowID)
	if rowID == "" {
		return Row{}, apperr.Validation("invalid row move", "row id is required")
	}
	if beforeRowID == "" && afterRowID == "" {
		return Row{}, apperr.Validation("invalid row move", "before_row_id or after_row_id is required")
	}
	if beforeRowID == rowID || afterRowID == rowID {
		return Row{}, apperr.Validation("invalid row move", "neighbors must differ from the moved row")
	}
	if beforeRowID != "" && beforeRowID == afterRowID {
		return Row{}, apperr.Validation("invalid row move", "before and after neighbors must differ")
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return Row{}, err
	}
	var pending []scroll.Change
	defer m.releaseAndPublish(sess, &pending)
	if err := m.checkLiveAction(ctx, chatID); err != nil {
		return Row{}, err
	}
	flushed, ferr := m.flushDirtyWithSession(ctx, sess, chatID)
	if ferr != nil {
		return Row{}, ferr
	}
	pending = flushed
	now := m.nowMs()
	var out Row
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		moved, err := m.getRowTx(ctx, tx, rowID)
		if err != nil {
			return err
		}
		var before, after Row
		if beforeRowID != "" {
			before, err = m.getRowTx(ctx, tx, beforeRowID)
			if err != nil {
				return err
			}
		}
		if afterRowID != "" {
			after, err = m.getRowTx(ctx, tx, afterRowID)
			if err != nil {
				return err
			}
		}
		var newPos int64
		switch {
		case beforeRowID == "":
			newPos = after.Position - PositionGap
		case afterRowID == "":
			newPos = before.Position + PositionGap
		default:
			if !rowOrderLess(before.Position, before.ID, after.Position, after.ID) {
				return apperr.Validation("invalid row move", "before neighbor must precede after neighbor")
			}
			gap := after.Position - before.Position
			if gap <= 1 {
				return apperr.Validation("invalid row move", "no position gap between neighbors")
			}
			newPos = before.Position + gap/2
			if newPos <= before.Position || newPos >= after.Position {
				return apperr.Validation("invalid row move", "no position gap between neighbors")
			}
		}
		if newPos < 0 {
			return apperr.Validation("invalid row move", "computed position must be >= 0")
		}
		if newPos > maxPosition {
			return apperr.Validation("invalid row move", "computed position overflow")
		}
		if err := m.ensurePositionFreeTx(ctx, tx, newPos, moved.ID); err != nil {
			return err
		}
		matched, err := storage.ExecCAS(ctx, tx,
			`UPDATE chat_row SET position = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?`,
			newPos, now, moved.ID, moved.Revision)
		if err != nil {
			return err
		}
		if !matched {
			fresh, gerr := m.deriveRowTx(ctx, tx, moved.ID)
			if gerr != nil {
				return gerr
			}
			return apperr.Conflict("chat row revision conflict", fresh)
		}
		derived, err := m.deriveRowTx(ctx, tx, moved.ID)
		if err != nil {
			return err
		}
		out = derived
		return nil
	})
	if err != nil {
		return Row{}, err
	}
	sess.Release()
	m.publishChanges(pending)
	pending = nil
	m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeReordered, OldestTouched: out.ID, RefID: out.ID})
	return out, nil
}

// DeleteResponse is the R6 response delete entry point: it deletes one
// non-boundary response row with revision CAS (deleting a boundary turn uses
// DeleteRow). Greeting/boundary rows are rejected with validation. Live guards
// and selection flush match other row mutations; publishes ChangeDeleted after
// session release.
func (m *Manager) DeleteResponse(ctx context.Context, chatID, rowID string, expectedRevision int64) error {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	var pending []scroll.Change
	defer m.releaseAndPublish(sess, &pending)
	if err := m.checkLiveAction(ctx, chatID); err != nil {
		return err
	}
	flushed, ferr := m.flushDirtyWithSession(ctx, sess, chatID)
	if ferr != nil {
		return ferr
	}
	pending = flushed
	var deletedID string
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		current, err := m.getRowTx(ctx, tx, rowID)
		if err != nil {
			return err
		}
		if isBoundaryRow(current) {
			return apperr.Validation("invalid response delete", "boundary rows are not response rows")
		}
		if current.Revision != expectedRevision {
			derived, derr := m.deriveRowTx(ctx, tx, current.ID)
			if derr != nil {
				return derr
			}
			return apperr.Conflict("chat row revision conflict", derived)
		}
		if err := m.deleteRowRawTx(ctx, tx, current.ID); err != nil {
			return err
		}
		deletedID = current.ID
		return nil
	})
	if err != nil {
		return err
	}
	m.dropStagesForRows(chatID, []string{deletedID})
	sess.Release()
	m.publishChanges(pending)
	pending = nil
	m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeDeleted, OldestTouched: deletedID, RefID: deletedID})
	return nil
}
