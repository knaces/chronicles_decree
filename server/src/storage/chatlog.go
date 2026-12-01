// Chat turn repos (chatlog table in Chat_[ID].db). SQL lives here;
// the chat package owns session semantics and calls these.
//
// Ordering is position-based: chatlog.position (REAL) is the display
// order, written with midpoint moves + rebalance. id is identity only.
//
// This file owns the row type and the append/copy paths. Reads live in
// chatlog_read.go, single-row edits in chatlog_edit.go, compression state in
// chatlog_compressed.go, ordering in chatlog_position.go, and deletion in
// chatlog_delete.go.
package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

const (
	// positionSpacing is the gap used for appends and rebalancing.
	positionSpacing = 1000.0
	// minPositionGap: below this two adjacent positions are too close
	// for another midpoint; the table is rebalanced.
	minPositionGap = 1e-7
)

// ChatTurn is one chatlog row. Member attributes the turn to a party
// member: 0 = the original user, >0 = a party member id, NULL = an
// internal system row (greeting materialization, system inserts).
// LLM-ness lives on the party row (persona/config), not here.
type ChatTurn struct {
	ID     int64  `json:"id"`
	TS     int64  `json:"ts"`
	Role   string `json:"role"` // API role: user | assistant | system
	Member *int64 `json:"member"`
	Text   string `json:"text"`
	// Summary is the stored <preplan>/old-history anchor, written by command
	// rules (the seeded preplan_summary rule by default).
	Summary *string `json:"summary,omitempty"`
	// Compressed reports compressed_text present; set back to false
	// when text is modified so the background compressor recompresses.
	// compressed=0 + compressed_text=NULL is the compressor's work
	// queue: no active compression at prompt time (spec Â§4A).
	Compressed     bool    `json:"compressed"`
	CompressedText *string `json:"compressed_text,omitempty"`
	// Origin marks derived turns: '' normal, 'greeting' the scenario
	// opening message, 'continue' a continuation of the tail, 'party'
	// party reaction, 'universe' universe reaction. Attribution lives on
	// Member.
	Origin string `json:"origin,omitempty"`
	// Meta records ownership and reply targeting. Legacy rows decode to
	// an empty value.
	Meta TurnMeta `json:"meta,omitempty"`
	// Position is the display order (REAL; midpoint insert + rebalance).
	Position float64 `json:"position"`
	// ParentID is the primary reply target (0 = root). The column is
	// authoritative; meta.reply_to_turn_id is a legacy read fallback only.
	ParentID int64 `json:"parent_id,omitempty"`
	// ParentIDs is the complete ordered parent set for grouped reactions.
	// The primary parent is first, so ParentID always equals ParentIDs[0]
	// when the list is non-empty. Normal rows keep it empty.
	ParentIDs []int64 `json:"parent_ids,omitempty"`
}

// AppendChatTurn inserts one chatlog row. summary may be empty (NULL);
// the reply path writes it later through the command pipeline.
func (m *Manager) AppendChatTurn(ctx context.Context, chatID int64, role string, member *int64, text, summary string) (ChatTurn, error) {
	return m.AppendChatTurnOrigin(ctx, chatID, role, member, text, summary, "")
}

// AppendChatTurnOrigin inserts one row with an origin marker.
func (m *Manager) AppendChatTurnOrigin(ctx context.Context, chatID int64, role string, member *int64, text, summary, origin string) (ChatTurn, error) {
	return m.AppendChatTurnMeta(ctx, chatID, role, member, text, summary, origin, TurnMeta{})
}

