package chat

import (
	"context"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// SearchHit is one search result row with its owning chat id.
type SearchHit struct {
	ChatID string
	Row    Row
}

const (
	maxSearchQueryRunes = 256
	searchDefaultLimit  = 50
	searchMaxLimit      = 100
)

// NormalizeSearchQuery trims q, caps it at 256 runes, and rejects an empty
// query with apperr.Validation.
func NormalizeSearchQuery(q string) (string, error) {
	q = strings.TrimSpace(q)
	runes := []rune(q)
	if len(runes) > maxSearchQueryRunes {
		runes = runes[:maxSearchQueryRunes]
	}
	q = strings.TrimSpace(string(runes))
	if q == "" {
		return "", apperr.Validation("invalid search query", "q is required")
	}
	return q, nil
}

// buildFTSQuery builds a safe FTS5 MATCH expression by quoting each
// whitespace-separated token (doubling embedded quotes) and joining them with
// spaces. User text never reaches FTS5 syntax unquoted.
func buildFTSQuery(q string) (string, error) {
	q, err := NormalizeSearchQuery(q)
	if err != nil {
		return "", err
	}
	fields := strings.Fields(q)
	if len(fields) == 0 {
		return "", apperr.Validation("invalid search query", "q is required")
	}
	parts := make([]string, 0, len(fields))
	for _, f := range fields {
		f = strings.ReplaceAll(f, `"`, `""`)
		parts = append(parts, `"`+f+`"`)
	}
	return strings.Join(parts, " "), nil
}

func (m *Manager) searchChatWithSession(ctx context.Context, sess *Session, chatID, match string, limit int) ([]SearchHit, error) {
	hits := []SearchHit{}
	err := sess.DB.Read(ctx, func(tx storage.Tx) error {
		rows, err := tx.Query(ctx, `SELECT row_id FROM chat_row_fts WHERE chat_row_fts MATCH ?`, match)
		if err != nil {
			return err
		}
		matched := make(map[string]bool)
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				_ = rows.Close()
				return err
			}
			matched[id] = true
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return err
		}
		if err := rows.Close(); err != nil {
			return err
		}
		if len(matched) == 0 {
			return nil
		}
		all, err := m.listAllRowsTx(ctx, tx)
		if err != nil {
			return err
		}
		deriveRows(all)
		for _, r := range all {
			if !matched[r.ID] {
				continue
			}
			hits = append(hits, SearchHit{ChatID: chatID, Row: r})
			if len(hits) >= limit {
				break
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return hits, nil
}

// SearchChat searches committed rows in one chat. Hits are ordered by
// (position, id) ascending and capped at limit (default 50, max 100). Searching
// is read-only, never mutates state, and never enters prompts.
func (m *Manager) SearchChat(ctx context.Context, chatID, q string, limit int) ([]SearchHit, error) {
	match, err := buildFTSQuery(q)
	if err != nil {
		return nil, err
	}
	limit = clampLimit(limit, searchDefaultLimit, searchMaxLimit)
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return nil, err
	}
	defer sess.Release()
	return m.searchChatWithSession(ctx, sess, chatID, match, limit)
}

// SearchProfile searches committed rows across every registered chat, ordered
// by chat updated_at descending then (position, id), stopping at limit (default
// 50, max 100). Chats whose database file is missing are skipped without
// materializing an empty database.
func (m *Manager) SearchProfile(ctx context.Context, q string, limit int) ([]SearchHit, error) {
	match, err := buildFTSQuery(q)
	if err != nil {
		return nil, err
	}
	limit = clampLimit(limit, searchDefaultLimit, searchMaxLimit)
	chats, err := m.List(ctx)
	if err != nil {
		return nil, err
	}
	hits := []SearchHit{}
	for _, c := range chats {
		if len(hits) >= limit {
			break
		}
		sess, err := AcquireExisting(ctx, m.store, c.ID)
		if err != nil {
			if apperr.Is(err, apperr.CodeNotFound) {
				continue
			}
			return nil, err
		}
		chatHits, searchErr := m.searchChatWithSession(ctx, sess, c.ID, match, limit-len(hits))
		sess.Release()
		if searchErr != nil {
			return nil, searchErr
		}
		hits = append(hits, chatHits...)
	}
	return hits, nil
}
