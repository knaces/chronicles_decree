// Chat turn repos (chatlog table in Chat_[ID].db). SQL lives here;
// the chat package owns session semantics and calls these.
//
// Ordering is position-based: chatlog.position (REAL) is the display
// order, written with midpoint moves + rebalance. id is identity only.
package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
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
	// Summary is the <preplan>/old-history summary text (summarizer).
	Summary *string `json:"summary,omitempty"`
	// Compressed reports compressed_text present; set back to false
	// when text is modified so the background compressor recompresses.
	// compressed=0 + compressed_text=NULL is the compressor's work
	// queue: no active compression at prompt time (spec §4A).
	Compressed     bool    `json:"compressed"`
	CompressedText *string `json:"compressed_text,omitempty"`
	// Origin marks derived turns: '' normal, 'greeting' the scenario
	// opening message, 'party' party reaction, 'universe' universe
	// reaction. Attribution lives on Member.
	Origin string `json:"origin,omitempty"`
	// Meta records ownership and reply targeting. Legacy rows decode to
	// an empty value.
	Meta TurnMeta `json:"meta,omitempty"`
	// Position is the display order (REAL; midpoint insert + rebalance).
	Position float64 `json:"position"`
}

// AppendChatTurn inserts one chatlog row. summary may be empty (NULL);
// the assistant reply path passes the <preplan>-derived summary.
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
	res, err := db.ExecContext(ctx,
		`INSERT INTO chatlog (role, member, text, summary, position, origin, meta)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`,
		role, memberArg, text, summaryArg, position, origin, EncodeTurnMeta(meta))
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
	tx, err := db.BeginTx(ctx, nil)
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

// SetChatTurnMeta replaces one turn's metadata blob.
func (m *Manager) SetChatTurnMeta(ctx context.Context, chatID, turnID int64, meta TurnMeta) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	if _, err := db.ExecContext(ctx, `UPDATE chatlog SET meta = ? WHERE id = ?`,
		EncodeTurnMeta(meta), turnID); err != nil {
		return fmt.Errorf("storage: set turn meta: %w", err)
	}
	return nil
}

// MarkPromptStaleFrom flags stored prompt metadata at or after a position.
// The transcript changed there, so every later prompt no longer describes
// the current context. Inclusive covers the edited turn itself.
func (m *Manager) MarkPromptStaleFrom(ctx context.Context, chatID int64, position float64, inclusive bool) error {
	op := ">"
	if inclusive {
		op = ">="
	}
	return m.markPromptStale(ctx, chatID,
		`SELECT id, meta FROM chatlog WHERE position `+op+` ?`, position)
}

// MarkAllPromptsStale flags every stored prompt in a chat. Used by reorder,
// where the affected context span is not a simple position suffix.
func (m *Manager) MarkAllPromptsStale(ctx context.Context, chatID int64) error {
	return m.markPromptStale(ctx, chatID, `SELECT id, meta FROM chatlog`, nil)
}

