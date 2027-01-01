package chat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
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
	// Expression is the feeling the selected text shows; empty = none chosen.
	Expression string `json:"expression,omitempty"`
	// Choices are the answers the selected text offers the user.
	Choices []string `json:"choices,omitempty"`
	// CutOff is set when a length limit ended the selected text.
	CutOff bool `json:"cut_off,omitempty"`
	// Pictures are the automatic pictures made for the selected text.
	Pictures []string `json:"pictures,omitempty"`
	// Background is what the chat shows behind its messages from here on.
	Background *Background `json:"background,omitempty"`
	// Music is what the chat plays from here on.
	Music *Music `json:"music,omitempty"`
	// Hidden keeps the row in the chat and out of everything sent to a model.
	Hidden bool `json:"hidden,omitempty"`
	// Asked marks a party reply the user asked for by name. A regenerate of its
	// turn keeps it.
	Asked bool `json:"asked,omitempty"`
	// Renames are the lines about new names after this message.
	Renames []Rename `json:"renames,omitempty"`
}

// Row is one committed chat log row plus derived parent/turn fields. Author is
// persisted internally in meta_json (the table has no author column).
type Row struct {
	ID          string  `json:"id"`
	Position    int64   `json:"position"`
	Parent      string  `json:"parent"`
	Role        string  `json:"role"`
	Author      string  `json:"author"`
	MemberID    string  `json:"member_id"`
	Text        string  `json:"text"`
	Origin      string  `json:"origin"`
	Meta        RowMeta `json:"meta"`
	TurnOrdinal int     `json:"turn_ordinal"`
	// Variants and VariantIndex are the reply alternatives (see variants.go).
	Variants     []string `json:"variants"`
	VariantIndex int      `json:"variant_index"`
	// Stage is the generation stage that committed the row (empty otherwise).
	Stage           string `json:"-"`
	Summary         string `json:"-"`
	CompressedText  string `json:"-"`
	CompressedAt    int64  `json:"-"`
	CompressedModel string `json:"-"`
	// Marks are the expressions and choices of all variants (see marks.go).
	Marks     map[string]TextMarks `json:"-"`
	CreatedAt int64                `json:"created_at"`
	UpdatedAt int64                `json:"updated_at"`
	Revision  int64                `json:"revision"`
}

// rowMetaRecord is the internal meta_json envelope.
type rowMetaRecord struct {
	Phase  string `json:"phase,omitempty"`
	JobID  string `json:"job_id,omitempty"`
	Author string `json:"author,omitempty"`
	Stage  string `json:"stage,omitempty"`
	// Hidden is also read by the compression scan (compress.Scan).
	Hidden bool `json:"hidden,omitempty"`
	Asked  bool `json:"asked,omitempty"`

	Renames []Rename `json:"renames,omitempty"`

	Marks map[string]TextMarks `json:"marks,omitempty"`
}

// RowInput is the append surface for one committed row. Position nil allocates
// from the shared allocator while excluding current stage reservations.
type RowInput struct {
	Role     string
	Author   string
	MemberID string
	Text     string
	Origin   string
	Meta     RowMeta
	Position *int64
}

// rowFields lists the stored row columns in scanRow order. chat_row and
// replaced_row share them.
const rowFields = `id, position, role, text, summary, compressed_text, compressed_at,
	compressed_model, origin, member_id, meta_json, created_at, updated_at, revision,
	variants_json, variant_index`

const rowColumns = `SELECT ` + rowFields + ` FROM chat_row`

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
	raw, err := json.Marshal(rowMetaRecord{Phase: r.Meta.Phase, JobID: r.Meta.JobID, Author: r.Author, Stage: r.Stage, Hidden: r.Meta.Hidden, Asked: r.Meta.Asked, Renames: r.Meta.Renames, Marks: r.Marks})
	if err != nil {
		return "", apperr.Internal(err)
	}
	return string(raw), nil
}

