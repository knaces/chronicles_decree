package chat

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// SearchHit is one search result row with its owning chat id. Snippet is set
// for query searches only.
type SearchHit struct {
	ChatID  string
	Row     Row
	Snippet []SnippetPart
}

// SnippetPart is one run of a matched-text excerpt; Match marks a query match.
type SnippetPart struct {
	Text  string
	Match bool
}

// SearchPage is one page of search or browse results. NextCursor is set only
// when browsing has older rows left.
type SearchPage struct {
	Hits       []SearchHit
	NextCursor string
}

// searchCursor is the opaque browse position: the last returned row's chat,
// that chat's updated_at (the profile ordering key), and the row position.
type searchCursor struct {
	ChatID    string `json:"c"`
	UpdatedAt int64  `json:"u,omitempty"`
	Position  int64  `json:"p"`
}

const (
	maxSearchQueryRunes = 256
	searchDefaultLimit  = 50
	searchMaxLimit      = 100

	// Control characters delimit FTS5 snippet matches before splitting.
	snippetOpen   = "\x02"
	snippetClose  = "\x03"
	snippetTokens = 24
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
		rows, err := tx.Query(ctx, `SELECT chat_row_fts.row_id, snippet(chat_row_fts, 1, ?, ?, '...', ?)
			FROM chat_row_fts JOIN chat_row ON chat_row.id = chat_row_fts.row_id
			WHERE chat_row_fts MATCH ?
			ORDER BY bm25(chat_row_fts), chat_row.position, chat_row.id LIMIT ?`,
			snippetOpen, snippetClose, snippetTokens, match, limit)
		if err != nil {
			return err
		}
		var ids, snippets []string
		for rows.Next() {
			var id, snippet string
			if err := rows.Scan(&id, &snippet); err != nil {
				_ = rows.Close()
				return err
			}
			ids = append(ids, id)
			snippets = append(snippets, snippet)
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return err
		}
		if err := rows.Close(); err != nil {
			return err
		}
		if len(ids) == 0 {
			return nil
		}
		all, err := m.listAllRowsTx(ctx, tx)
		if err != nil {
			return err
		}
		deriveRows(all)
		byID := make(map[string]Row, len(all))
		for _, r := range all {
			byID[r.ID] = r
		}
		for i, id := range ids {
			if r, ok := byID[id]; ok {
				hits = append(hits, SearchHit{ChatID: chatID, Row: r, Snippet: splitSnippet(snippets[i])})
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return hits, nil
}

func splitSnippet(s string) []SnippetPart {
	parts := []SnippetPart{}
	add := func(text string, match bool) {
		if text != "" {
			parts = append(parts, SnippetPart{Text: text, Match: match})
		}
	}
	for {
		before, rest, found := strings.Cut(s, snippetOpen)
		add(before, false)
		if !found {
			return parts
		}
		matched, after, _ := strings.Cut(rest, snippetClose)
		add(matched, true)
		s = after
	}
}

// browseChat returns up to limit rows of one chat, newest first, strictly older
// than before, and whether older rows remain.
func (m *Manager) browseChat(ctx context.Context, sess *Session, chatID string, before *int64, limit int) ([]SearchHit, bool, error) {
	hits := []SearchHit{}
	more := false
	err := sess.DB.Read(ctx, func(tx storage.Tx) error {
		page, hasMore, err := m.pageRowsTx(ctx, tx, before, limit)
		if err != nil {
			return err
		}
		more = hasMore
		for i := len(page) - 1; i >= 0; i-- {
			hits = append(hits, SearchHit{ChatID: chatID, Row: page[i]})
		}
		return nil
	})
	if err != nil {
		return nil, false, err
	}
	return hits, more, nil
}

func encodeSearchCursor(c searchCursor) string {
	raw, _ := json.Marshal(c) // strings and integers only; cannot fail
	return base64.RawURLEncoding.EncodeToString(raw)
}

func decodeSearchCursor(s string) (searchCursor, error) {
	var c searchCursor
	raw, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil || json.Unmarshal(raw, &c) != nil || c.ChatID == "" {
		return searchCursor{}, apperr.Validation("invalid search query", "cursor is invalid")
	}
	return c, nil
}

// Search searches committed rows in chatID, or across the profile's chats when
// chatID is empty. A query returns hits by bm25 relevance within a chat (ties by
// position, id). An empty query browses rows newest first, paged by cursor.
// Profile results are grouped by chat, updated_at descending then id, because
// bm25 scores from separate per-chat indexes are not comparable. The limit
// defaults to 50 (max 100). Searching is read-only and never enters prompts.
func (m *Manager) Search(ctx context.Context, chatID, q, cursor string, limit int) (SearchPage, error) {
	browse := strings.TrimSpace(q) == ""
	var match string
	var after *searchCursor
	if !browse {
		if cursor != "" {
			return SearchPage{}, apperr.Validation("invalid search query", "cursor applies to an empty q only")
		}
		var err error
		if match, err = buildFTSQuery(q); err != nil {
			return SearchPage{}, err
		}
	} else if cursor != "" {
		c, err := decodeSearchCursor(cursor)
		if err != nil {
			return SearchPage{}, err
		}
		if chatID != "" && c.ChatID != chatID {
			return SearchPage{}, apperr.Validation("invalid search query", "cursor belongs to another chat")
		}
		after = &c
	}
	limit = clampLimit(limit, searchDefaultLimit, searchMaxLimit)

	if chatID != "" {
		sess, err := m.acquireExisting(ctx, chatID)
		if err != nil {
			return SearchPage{}, err
		}
		defer sess.Release()
		if !browse {
			hits, err := m.searchChatWithSession(ctx, sess, chatID, match, limit)
			return SearchPage{Hits: hits}, err
		}
		var before *int64
		if after != nil {
			before = &after.Position
		}
		hits, more, err := m.browseChat(ctx, sess, chatID, before, limit)
		if err != nil {
			return SearchPage{}, err
		}
		page := SearchPage{Hits: hits}
		if more {
			page.NextCursor = encodeSearchCursor(searchCursor{ChatID: chatID, Position: hits[len(hits)-1].Row.Position})
		}
		return page, nil
	}

	chats, err := m.List(ctx)
	if err != nil {
		return SearchPage{}, err
	}
	if after != nil {
		chats = chatsFromCursor(chats, *after)
	}
	page := SearchPage{Hits: []SearchHit{}}
	var last searchCursor
	for _, c := range chats {
		need := limit - len(page.Hits)
		if need == 0 && !browse {
			break
		}
		sess, err := AcquireExisting(ctx, m.store, c.ID)
		if err != nil {
			if apperr.Is(err, apperr.CodeNotFound) {
				continue
			}
			return SearchPage{}, err
		}
		var hits []SearchHit
		var more bool
		if browse {
			var before *int64
			if after != nil && c.ID == after.ChatID {
				before = &after.Position
			}
			// A full page still reads one row to learn whether more exist.
			hits, more, err = m.browseChat(ctx, sess, c.ID, before, max(need, 1))
		} else {
			hits, err = m.searchChatWithSession(ctx, sess, c.ID, match, need)
		}
		sess.Release()
		if err != nil {
			return SearchPage{}, err
		}
		if need == 0 {
			if len(hits) == 0 {
				continue
			}
			page.NextCursor = encodeSearchCursor(last)
			break
		}
		page.Hits = append(page.Hits, hits...)
		if browse && len(hits) > 0 {
			last = searchCursor{ChatID: c.ID, UpdatedAt: c.UpdatedAt, Position: hits[len(hits)-1].Row.Position}
			if after != nil && c.ID == after.ChatID {
				// Keep the original ordering key if this chat moved between pages.
				last.UpdatedAt = after.UpdatedAt
			}
			if more {
				page.NextCursor = encodeSearchCursor(last)
				break
			}
		}
	}
	return page, nil
}

// chatsFromCursor returns the cursor chat (when it still exists) followed by
// the chats ordered after the cursor key, so a chat touched between pages does
// not lose its remaining rows.
func chatsFromCursor(chats []Chat, after searchCursor) []Chat {
	out := []Chat{}
	for _, c := range chats {
		if c.ID == after.ChatID {
			out = append(out, c)
		}
	}
	for _, c := range chats {
		if c.ID != after.ChatID && (c.UpdatedAt < after.UpdatedAt || (c.UpdatedAt == after.UpdatedAt && c.ID > after.ChatID)) {
			out = append(out, c)
		}
	}
	return out
}

// SearchChat returns the first page of Search for one chat.
func (m *Manager) SearchChat(ctx context.Context, chatID, q string, limit int) ([]SearchHit, error) {
	if chatID == "" {
		return nil, apperr.NotFound("chat not found")
	}
	page, err := m.Search(ctx, chatID, q, "", limit)
	return page.Hits, err
}

// SearchProfile returns the first page of Search across the profile.
func (m *Manager) SearchProfile(ctx context.Context, q string, limit int) ([]SearchHit, error) {
	page, err := m.Search(ctx, "", q, "", limit)
	return page.Hits, err
}
