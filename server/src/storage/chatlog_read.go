// Chat turn reads: display-ordered listing, the pull window, counts, and
// by-id lookup. The row type and append paths live in chatlog.go.
package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
)

// ListChatTurns returns all chatlog rows in display order
// (position, then id as a stable tiebreak).
func (m *Manager) ListChatTurns(ctx context.Context, chatID int64) ([]ChatTurn, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return nil, err
	}
	rows, err := db.QueryContext(ctx,
		`SELECT id, ts, role, member, text, summary, compressed, compressed_text, position, origin, meta, parent_id, parent_ids
		 FROM chatlog ORDER BY position, id`)
	if err != nil {
		return nil, fmt.Errorf("storage: list chat turns: %w", err)
	}
	defer func() { _ = rows.Close() }()
	turns := []ChatTurn{}
	for rows.Next() {
		t, err := scanChatTurn(rows)
		if err != nil {
			return nil, fmt.Errorf("storage: scan chat turn: %w", err)
		}
		turns = append(turns, t)
	}
	return turns, rows.Err()
}

// TurnWindowQuery selects one display-ordered pull window. Before is the
// oldest loaded position (exclusive); zero means the newest window. Focus
// is an optional turn id: the window ends at that turn's position.
// Role/Origin are exact matches; MemberNone selects internal rows
// (member IS NULL). Query is a case-insensitive substring of turn text.
type TurnWindowQuery struct {
	Before     float64
	BeforeSet  bool
	Limit      int
	Role       string
	Member     *int64
	MemberNone bool
	Origin     string
	Query      string
	Focus      int64
}

// TurnWindow is one pull window plus its continuation cursor.
type TurnWindow struct {
	Turns      []ChatTurn
	HasMore    bool
	NextBefore float64
}

const (
	// DefaultTurnWindow and MaxTurnWindow bound the UI pull amount.
	DefaultTurnWindow = 200
	MaxTurnWindow     = 500
)

// ListChatTurnsWindow returns up to Limit turns ending at Before (or at
// the focus turn). Rows stay in display order. Filters apply after the
// cursor and before the limit.
func (m *Manager) ListChatTurnsWindow(ctx context.Context, chatID int64, q TurnWindowQuery) (TurnWindow, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return TurnWindow{}, err
	}
	limit := q.Limit
	if limit <= 0 {
		limit = DefaultTurnWindow
	}
	if limit > MaxTurnWindow {
		limit = MaxTurnWindow
	}
	where := []string{"1=1"}
	args := []any{}
	var readTx *ReadTx
	var query rowQuerier = db
	if q.Focus > 0 {
		readTx, err = m.BeginChatRead(ctx, chatID)
		if err != nil {
			return TurnWindow{}, err
		}
		defer func() { _ = readTx.Rollback() }()
		query = readTx
		focus, err := m.chatTurnByIDWith(ctx, query, chatID, q.Focus)
		if err != nil {
			return TurnWindow{}, err
		}
		where = append(where, "position <= ?")
		args = append(args, focus.Position)
	} else if q.BeforeSet || q.Before != 0 {
		where = append(where, "position < ?")
		args = append(args, q.Before)
	}
	if q.Role != "" {
		where = append(where, "role = ?")
		args = append(args, q.Role)
	}
	if q.MemberNone {
		where = append(where, "member IS NULL")
	} else if q.Member != nil {
		where = append(where, "member = ?")
		args = append(args, *q.Member)
	}
	if q.Origin != "" {
		where = append(where, "origin = ?")
		args = append(args, q.Origin)
	}
	if text := strings.TrimSpace(q.Query); text != "" {
		where = append(where, "text LIKE ? ESCAPE '\\'")
		args = append(args, "%"+escapeLike(text)+"%")
	}
	args = append(args, limit+1)
	rows, err := query.QueryContext(ctx,
		`SELECT id, ts, role, member, text, summary, compressed, compressed_text, position, origin, meta, parent_id, parent_ids
		 FROM chatlog WHERE `+strings.Join(where, " AND ")+`
		 ORDER BY position DESC, id DESC LIMIT ?`, args...)
	if err != nil {
		return TurnWindow{}, fmt.Errorf("storage: list chat turn window: %w", err)
	}
	defer func() { _ = rows.Close() }()
	turns := make([]ChatTurn, 0, limit+1)
	for rows.Next() {
		t, err := scanChatTurn(rows)
		if err != nil {
			return TurnWindow{}, fmt.Errorf("storage: scan chat turn window: %w", err)
		}
		turns = append(turns, t)
	}
	if err := rows.Err(); err != nil {
		return TurnWindow{}, err
	}
	if readTx != nil {
		if err := readTx.Commit(); err != nil {
			return TurnWindow{}, err
		}
	}
	hasMore := len(turns) > limit
	if hasMore {
		turns = turns[:limit]
	}
	// Query uses newest-first for cursor stability; restore display order.
	for i, j := 0, len(turns)-1; i < j; i, j = i+1, j-1 {
		turns[i], turns[j] = turns[j], turns[i]
	}
	next := 0.0
	if len(turns) > 0 {
		next = turns[0].Position
	}
	return TurnWindow{Turns: turns, HasMore: hasMore, NextBefore: next}, nil
}

