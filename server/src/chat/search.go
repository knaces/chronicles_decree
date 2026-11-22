// Profile-wide history search: fan out over per-chat FTS indexes and merge
// ranked hits. Chat DB isolation stays intact (no ATTACH, no profile index).
package chat

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/storage"
)

// SearchRequest is one history-search call. Scope is "profile" (default) or
// "chat"; ChatID is required for chat scope. Times are unix seconds.
type SearchRequest struct {
	Text       string
	Scope      string
	ChatID     int64
	Role       string
	Member     *int64
	MemberNone bool
	Origin     string
	Before     int64
	After      int64
	Limit      int
	Offset     int
}

// SearchHit is one matched turn enriched with its chat and speaker.
type SearchHit struct {
	storage.SearchHit
	ChatID   int64  `json:"chat_id"`
	ChatName string `json:"chat_name"`
	Owner    string `json:"owner"`
}

// SearchResult is the merged page plus fan-out metadata.
type SearchResult struct {
	Hits          []SearchHit `json:"hits"`
	ChatsSearched int         `json:"chats_searched"`
	Truncated     bool        `json:"truncated"`
}

const maxSearchChats = 100

// Search queries committed history across the profile's chats, or one chat.
func (m *Manager) Search(ctx context.Context, req SearchRequest) (SearchResult, error) {
	scope := strings.TrimSpace(req.Scope)
	if scope == "" {
		scope = "profile"
	}
	if scope != "profile" && scope != "chat" {
		return SearchResult{}, fmt.Errorf("%w: invalid scope", apperr.ErrValidation)
	}
	if req.Before < 0 || req.After < 0 {
		return SearchResult{}, fmt.Errorf("%w: invalid date bound", apperr.ErrValidation)
	}
	if req.Before > 0 && req.After > 0 && req.After >= req.Before {
		return SearchResult{}, fmt.Errorf("%w: after must be before", apperr.ErrValidation)
	}
	if len(req.Text) > 500 {
		return SearchResult{}, fmt.Errorf("%w: query is too long", apperr.ErrValidation)
	}
	limit := req.Limit
	if limit <= 0 {
		limit = storage.DefaultSearchLimit
	}
	if limit > storage.MaxSearchLimit {
		limit = storage.MaxSearchLimit
	}
	offset := req.Offset
	if offset < 0 {
		offset = 0
	}
	if offset > storage.MaxSearchOffset {
		offset = storage.MaxSearchOffset
	}

	chats, truncated, err := m.searchChats(ctx, scope, req.ChatID)
	if err != nil {
		return SearchResult{}, err
	}
	// Fetch enough from each chat that the global page can be assembled after
	// the merge. The per-chat fetch is bounded by the storage page caps.
	perChat := limit + offset + 1
	if perChat > storage.MaxSearchFetch {
		perChat = storage.MaxSearchFetch
	}

	hits := make([]SearchHit, 0, len(chats)*limit)
	searched := 0
	for _, summary := range chats {
		if err := ctx.Err(); err != nil {
			return SearchResult{}, err
		}
		raw, err := m.store.SearchChatTurns(ctx, summary.ID, storage.SearchQuery{
			Text:       req.Text,
			Role:       req.Role,
			Member:     req.Member,
			MemberNone: req.MemberNone,
			Origin:     req.Origin,
			Before:     req.Before,
			After:      req.After,
			Limit:      perChat,
			Offset:     0,
		})
		if err != nil {
			if errors.Is(err, storage.ErrSearchQuery) {
				return SearchResult{}, fmt.Errorf("%w: %v", apperr.ErrValidation, err)
			}
			continue // deleted/corrupt/foreign chat file
		}
		searched++
		ownerNames := m.memberNameMap(ctx, summary.ID)
		userName := m.userDisplayName(ctx, summary.ID)
		name := searchChatName(summary)
		for _, hit := range raw {
			owner := "System"
			if hit.Member != nil {
				if *hit.Member == 0 {
					owner = userName
				} else if display, ok := ownerNames[*hit.Member]; ok {
					owner = display
				} else {
					owner = fmt.Sprintf("Member %d", *hit.Member)
				}
			}
			hits = append(hits, SearchHit{
				SearchHit: hit,
				ChatID:    summary.ID,
				ChatName:  name,
				Owner:     owner,
			})
		}
		if len(raw) >= perChat {
			truncated = true
		}
	}

	ranked := strings.TrimSpace(req.Text) != ""
	sort.SliceStable(hits, func(i, j int) bool {
		if ranked && hits[i].Score != hits[j].Score {
			return hits[i].Score < hits[j].Score
		}
		if hits[i].CreatedAt != hits[j].CreatedAt {
			return hits[i].CreatedAt > hits[j].CreatedAt
		}
		if hits[i].ChatID != hits[j].ChatID {
			return hits[i].ChatID > hits[j].ChatID
		}
		return hits[i].TurnID > hits[j].TurnID
	})

	start := offset
	if start > len(hits) {
		start = len(hits)
	}
	end := start + limit
	if end > len(hits) {
		end = len(hits)
	}
	page := make([]SearchHit, end-start)
	copy(page, hits[start:end])
	if end < len(hits) {
		truncated = true
	}
	return SearchResult{Hits: page, ChatsSearched: searched, Truncated: truncated}, nil
}

func (m *Manager) searchChats(ctx context.Context, scope string, chatID int64) ([]ChatSummary, bool, error) {
	if scope == "chat" {
		if chatID <= 0 {
			return nil, false, fmt.Errorf("%w: chat scope needs a chat id", apperr.ErrValidation)
		}
		info, err := m.SessionInfo(ctx, chatID)
		if err != nil {
			return nil, false, err
		}
		return []ChatSummary{{
			ID: chatID, Name: info.Name, Universe: info.UniverseName, Scenario: info.ScenarioName,
		}}, false, nil
	}
	all, err := m.ListSessions(ctx)
	if err != nil {
		return nil, false, err
	}
	if len(all) > maxSearchChats {
		return all[:maxSearchChats], true, nil
	}
	return all, false, nil
}

func searchChatName(summary ChatSummary) string {
	if summary.Name != "" {
		return summary.Name
	}
	if summary.Scenario != "" {
		return summary.Scenario
	}
	if summary.Universe != "" {
		return summary.Universe
	}
	return fmt.Sprintf("Chat #%d", summary.ID)
}
