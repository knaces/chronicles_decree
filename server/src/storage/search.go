// Full-text history search over one chat database. The FTS5 index and its
// sync triggers live in the chat schema (v7); this file only queries it.
package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
)

// ErrSearchQuery marks a malformed FTS5 query so the HTTP layer can return a
// validation error instead of a 500.
var ErrSearchQuery = errors.New("storage: invalid search query")

// SearchQuery selects ranked turns from one chat. Text is FTS5 syntax; an
// empty Text lists recent turns without ranking. Before/After are unix
// seconds and bound the turn timestamp.
type SearchQuery struct {
	Text       string
	Role       string
	Member     *int64
	MemberNone bool
	Origin     string
	Before     int64
	After      int64
	Limit      int
	Offset     int
}

// SearchHighlight is one highlighted rune range in SearchHit.Snippet.
type SearchHighlight struct {
	Start int `json:"start"`
	End   int `json:"end"`
}

// SearchHit is one matched committed turn before chat-level enrichment.
type SearchHit struct {
	TurnID     int64             `json:"turn_id"`
	Role       string            `json:"role"`
	Member     *int64            `json:"member,omitempty"`
	Origin     string            `json:"origin,omitempty"`
	Position   float64           `json:"position"`
	CreatedAt  int64             `json:"created_at"`
	Score      float64           `json:"score"`
	Snippet    string            `json:"snippet"`
	Highlights []SearchHighlight `json:"highlights,omitempty"`
}

// DefaultSearchLimit and MaxSearchLimit bound one request page.
const (
	DefaultSearchLimit = 20
	MaxSearchLimit     = 100
	MaxSearchOffset    = 500
	// MaxSearchFetch bounds one chat's contribution to a merged page; the
	// public page limit stays MaxSearchLimit.
	MaxSearchFetch = 500
)

// SearchChatTurns runs one FTS5 query (or a filtered recent listing when Text
// is empty) against a chat DB and returns at most Limit hits.
func (m *Manager) SearchChatTurns(ctx context.Context, chatID int64, q SearchQuery) ([]SearchHit, error) {
	limit := q.Limit
	if limit <= 0 {
		limit = DefaultSearchLimit
	}
	if limit > MaxSearchFetch {
		limit = MaxSearchFetch
	}
	offset := q.Offset
	if offset < 0 {
		offset = 0
	}
	if offset > MaxSearchOffset {
		offset = MaxSearchOffset
	}

	tx, err := m.BeginChatRead(ctx, chatID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	where := make([]string, 0, 6)
	args := make([]any, 0, 8)
	text := strings.TrimSpace(q.Text)
	if text != "" {
		where = append(where, "chat_search MATCH ?")
		args = append(args, text)
	}
	if q.Role != "" {
		where = append(where, "c.role = ?")
		args = append(args, q.Role)
	}
	if q.MemberNone {
		where = append(where, "c.member IS NULL")
	} else if q.Member != nil {
		where = append(where, "c.member = ?")
		args = append(args, *q.Member)
	}
	if q.Origin != "" {
		where = append(where, "c.origin = ?")
		args = append(args, q.Origin)
	}
	if q.Before > 0 {
		where = append(where, "c.ts < ?")
		args = append(args, q.Before)
	}
	if q.After > 0 {
		where = append(where, "c.ts >= ?")
		args = append(args, q.After)
	}

	var sqlText string
	if text == "" {
		clause := ""
		if len(where) > 0 {
			clause = " WHERE " + strings.Join(where, " AND ")
		}
		sqlText = `SELECT c.id, c.role, c.member, c.origin, c.position, c.ts,
			CASE WHEN length(c.text) > 260 THEN substr(c.text, 1, 260) || '…' ELSE c.text END,
			0.0
			FROM chatlog c` + clause + `
			ORDER BY c.position DESC, c.id DESC LIMIT ? OFFSET ?`
	} else {
		if len(where) > 0 {
			where[0] = "c.id = chat_search.rowid AND " + where[0]
		}
		sqlText = `SELECT c.id, c.role, c.member, c.origin, c.position, c.ts,
			snippet(chat_search, 0, char(1), char(2), '…', 24),
			bm25(chat_search)
			FROM chat_search JOIN chatlog c ON c.id = chat_search.rowid
			WHERE ` + strings.Join(where, " AND ") + `
			ORDER BY bm25(chat_search), c.position DESC LIMIT ? OFFSET ?`
	}
	args = append(args, limit, offset)

	rows, err := tx.QueryContext(ctx, sqlText, args...)
	if err != nil {
		if text != "" && isFTSQueryError(err) {
			return nil, fmt.Errorf("%w: %v", ErrSearchQuery, err)
		}
		return nil, fmt.Errorf("storage: search chat turns: %w", err)
	}
	defer func() { _ = rows.Close() }()

	hits := make([]SearchHit, 0, limit)
	for rows.Next() {
		var hit SearchHit
		var member sql.NullInt64
		var origin string
		var rawSnippet string
		if err := rows.Scan(&hit.TurnID, &hit.Role, &member, &origin, &hit.Position, &hit.CreatedAt, &rawSnippet, &hit.Score); err != nil {
			return nil, fmt.Errorf("storage: scan search hit: %w", err)
		}
		if member.Valid {
			v := member.Int64
			hit.Member = &v
		}
		hit.Origin = origin
		hit.Snippet, hit.Highlights = parseSearchSnippet(rawSnippet)
		hits = append(hits, hit)
	}
	return hits, rows.Err()
}

func isFTSQueryError(err error) bool {
	message := strings.ToLower(err.Error())
	return strings.Contains(message, "fts5:") ||
		strings.Contains(message, "unterminated string") ||
		strings.Contains(message, "unknown special query")
}

// Search snippets use \x01/\x02 as highlight markers because the same text
// travels to the WebUI. Parsing yields a plain snippet plus rune ranges so the
// client can render marks without trusting HTML.
func parseSearchSnippet(raw string) (string, []SearchHighlight) {
	normalized := normalizeSnippet(raw)
	var b strings.Builder
	b.Grow(len(normalized))
	highlights := []SearchHighlight{}
	runeCount := 0
	start := -1
	for _, r := range normalized {
		switch r {
		case '\x01':
			if start < 0 {
				start = runeCount
			}
		case '\x02':
			if start >= 0 {
				highlights = append(highlights, SearchHighlight{Start: start, End: runeCount})
				start = -1
			}
		default:
			b.WriteRune(r)
			runeCount++
		}
	}
	return b.String(), highlights
}

func normalizeSnippet(raw string) string {
	var b strings.Builder
	b.Grow(len(raw))
	pendingSpace := false
	for _, r := range raw {
		if r == '\n' || r == '\r' || r == '\t' || r == ' ' {
			if b.Len() > 0 {
				pendingSpace = true
			}
			continue
		}
		if pendingSpace {
			b.WriteByte(' ')
			pendingSpace = false
		}
		b.WriteRune(r)
	}
	return b.String()
}