// escapeLike escapes LIKE wildcards so a text query matches literally.
func escapeLike(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, `%`, `\%`)
	s = strings.ReplaceAll(s, `_`, `\_`)
	return s
}

// CountChatTurns returns the number of log rows (cheap session summary).
func (m *Manager) CountChatTurns(ctx context.Context, chatID int64) (int, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return 0, err
	}
	var n int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM chatlog`).Scan(&n); err != nil {
		return 0, fmt.Errorf("storage: count chat turns: %w", err)
	}
	return n, nil
}

// ChatTurnByID returns one chatlog row.
func (m *Manager) ChatTurnByID(ctx context.Context, chatID, turnID int64) (ChatTurn, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return ChatTurn{}, err
	}
	return m.chatTurnByIDWith(ctx, db, chatID, turnID)
}

// rowQuerier is the read surface shared by *sql.DB, *sql.Tx, and ReadTx.
type rowQuerier interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

// chatTurnByIDWith reads one turn through an explicit query surface (a
// read-only snapshot for window reads).
func (m *Manager) chatTurnByIDWith(ctx context.Context, q rowQuerier, chatID, turnID int64) (ChatTurn, error) {
	row := q.QueryRowContext(ctx,
		`SELECT id, ts, role, member, text, summary, compressed, compressed_text, position, origin, meta, parent_id, parent_ids
		 FROM chatlog WHERE id = ?`, turnID)
	t, err := scanChatTurn(row)
	if errors.Is(err, sql.ErrNoRows) {
		return ChatTurn{}, fmt.Errorf("storage: chat turn %d: %w", turnID, ErrNotFound)
	}
	if err != nil {
		return ChatTurn{}, fmt.Errorf("storage: get chat turn %d: %w", turnID, err)
	}
	return t, nil
}

// scanChatTurn scans one chatlog row. member scans into a generic any
// because drivers vary in how they surface INTEGER NULL (int64 when
// present).
func scanChatTurn(sc interface{ Scan(dest ...any) error }) (ChatTurn, error) {
	var t ChatTurn
	var member any
	var summary, compressedText, meta, parentIDs sql.NullString
	var parentID sql.NullInt64
	if err := sc.Scan(&t.ID, &t.TS, &t.Role, &member, &t.Text,
		&summary, &t.Compressed, &compressedText, &t.Position, &t.Origin, &meta,
		&parentID, &parentIDs); err != nil {
		return ChatTurn{}, err
	}
	if meta.Valid {
		t.Meta = DecodeTurnMeta(meta.String)
	}
	if parentID.Valid {
		t.ParentID = parentID.Int64
	}
	if parentIDs.Valid {
		t.ParentIDs = decodeParentIDs(parentIDs.String)
	}
	switch v := member.(type) {
	case int64:
		m := v
		t.Member = &m
	case int:
		m := int64(v)
		t.Member = &m
	case float64:
		m := int64(v)
		t.Member = &m
	}
	if summary.Valid {
		s := summary.String
		t.Summary = &s
	}
	if compressedText.Valid {
		s := compressedText.String
		t.CompressedText = &s
	}
	return t, nil
}