// markPromptStale rewrites rows whose meta carries prompt metadata.
func (m *Manager) markPromptStale(ctx context.Context, chatID int64, query string, args ...any) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("storage: mark prompt stale begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op

	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return fmt.Errorf("storage: mark prompt stale select: %w", err)
	}
	type update struct {
		id   int64
		meta string
	}
	var updates []update
	for rows.Next() {
		var id int64
		var raw string
		if err := rows.Scan(&id, &raw); err != nil {
			_ = rows.Close()
			return fmt.Errorf("storage: mark prompt stale scan: %w", err)
		}
		meta := DecodeTurnMeta(raw)
		if meta.Prompt == nil || meta.Prompt.Stale {
			continue
		}
		meta.Prompt.Stale = true
		updates = append(updates, update{id: id, meta: EncodeTurnMeta(meta)})
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return fmt.Errorf("storage: mark prompt stale rows: %w", err)
	}
	_ = rows.Close()
	for _, u := range updates {
		if _, err := tx.ExecContext(ctx, `UPDATE chatlog SET meta = ? WHERE id = ?`, u.meta, u.id); err != nil {
			return fmt.Errorf("storage: mark prompt stale update %d: %w", u.id, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("storage: mark prompt stale commit: %w", err)
	}
	return nil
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
	res, err := db.ExecContext(ctx,
		`INSERT INTO chatlog (role, member, text, summary, position, origin, meta)
		 VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1000.0 FROM chatlog), ?, ?)`,
		role, memberArg, text, summaryArg, origin, EncodeTurnMeta(meta),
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

// AppendTurnWithGreeting inserts a turn and, when the log is still empty,
// materializes the selected greeting first. The check and both inserts
// share one transaction, so concurrent first prompts cannot duplicate
// the greeting.
func (m *Manager) AppendTurnWithGreeting(ctx context.Context, chatID int64, role string, member *int64, text string, greeting *string) (ChatTurn, error) {
	return m.AppendTurnWithGreetingMeta(ctx, chatID, role, member, text, greeting, TurnMeta{}, TurnMeta{})
}

// AppendTurnWithGreetingMeta is AppendTurnWithGreeting with metadata for
// the greeting row and the appended turn.
func (m *Manager) AppendTurnWithGreetingMeta(ctx context.Context, chatID int64, role string, member *int64, text string, greeting *string, greetingMeta, turnMeta TurnMeta) (ChatTurn, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return ChatTurn{}, err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return ChatTurn{}, fmt.Errorf("storage: append turn begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op

	if greeting != nil {
		var count int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM chatlog`).Scan(&count); err != nil {
			return ChatTurn{}, fmt.Errorf("storage: count chat turns: %w", err)
		}
		if count == 0 {
			if _, err := insertChatTurnTx(ctx, tx, "assistant", nil, *greeting, "", "greeting", greetingMeta); err != nil {
				return ChatTurn{}, fmt.Errorf("storage: append greeting: %w", err)
			}
		}
	}
	id, err := insertChatTurnTx(ctx, tx, role, member, text, "", "", turnMeta)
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
		return ChatTurn{}, fmt.Errorf("storage: append turn commit: %w", err)
	}
	return turn, nil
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
	tx, err := db.BeginTx(ctx, nil)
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

func insertChatTurnTx(ctx context.Context, tx *sql.Tx, role string, member *int64, text, summary, origin string, meta TurnMeta) (int64, error) {
	var memberArg, summaryArg any
	if member != nil {
		memberArg = *member
	}
	if summary != "" {
		summaryArg = summary
	}
	res, err := tx.ExecContext(ctx,
		`INSERT INTO chatlog (role, member, text, summary, position, origin, meta)
		 VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1000.0 FROM chatlog), ?, ?)`,
		role, memberArg, text, summaryArg, origin, EncodeTurnMeta(meta),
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

func chatTurnByIDTx(ctx context.Context, tx *sql.Tx, id int64) (ChatTurn, error) {
	row := tx.QueryRowContext(ctx,
		`SELECT id, ts, role, member, text, summary, compressed, compressed_text, position, origin, meta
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

func touchActivityTx(ctx context.Context, tx *sql.Tx) error {
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO universe_settings (type, key, value) VALUES ('config', ?, ?)
		 ON CONFLICT (type, key) DO UPDATE SET value = excluded.value`,
		SettingLastActivity, fmt.Sprintf("%d", time.Now().Unix()),
	); err != nil {
		return fmt.Errorf("storage: touch activity: %w", err)
	}
	return nil
}

// ListChatTurns returns all chatlog rows in display order
// (position, then id as a stable tiebreak).
func (m *Manager) ListChatTurns(ctx context.Context, chatID int64) ([]ChatTurn, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return nil, err
	}
	rows, err := db.QueryContext(ctx,
		`SELECT id, ts, role, member, text, summary, compressed, compressed_text, position, origin, meta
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
	if q.Focus > 0 {
		focus, err := m.ChatTurnByID(ctx, chatID, q.Focus)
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
	rows, err := db.QueryContext(ctx,
		`SELECT id, ts, role, member, text, summary, compressed, compressed_text, position, origin, meta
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
	row := db.QueryRowContext(ctx,
		`SELECT id, ts, role, member, text, summary, compressed, compressed_text, position, origin, meta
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

// EditChatTurnText replaces a turn's text and CLEARS compression state
// (compressed=0, compressed_text=NULL): the text changed, so the old
// compressed form is stale. The background compressor picks the row up
// and recompresses it eventually — no active compression at prompt time.
func (m *Manager) EditChatTurnText(ctx context.Context, chatID, turnID int64, text string) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	res, err := db.ExecContext(ctx,
		`UPDATE chatlog SET text = ?, compressed = 0, compressed_text = NULL WHERE id = ?`,
		text, turnID,
	)
	if err != nil {
		return fmt.Errorf("storage: edit chat turn %d: %w", turnID, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("storage: chat turn %d: %w", turnID, ErrNotFound)
	}
	return nil
}

// DeleteChatTurn removes one chatlog row.
func (m *Manager) DeleteChatTurn(ctx context.Context, chatID, turnID int64) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	res, err := db.ExecContext(ctx, `DELETE FROM chatlog WHERE id = ?`, turnID)
	if err != nil {
		return fmt.Errorf("storage: delete chat turn %d: %w", turnID, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("storage: chat turn %d: %w", turnID, ErrNotFound)
	}
	return nil
}

// MoveChatTurn reorders one turn by writing a new position: before
// beforeTurnID (0 = move to the end). Pure-SQL midpoint math:
//
//	top:    MIN(position) - 1000
//	bottom: MAX(position) + 1000
//	middle: (prev + next) / 2
//
// When the gap between neighbours drops below minPositionGap, the
// whole table is rebalanced (ROW_NUMBER()*1000) inside the same
// transaction and the move reapplied. Ids never change.
func (m *Manager) MoveChatTurn(ctx context.Context, chatID, turnID, beforeTurnID int64) error {
	if beforeTurnID == turnID {
		return nil // no-op: moving before itself
	}
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("storage: move begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op

	var exists int
	if err := tx.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM chatlog WHERE id = ?`, turnID).Scan(&exists); err != nil {
		return fmt.Errorf("storage: move lookup turn %d: %w", turnID, err)
	}
	if exists == 0 {
		return fmt.Errorf("storage: chat turn %d: %w", turnID, ErrNotFound)
	}
	if beforeTurnID != 0 {
		var targetExists int
		if err := tx.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM chatlog WHERE id = ?`, beforeTurnID).Scan(&targetExists); err != nil {
			return fmt.Errorf("storage: move lookup target %d: %w", beforeTurnID, err)
		}
		if targetExists == 0 {
			return fmt.Errorf("storage: chat turn %d: %w", beforeTurnID, ErrNotFound)
		}
	}

	// Two attempts: the first computes midpoint; if the gap is too
	// small it rebalances, and the second attempt uses fresh spacing.
	for attempt := 0; attempt < 2; attempt++ {
		var pos float64
		if beforeTurnID == 0 {
			// Bottom: after the current max.
			var maxPos sql.NullFloat64
			if err := tx.QueryRowContext(ctx,
				`SELECT MAX(position) FROM chatlog WHERE id != ?`, turnID).Scan(&maxPos); err != nil {
				return fmt.Errorf("storage: move max position: %w", err)
			}
			pos = maxPos.Float64 + positionSpacing
		} else {
			var nextPos float64
			if err := tx.QueryRowContext(ctx,
				`SELECT position FROM chatlog WHERE id = ?`, beforeTurnID).Scan(&nextPos); err != nil {
				return fmt.Errorf("storage: move next position: %w", err)
			}
			var prevPos sql.NullFloat64
			if err := tx.QueryRowContext(ctx,
				`SELECT MAX(position) FROM chatlog WHERE id != ? AND position < ?`,
				turnID, nextPos).Scan(&prevPos); err != nil {
				return fmt.Errorf("storage: move prev position: %w", err)
			}
			if !prevPos.Valid {
				// Top: before the current min.
				pos = nextPos - positionSpacing
			} else if nextPos-prevPos.Float64 < minPositionGap {
				if attempt == 0 {
					if err := rebalanceChatlogPositions(ctx, tx); err != nil {
						return err
					}
					continue // retry with fresh spacing
				}
				return fmt.Errorf("storage: positions exhausted after rebalance")
			} else {
				pos = (prevPos.Float64 + nextPos) / 2.0
			}
		}
		if _, err := tx.ExecContext(ctx,
			`UPDATE chatlog SET position = ? WHERE id = ?`, pos, turnID); err != nil {
			return fmt.Errorf("storage: move chat turn %d: %w", turnID, err)
		}
		return tx.Commit()
	}
	return fmt.Errorf("storage: move chat turn %d: unreachable", turnID)
}

// rebalanceChatlogPositions rewrites all positions to 1000, 2000, ...
// in display order (single statement, ROW_NUMBER window function).
func rebalanceChatlogPositions(ctx context.Context, tx *sql.Tx) error {
	if _, err := tx.ExecContext(ctx,
		`WITH reindexed AS (
			SELECT id, ROW_NUMBER() OVER (ORDER BY position ASC, id ASC) * 1000.0 AS new_pos
			FROM chatlog
		)
		UPDATE chatlog SET position = (SELECT new_pos FROM reindexed WHERE reindexed.id = chatlog.id)`,
	); err != nil {
		return fmt.Errorf("storage: rebalance chatlog positions: %w", err)
	}
	return nil
}

// SetCompressedText stores the background compressor's output for one
// turn (compressed=1 + compressed_text). Unknown turn -> ErrNotFound.
// The compressor is the only writer of this column; scroll reads it at
// the next rebuild. Mutations clear it (see EditChatTurnText).
func (m *Manager) SetCompressedText(ctx context.Context, chatID, turnID int64, text string) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	res, err := db.ExecContext(ctx,
		`UPDATE chatlog SET compressed = 1, compressed_text = ? WHERE id = ?`,
		text, turnID,
	)
	if err != nil {
		return fmt.Errorf("storage: set compressed text %d: %w", turnID, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("storage: chat turn %d: %w", turnID, ErrNotFound)
	}
	return nil
}

// ClearCompressedText resets one turn to raw (compressor reset / debug).
func (m *Manager) ClearCompressedText(ctx context.Context, chatID, turnID int64) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	res, err := db.ExecContext(ctx,
		`UPDATE chatlog SET compressed = 0, compressed_text = NULL WHERE id = ?`, turnID,
	)
	if err != nil {
		return fmt.Errorf("storage: clear compressed text %d: %w", turnID, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("storage: chat turn %d: %w", turnID, ErrNotFound)
	}
	return nil
}

// scanChatTurn scans one chatlog row. member scans into a generic any
// because drivers vary in how they surface INTEGER NULL (int64 when
// present).
func scanChatTurn(sc interface{ Scan(dest ...any) error }) (ChatTurn, error) {
	var t ChatTurn
	var member any
	var summary, compressedText, meta sql.NullString
	if err := sc.Scan(&t.ID, &t.TS, &t.Role, &member, &t.Text,
		&summary, &t.Compressed, &compressedText, &t.Position, &t.Origin, &meta); err != nil {
		return ChatTurn{}, err
	}
	if meta.Valid {
		t.Meta = DecodeTurnMeta(meta.String)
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

// DeleteChatTurnsFromPosition removes every row at/after the given position
// in one transaction and returns the deleted ids in display order.
func (m *Manager) DeleteChatTurnsFromPosition(ctx context.Context, chatID int64, position float64) ([]int64, error) {
	ids, _, err := m.DeleteChatTurnsFromPositionWithImages(ctx, chatID, position, false)
	return ids, err
}

// DeleteChatTurnsFromPositionWithImages removes every turn at/after the
// position and, when asked, the image rows anchored to those turns — in one
// transaction. Asset files are the caller's concern (files are not SQL), so
// the deleted image rows (with paths) are returned for file cleanup.
func (m *Manager) DeleteChatTurnsFromPositionWithImages(ctx context.Context, chatID int64, position float64, includeImages bool) (turnIDs []int64, images []ImageRecord, err error) {
	return m.deleteChatTurnsFromPosition(ctx, chatID, position, includeImages, false)
}

// DeleteChatTurnsFromPositionWithOrphanPrompt also removes a trailing user
// prompt left without a reply, so a bulk delete acts as a rewind: deleting
// from an assistant reply through the newest turn drops the prompt that
// introduced it too, leaving the previous assistant reply as the tail.
// Still one transaction, including the orphan's anchored images.
func (m *Manager) DeleteChatTurnsFromPositionWithOrphanPrompt(ctx context.Context, chatID int64, position float64, includeImages bool) (turnIDs []int64, images []ImageRecord, err error) {
	return m.deleteChatTurnsFromPosition(ctx, chatID, position, includeImages, true)
}

func (m *Manager) deleteChatTurnsFromPosition(ctx context.Context, chatID int64, position float64, includeImages, dropOrphanPrompt bool) (turnIDs []int64, images []ImageRecord, err error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return nil, nil, err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return nil, nil, fmt.Errorf("storage: delete turns begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op
	rows, err := tx.QueryContext(ctx,
		`SELECT id FROM chatlog WHERE position >= ? ORDER BY position, id`, position)
	if err != nil {
		return nil, nil, fmt.Errorf("storage: delete turns list: %w", err)
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			_ = rows.Close()
			return nil, nil, fmt.Errorf("storage: delete turns scan: %w", err)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, nil, fmt.Errorf("storage: delete turns rows: %w", err)
	}
	_ = rows.Close()
	if len(ids) == 0 {
		return nil, nil, nil
	}
	if includeImages {
		images, err = deleteImagesForTurnsTx(ctx, tx, ids)
		if err != nil {
			return nil, nil, err
		}
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM chatlog WHERE position >= ?`, position); err != nil {
		return nil, nil, fmt.Errorf("storage: delete turns: %w", err)
	}
	if dropOrphanPrompt {
		for {
			var id int64
			var role string
			err := tx.QueryRowContext(ctx,
				`SELECT id, role FROM chatlog ORDER BY position DESC, id DESC LIMIT 1`).Scan(&id, &role)
			if errors.Is(err, sql.ErrNoRows) {
				break
			}
			if err != nil {
				return nil, nil, fmt.Errorf("storage: delete orphan prompt: %w", err)
			}
			if role != "user" {
				break
			}
			if includeImages {
				removed, err := deleteImagesForTurnsTx(ctx, tx, []int64{id})
				if err != nil {
					return nil, nil, err
				}
				images = append(images, removed...)
			}
			if _, err := tx.ExecContext(ctx, `DELETE FROM chatlog WHERE id = ?`, id); err != nil {
				return nil, nil, fmt.Errorf("storage: delete orphan prompt: %w", err)
			}
			ids = append(ids, id)
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, nil, fmt.Errorf("storage: delete turns commit: %w", err)
	}
	return ids, images, nil
}

// deleteImagesForTurnsTx removes image rows anchored to any of the turns and
// returns the deleted rows. Chunked to stay well under SQLite's parameter
// limit.
func deleteImagesForTurnsTx(ctx context.Context, tx *sql.Tx, turnIDs []int64) ([]ImageRecord, error) {
	const chunk = 400
	var deleted []ImageRecord
	for start := 0; start < len(turnIDs); start += chunk {
		end := start + chunk
		if end > len(turnIDs) {
			end = len(turnIDs)
		}
		part := turnIDs[start:end]
		placeholders := strings.TrimSuffix(strings.Repeat("?,", len(part)), ",")
		args := make([]any, 0, len(part))
		for _, id := range part {
			args = append(args, id)
		}
		rows, err := tx.QueryContext(ctx,
			`SELECT id, path FROM image WHERE anchor_turn_id IN (`+placeholders+`)`, args...)
		if err != nil {
			return nil, fmt.Errorf("storage: delete images list: %w", err)
		}
		var found []ImageRecord
		for rows.Next() {
			var rec ImageRecord
			var path sql.NullString
			if err := rows.Scan(&rec.ID, &path); err != nil {
				_ = rows.Close()
				return nil, fmt.Errorf("storage: delete images scan: %w", err)
			}
			rec.Path = path.String
			found = append(found, rec)
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return nil, fmt.Errorf("storage: delete images rows: %w", err)
		}
		_ = rows.Close()
		if len(found) == 0 {
			continue
		}
		if _, err := tx.ExecContext(ctx,
			`DELETE FROM image WHERE anchor_turn_id IN (`+placeholders+`)`, args...); err != nil {
			return nil, fmt.Errorf("storage: delete images: %w", err)
		}
		deleted = append(deleted, found...)
	}
	return deleted, nil
}