func scanRow(sc storage.Row) (Row, error) {
	var (
		r            Row
		metaJSON     string
		variantsJSON string
	)
	if err := sc.Scan(
		&r.ID, &r.Position, &r.Role, &r.Text, &r.Summary, &r.CompressedText,
		&r.CompressedAt, &r.CompressedModel, &r.Origin, &r.MemberID,
		&metaJSON, &r.CreatedAt, &r.UpdatedAt, &r.Revision,
		&variantsJSON, &r.VariantIndex,
	); err != nil {
		return Row{}, err
	}
	if strings.TrimSpace(metaJSON) != "" && strings.TrimSpace(metaJSON) != "null" {
		var meta rowMetaRecord
		if err := json.Unmarshal([]byte(metaJSON), &meta); err != nil {
			return Row{}, apperr.Internal(fmt.Errorf("chat row meta: %w", err))
		}
		r.Meta = RowMeta{Phase: meta.Phase, JobID: meta.JobID, Hidden: meta.Hidden, Asked: meta.Asked, Renames: meta.Renames}
		if r.Marks = meta.Marks; len(r.Marks) > 0 {
			marks := r.Marks[textKey(r.Text)]
			r.Meta.Expression, r.Meta.Choices, r.Meta.CutOff, r.Meta.Pictures, r.Meta.Background, r.Meta.Music = marks.Expression, marks.Choices, marks.CutOff, marks.Pictures, marks.Background, marks.Music
		}
		r.Author = meta.Author
		r.Stage = meta.Stage
	}
	variants, err := decodeVariants(variantsJSON)
	if err != nil {
		return Row{}, err
	}
	r.Variants = variants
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
	return queryRowsTx(ctx, tx, rowColumns+` ORDER BY position ASC, id ASC`)
}

func queryRowsTx(ctx context.Context, tx storage.Tx, query string, args ...any) ([]Row, error) {
	rows, err := tx.Query(ctx, query, args...)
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
// registered position sources plus the chat's in-memory stage
// reservations. Image rows call it from chat.WriteTx or another held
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
// position source or by an in-memory stage reservation for chatID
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
	return slices.Contains(m.reservedPositions(chatID), position), nil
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
	variantsJSON, err := encodeVariants(r.Variants)
	if err != nil {
		return err
	}
	if _, err := tx.Exec(ctx,
		`INSERT INTO chat_row (id, position, role, text, summary, compressed_text, compressed_at,
		 compressed_model, origin, member_id, meta_json, created_at, updated_at, revision,
		 variants_json, variant_index)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		r.ID, r.Position, r.Role, r.Text, r.Summary, r.CompressedText, r.CompressedAt,
		r.CompressedModel, r.Origin, r.MemberID, metaJSON, r.CreatedAt, r.UpdatedAt, r.Revision,
		variantsJSON, r.VariantIndex); err != nil {
		return err
	}
	if err := m.insertFTS(ctx, tx, r.ID, r.Text); err != nil {
		return err
	}
	return m.rowAddedTx(ctx, tx, r)
}

// currentRowTx loads one row for a mutation, rejecting a stale expected
// revision with the current row in the conflict details.
func (m *Manager) currentRowTx(ctx context.Context, tx storage.Tx, id string, expectedRevision int64) (Row, error) {
	current, err := m.getRowTx(ctx, tx, id)
	if err != nil {
		return Row{}, err
	}
	if current.Revision != expectedRevision {
		derived, err := m.deriveRowTx(ctx, tx, current.ID)
		if err != nil {
			return Row{}, err
		}
		return Row{}, apperr.Conflict("chat row revision conflict", derived)
	}
	return current, nil
}

// editRowTx replaces a row's text, and with it the selected variant, with
// revision CAS.
func (m *Manager) editRowTx(ctx context.Context, tx storage.Tx, id string, expectedRevision int64, text string, now int64) error {
	current, err := m.currentRowTx(ctx, tx, id, expectedRevision)
	if err != nil {
		return err
	}
	variants := slices.Clone(current.Variants)
	if len(variants) > 0 {
		variants[current.VariantIndex] = text
	}
	return m.writeRowTextTx(ctx, tx, current, text, variants, current.VariantIndex, now, true)
}

// writeRowTextTx is the only writer of a committed row's text. It stores the
// variants with it, clears summary and compressed columns, refreshes FTS, and
// revokes any compression lease in the caller's transaction, which also read
// current. keepMark says the new text is the old one changed, not another
// variant, so it keeps the same marks.
func (m *Manager) writeRowTextTx(ctx context.Context, tx storage.Tx, current Row, text string, variants []string, selected int, now int64, keepMark bool) error {
	variantsJSON, err := encodeVariants(variants)
	if err != nil {
		return err
	}
	if _, err := tx.Exec(ctx,
		`UPDATE chat_row
		 SET text = ?, variants_json = ?, variant_index = ?, summary = '', compressed_text = '',
		     compressed_at = 0, compressed_model = '', updated_at = ?, revision = revision + 1
		 WHERE id = ?`,
		text, variantsJSON, selected, now, current.ID); err != nil {
		return err
	}
	oldText := current.Text
	marks := current.Marks[textKey(current.Text)]
	marks.CutOff = false // the changed text is not the one the limit ended
	if keepMark && !marks.empty() {
		current.Marks[textKey(text)] = marks
		current.Text, current.Variants = text, variants
		current.Marks = keepMarks(current.Marks, current)
		metaJSON, err := encodeRowMeta(current)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE chat_row SET meta_json = ? WHERE id = ?`, metaJSON, current.ID); err != nil {
			return err
		}
	}
	// current.Text may already hold the new text after the marks moved.
	if err := m.rowTextChangedTx(ctx, tx, current.ID, oldText, text, keepMark); err != nil {
		return err
	}
	if err := m.replaceFTS(ctx, tx, current.ID, text); err != nil {
		return err
	}
	return compress.RevokeLeaseTx(ctx, tx, current.ID)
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