// AppendChatTurnAtMeta inserts one row at an explicit position.
func (m *Manager) AppendChatTurnAtMeta(ctx context.Context, chatID int64, role string, member *int64, text, summary, origin string, position float64, meta TurnMeta) (ChatTurn, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return ChatTurn{}, err
	}
	var memberArg, summaryArg any
	if member != nil {
		memberArg = *member
	}
	if summary != "" {
		summaryArg = summary
	}
	parentID, parentIDsJSON, err := deriveTurnParents(ctx, db, origin, meta)
	if err != nil {
		return ChatTurn{}, err
	}
	res, err := db.ExecContext(ctx,
		`INSERT INTO chatlog (role, member, text, summary, position, origin, meta, parent_id, parent_ids)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		role, memberArg, text, summaryArg, position, origin, EncodeTurnMeta(meta),
		parentArg(parentID), parentIDsJSON)
	if err != nil {
		return ChatTurn{}, fmt.Errorf("storage: append chat turn at position: %w", err)
	}
	id, err := res.LastInsertId()
	if err != nil {
		return ChatTurn{}, fmt.Errorf("storage: append chat turn id: %w", err)
	}
	return m.ChatTurnByID(ctx, chatID, id)
}

// InsertChatTurns copies rows into a chat in one transaction, preserving
// timestamps, text, summaries, compression, position, origin, and meta,
// and assigning fresh ids. Used by branching (same profile, new chat).
func (m *Manager) InsertChatTurns(ctx context.Context, chatID int64, turns []ChatTurn) ([]ChatTurn, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return nil, err
	}
	tx, err := beginWrite(ctx, db)
	if err != nil {
		return nil, fmt.Errorf("storage: insert turns begin: %w", err)
	}
	stmt, err := tx.PrepareContext(ctx,
		`INSERT INTO chatlog (ts, role, member, text, summary, compressed, compressed_text, position, origin, meta)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
	if err != nil {
		_ = tx.Rollback()
		return nil, fmt.Errorf("storage: insert turns prepare: %w", err)
	}
	defer func() { _ = stmt.Close() }()
	ids := make([]int64, 0, len(turns))
	idMap := make(map[int64]int64, len(turns))
	for _, turn := range turns {
		res, err := stmt.ExecContext(ctx, insertTurnArgs(turn)...)
		if err != nil {
			_ = tx.Rollback()
			return nil, fmt.Errorf("storage: insert turn: %w", err)
		}
		id, err := res.LastInsertId()
		if err != nil {
			_ = tx.Rollback()
			return nil, fmt.Errorf("storage: insert turn id: %w", err)
		}
		ids = append(ids, id)
		if turn.ID > 0 {
			idMap[turn.ID] = id
		}
	}
	parentStmt, err := tx.PrepareContext(ctx,
		`UPDATE chatlog SET parent_id = ?, parent_ids = ? WHERE id = ?`)
	if err != nil {
		_ = tx.Rollback()
		return nil, fmt.Errorf("storage: insert turns parent prepare: %w", err)
	}
	defer func() { _ = parentStmt.Close() }()
	for i, turn := range turns {
		parentID, parentIDsJSON := remapParentColumns(turn, idMap)
		if _, err := parentStmt.ExecContext(ctx, parentArg(parentID), parentIDsJSON, ids[i]); err != nil {
			_ = tx.Rollback()
			return nil, fmt.Errorf("storage: insert turns parent: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("storage: insert turns commit: %w", err)
	}
	out := make([]ChatTurn, 0, len(ids))
	for _, id := range ids {
		turn, err := m.ChatTurnByID(ctx, chatID, id)
		if err != nil {
			return nil, err
		}
		out = append(out, turn)
	}
	return out, nil
}

// remapParentColumns maps copied parent references through idMap. An unmapped
// primary reference becomes the root; parent_ids keeps only mapped ids.
func remapParentColumns(turn ChatTurn, idMap map[int64]int64) (int64, string) {
	parent := int64(0)
	if mapped, ok := idMap[turn.ParentID]; ok {
		parent = mapped
	}
	parents := make([]int64, 0, len(turn.ParentIDs)+1)
	if parent != 0 {
		parents = append(parents, parent)
	}
	for _, id := range turn.ParentIDs {
		mapped, ok := idMap[id]
		if !ok || mapped == 0 || containsParentID(parents, mapped) {
			continue
		}
		parents = append(parents, mapped)
	}
	if parent == 0 && len(parents) > 0 {
		parent = parents[0]
	}
	if len(parents) < 2 {
		return parent, "[]"
	}
	raw, _ := json.Marshal(parents)
	return parent, string(raw)
}

// insertTurnArgs builds the bound values for one chatlog insert. Shared by
// the copy helpers so the column list lives in one place.
func insertTurnArgs(turn ChatTurn) []any {
	var memberArg, summaryArg, compressedArg any
	if turn.Member != nil {
		memberArg = *turn.Member
	}
	if turn.Summary != nil && *turn.Summary != "" {
		summaryArg = *turn.Summary
	}
	compressed := 0
	if turn.Compressed && turn.CompressedText != nil && *turn.CompressedText != "" {
		compressed = 1
		compressedArg = *turn.CompressedText
	}
	ts := turn.TS
	if ts <= 0 {
		ts = time.Now().Unix()
	}
	return []any{ts, turn.Role, memberArg, turn.Text, summaryArg,
		compressed, compressedArg, turn.Position, turn.Origin, EncodeTurnMeta(turn.Meta)}
}

// AppendChatTurnMeta inserts one row with origin and metadata.
func (m *Manager) AppendChatTurnMeta(ctx context.Context, chatID int64, role string, member *int64, text, summary, origin string, meta TurnMeta) (ChatTurn, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return ChatTurn{}, err
	}
	var memberArg, summaryArg any
	if member != nil {
		memberArg = *member
	}
	if summary != "" {
		summaryArg = summary
	}
	parentID, parentIDsJSON, err := deriveTurnParents(ctx, db, origin, meta)
	if err != nil {
		return ChatTurn{}, err
	}
	res, err := db.ExecContext(ctx,
		`INSERT INTO chatlog (role, member, text, summary, position, origin, meta, parent_id, parent_ids)
		 VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1000.0 FROM chatlog), ?, ?, ?, ?)`,
		role, memberArg, text, summaryArg, origin, EncodeTurnMeta(meta), parentArg(parentID), parentIDsJSON,
	)
	if err != nil {
		return ChatTurn{}, fmt.Errorf("storage: append chat turn: %w", err)
	}
	id, err := res.LastInsertId()
	if err != nil {
		return ChatTurn{}, fmt.Errorf("storage: append chat turn id: %w", err)
	}
	return m.ChatTurnByID(ctx, chatID, id)
}

// AppendReplyTx inserts an assistant turn and stamps activity in one
// transaction (the reply path).
func (m *Manager) AppendReplyTx(ctx context.Context, chatID int64, member *int64, text, summary, origin string) (ChatTurn, error) {
	return m.AppendReplyTxMeta(ctx, chatID, member, text, summary, origin, TurnMeta{})
}

// AppendReplyTxMeta inserts an assistant turn with metadata.
func (m *Manager) AppendReplyTxMeta(ctx context.Context, chatID int64, member *int64, text, summary, origin string, meta TurnMeta) (ChatTurn, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return ChatTurn{}, err
	}
	tx, err := beginWrite(ctx, db)
	if err != nil {
		return ChatTurn{}, fmt.Errorf("storage: append reply begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op

	id, err := insertChatTurnTx(ctx, tx, "assistant", member, text, summary, origin, meta)
	if err != nil {
		return ChatTurn{}, err
	}
	if err := touchActivityTx(ctx, tx); err != nil {
		return ChatTurn{}, err
	}
	turn, err := chatTurnByIDTx(ctx, tx, id)
	if err != nil {
		return ChatTurn{}, err
	}
	if err := tx.Commit(); err != nil {
		return ChatTurn{}, fmt.Errorf("storage: append reply commit: %w", err)
	}
	return turn, nil
}

func insertChatTurnTx(ctx context.Context, tx writeTx, role string, member *int64, text, summary, origin string, meta TurnMeta) (int64, error) {
	var memberArg, summaryArg any
	if member != nil {
		memberArg = *member
	}
	if summary != "" {
		summaryArg = summary
	}
	parentID, parentIDsJSON, err := deriveTurnParents(ctx, tx, origin, meta)
	if err != nil {
		return 0, err
	}
	res, err := tx.ExecContext(ctx,
		`INSERT INTO chatlog (role, member, text, summary, position, origin, meta, parent_id, parent_ids)
		 VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1000.0 FROM chatlog), ?, ?, ?, ?)`,
		role, memberArg, text, summaryArg, origin, EncodeTurnMeta(meta), parentArg(parentID), parentIDsJSON,
	)
	if err != nil {
		return 0, fmt.Errorf("storage: append chat turn: %w", err)
	}
	id, err := res.LastInsertId()
	if err != nil {
		return 0, fmt.Errorf("storage: append chat turn id: %w", err)
	}
	return id, nil
}

// insertChatTurnAtTx inserts one row at an explicit display position.
func insertChatTurnAtTx(ctx context.Context, tx writeTx, role string, member *int64, text, summary, origin string, position float64, meta TurnMeta) (int64, error) {
	var memberArg, summaryArg any
	if member != nil {
		memberArg = *member
	}
	if summary != "" {
		summaryArg = summary
	}
	parentID, parentIDsJSON, err := deriveTurnParents(ctx, tx, origin, meta)
	if err != nil {
		return 0, err
	}
	res, err := tx.ExecContext(ctx,
		`INSERT INTO chatlog (role, member, text, summary, position, origin, meta, parent_id, parent_ids)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		role, memberArg, text, summaryArg, position, origin, EncodeTurnMeta(meta), parentArg(parentID), parentIDsJSON,
	)
	if err != nil {
		return 0, fmt.Errorf("storage: append chat turn at position: %w", err)
	}
	id, err := res.LastInsertId()
	if err != nil {
		return 0, fmt.Errorf("storage: append chat turn id: %w", err)
	}
	return id, nil
}

// deriveTurnParents resolves the authoritative parent columns for a new row.
// Explicit meta reply/anchor ids win; otherwise the previous committed row is
// the parent (greetings stay at the root). Dangling references are cleared so
// the self-FK can never reject a legacy caller.
func deriveTurnParents(ctx context.Context, q rowQuerier, origin string, meta TurnMeta) (int64, string, error) {
	if origin == "greeting" {
		return 0, "[]", nil
	}
	parent := meta.ReplyToTurnID
	if parent == 0 {
		parent = meta.AnchorTurnID
	}
	if parent == 0 {
		var prev sql.NullInt64
		err := q.QueryRowContext(ctx,
			`SELECT id FROM chatlog ORDER BY position DESC, id DESC LIMIT 1`).Scan(&prev)
		switch {
		case errors.Is(err, sql.ErrNoRows):
		case err != nil:
			return 0, "", fmt.Errorf("storage: derive turn parent: %w", err)
		case prev.Valid:
			parent = prev.Int64
		}
	}
	exists := func(id int64) bool {
		if id <= 0 {
			return false
		}
		var n int
		err := q.QueryRowContext(ctx, `SELECT COUNT(*) FROM chatlog WHERE id = ?`, id).Scan(&n)
		return err == nil && n > 0
	}
	if parent != 0 && !exists(parent) {
		parent = 0
	}
	parents := make([]int64, 0, len(meta.ReplyToTurnIDs)+1)
	if parent != 0 {
		parents = append(parents, parent)
	}
	for _, id := range meta.ReplyToTurnIDs {
		if id == 0 || containsParentID(parents, id) || !exists(id) {
			continue
		}
		parents = append(parents, id)
	}
	if len(parents) < 2 {
		return parent, "[]", nil
	}
	raw, err := json.Marshal(parents)
	if err != nil {
		return 0, "", fmt.Errorf("storage: encode turn parents: %w", err)
	}
	return parent, string(raw), nil
}

func containsParentID(ids []int64, id int64) bool {
	for _, existing := range ids {
		if existing == id {
			return true
		}
	}
	return false
}

// parentArg binds 0 as SQL NULL so the self-FK never references a root.
func parentArg(id int64) any {
	if id == 0 {
		return nil
	}
	return id
}

func decodeParentIDs(raw string) []int64 {
	if raw == "" || raw == "[]" {
		return nil
	}
	var ids []int64
	if err := json.Unmarshal([]byte(raw), &ids); err != nil {
		return nil
	}
	return ids
}

func chatTurnByIDTx(ctx context.Context, tx writeTx, id int64) (ChatTurn, error) {
	row := tx.QueryRowContext(ctx,
		`SELECT id, ts, role, member, text, summary, compressed, compressed_text, position, origin, meta, parent_id, parent_ids
		 FROM chatlog WHERE id = ?`, id)
	t, err := scanChatTurn(row)
	if errors.Is(err, sql.ErrNoRows) {
		return ChatTurn{}, fmt.Errorf("storage: chat turn %d: %w", id, ErrNotFound)
	}
	if err != nil {
		return ChatTurn{}, fmt.Errorf("storage: get chat turn %d: %w", id, err)
	}
	return t, nil
}

func touchActivityTx(ctx context.Context, tx writeTx) error {
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO universe_settings (type, key, value) VALUES ('config', ?, ?)
		 ON CONFLICT (type, key) DO UPDATE SET value = excluded.value`,
		SettingLastActivity, fmt.Sprintf("%d", time.Now().Unix()),
	); err != nil {
		return fmt.Errorf("storage: touch activity: %w", err)
	}
	return nil
}