// reservedPositions returns the current in-memory stage reservations and the
// positions held by a running regenerate for one chat. The caller must not hold m.mu.
func (m *Manager) reservedPositions(chatID string) []int64 {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := append([]int64(nil), m.held[chatID]...)
	for _, position := range m.reserved[chatID] {
		out = append(out, *position)
	}
	return out
}

// AppendRow appends one committed row. A nil position allocates through the
// shared allocator excluding stage reservations. Row creation maintains FTS in the same
// transaction and publishes ChangeAppended after commit and session release.
func (m *Manager) AppendRow(ctx context.Context, chatID string, in RowInput) (Row, error) {
	if err := validateRowFields(in.Role, in.Origin, in.Meta); err != nil {
		return Row{}, err
	}
	if err := m.finishSettlement(ctx, chatID); err != nil {
		return Row{}, err
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return Row{}, err
	}
	defer sess.Release()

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
	m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeAppended, RefID: out.ID})
	return out, nil
}

// EditRow edits one row's text with revision CAS. It refuses while a live
// action covers the chat (unless the context carries that action's owner id),
// replaces the selected variant's text, clears summary/compressed columns, updates
// FTS, revokes the compression lease in the same transaction, and publishes
// ChangeEdited with OldestTouched set to the row id after session release.
func (m *Manager) EditRow(ctx context.Context, chatID, rowID string, expectedRevision int64, text string) (Row, error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return Row{}, err
	}
	defer sess.Release()
	if err := m.checkLiveAction(ctx, chatID); err != nil {
		return Row{}, err
	}
	now := m.nowMs()
	var out Row
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		if err := m.editRowTx(ctx, tx, rowID, expectedRevision, text, now); err != nil {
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
	m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeEdited, OldestTouched: out.ID, RefID: out.ID})
	return out, nil
}

// SetRowHidden hides one message from the prompt, or shows it again, with
// revision CAS. The row, its variants and its compressed text stay as they are;
// only PromptSource and the compression scan leave a hidden row out. To the
// scroll engine a hidden row is an edited one: a cached prefix that holds it is
// rebuilt, any other stays.
func (m *Manager) SetRowHidden(ctx context.Context, chatID, rowID string, expectedRevision int64, hidden bool) (Row, error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return Row{}, err
	}
	defer sess.Release()
	if err := m.checkLiveAction(ctx, chatID); err != nil {
		return Row{}, err
	}
	changed := false
	var out Row
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		row, err := m.currentRowTx(ctx, tx, rowID, expectedRevision)
		if err != nil {
			return err
		}
		if row.Role == "system" {
			return apperr.Validation("invalid chat row", "system rows are never part of the prompt")
		}
		if changed = row.Meta.Hidden != hidden; changed {
			row.Meta.Hidden = hidden
			raw, err := encodeRowMeta(row)
			if err != nil {
				return err
			}
			if _, err := tx.Exec(ctx,
				`UPDATE chat_row SET meta_json = ?, updated_at = ?, revision = revision + 1 WHERE id = ?`,
				raw, m.nowMs(), row.ID); err != nil {
				return err
			}
			if err := compress.RevokeLeaseTx(ctx, tx, row.ID); err != nil {
				return err
			}
		}
		out, err = m.deriveRowTx(ctx, tx, row.ID)
		return err
	})
	if err != nil {
		return Row{}, err
	}
	sess.Release()
	if changed {
		m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeEdited, OldestTouched: out.ID, RefID: out.ID})
	}
	return out, nil
}

// DeleteRow deletes one row with revision CAS. Deleting a boundary row deletes
// its whole turn (the boundary and following rows until the next boundary).
func (m *Manager) DeleteRow(ctx context.Context, chatID, rowID string, expectedRevision int64) error {
	return m.deleteRows(ctx, chatID, func(rows []Row) (int, int, error) {
		idx := slices.IndexFunc(rows, func(r Row) bool { return r.ID == rowID })
		if idx < 0 {
			return 0, 0, apperr.NotFound("chat row not found")
		}
		if rows[idx].Revision != expectedRevision {
			return 0, 0, apperr.Conflict("chat row revision conflict", rows[idx])
		}
		if isBoundaryRow(rows[idx]) {
			return idx, turnEnd(rows, idx), nil
		}
		return idx, idx + 1, nil
	})
}

// DeleteRange deletes an inclusive row range. Both ids must resolve and start
// must not follow end in (position, id) order. A range that ends at the last
// row of the chat may start anywhere: it takes the chat back to the row before
// start. Any other range stays within one turn, and a boundary start then
// deletes the entire turn. Naming the last row also refuses the request when
// the chat has grown since the caller read it.
func (m *Manager) DeleteRange(ctx context.Context, chatID, startRowID, endRowID string) error {
	if strings.TrimSpace(startRowID) == "" || strings.TrimSpace(endRowID) == "" {
		return apperr.Validation("invalid delete range", "start_row_id and end_row_id are required")
	}
	return m.deleteRows(ctx, chatID, func(rows []Row) (int, int, error) {
		start := slices.IndexFunc(rows, func(r Row) bool { return r.ID == startRowID })
		end := slices.IndexFunc(rows, func(r Row) bool { return r.ID == endRowID })
		switch {
		case start < 0 || end < 0:
			return 0, 0, apperr.NotFound("chat row not found")
		case start > end:
			return 0, 0, apperr.Validation("invalid delete range", "start row follows end row")
		case end == len(rows)-1:
			return start, end + 1, nil
		case end >= turnEnd(rows, start):
			return 0, 0, apperr.Validation("a range over several turns must end at the last message of the chat", "end_row_id")
		case isBoundaryRow(rows[start]):
			return start, turnEnd(rows, start), nil
		}
		return start, end + 1, nil
	})
}

// turnEnd returns the index after the last row of the turn that holds rows[i].
func turnEnd(rows []Row, i int) int {
	for i++; i < len(rows) && !isBoundaryRow(rows[i]); i++ {
	}
	return i
}

// deleteRows deletes rows[from:to] of the chat's ordered rows as pick chooses
// them, in one transaction: rows with their search entries and leases, values
// their replies stored, and what hangs on a deleted turn. Live actions refuse
// it. Publishes ChangeDeleted with OldestTouched set to the earliest deleted row
// id after session release.
func (m *Manager) deleteRows(ctx context.Context, chatID string, pick func(rows []Row) (from, to int, err error)) error {
	// Rows a failed regenerate still has to put back must not return later.
	if err := m.finishSettlement(ctx, chatID); err != nil {
		return err
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	defer sess.Release()
	if err := m.checkLiveAction(ctx, chatID); err != nil {
		return err
	}
	var (
		deletedIDs []string
		cut        *scroll.TailCut
		renamed    bool
	)
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		rows, err := m.listAllRowsTx(ctx, tx)
		if err != nil {
			return err
		}
		deriveRows(rows)
		from, to, err := pick(rows)
		if err != nil {
			return err
		}
		// Taking the chat back undoes its renames; one message that goes leaves
		// them to the message before it.
		if to == len(rows) && (to-from > 1 || isBoundaryRow(rows[from])) {
			if renamed, err = m.undoRenamesTx(ctx, tx, rows[from:to]); err != nil {
				return err
			}
		} else if from > 0 {
			if err := m.carryRenamesTx(ctx, tx, rows[from-1], rows[from:to]); err != nil {
				return err
			}
		}
		var boundaryIDs []string
		for _, r := range rows[from:to] {
			if err := m.deleteRowRawTx(ctx, tx, r.ID); err != nil {
				return err
			}
			deletedIDs = append(deletedIDs, r.ID)
			if isBoundaryRow(r) {
				boundaryIDs = append(boundaryIDs, r.ID)
			}
		}
		if to == len(rows) {
			cut = &scroll.TailCut{Removed: deletedIDs}
			if from > 0 {
				cut.LastKept = rows[from-1].ID
			}
		}
		if m.hooks.TurnsDeleted != nil && len(boundaryIDs) > 0 {
			if err := m.hooks.TurnsDeleted(ctx, tx, boundaryIDs); err != nil {
				return err
			}
		}
		return m.rowsGoneTx(ctx, tx, deletedIDs)
	})
	if err != nil {
		return err
	}
	sess.Release()
	m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeDeleted, OldestTouched: deletedIDs[0], RefID: deletedIDs[0], Tail: cut})
	if renamed {
		m.namesCameBack(chatID)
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
	defer sess.Release()
	if err := m.checkLiveAction(ctx, chatID); err != nil {
		return Row{}, err
	}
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
		// Another message may be the newest one with stored values now.
		return m.rowAddedTx(ctx, tx, derived)
	})
	if err != nil {
		return Row{}, err
	}
	sess.Release()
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
	defer sess.Release()
	if err := m.checkLiveAction(ctx, chatID); err != nil {
		return err
	}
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
		return m.rowsGoneTx(ctx, tx, []string{deletedID})
	})
	if err != nil {
		return err
	}
	sess.Release()
	m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeDeleted, OldestTouched: deletedID, RefID: deletedID})
	return nil
}
