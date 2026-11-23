package storage_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"chronicles-decree/server/src/storage"
)

func TestSearchChatTurns(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	user := int64(0)
	member := int64(3)
	userTurn, err := store.AppendChatTurnOrigin(ctx, chatID, "user", &user, "The quick brown fox jumps", "", "")
	if err != nil {
		t.Fatalf("append user: %v", err)
	}
	if _, err := store.AppendChatTurnOrigin(ctx, chatID, "assistant", &member, "A slow blue fox watches", "", "party"); err != nil {
		t.Fatalf("append assistant: %v", err)
	}
	if _, err := store.AppendChatTurnOrigin(ctx, chatID, "system", nil, "Scene setup without the animal", "", ""); err != nil {
		t.Fatalf("append system: %v", err)
	}

	hits, err := store.SearchChatTurns(ctx, chatID, storage.SearchQuery{Text: "fox", Limit: 20})
	if err != nil {
		t.Fatalf("SearchChatTurns: %v", err)
	}
	if len(hits) != 2 {
		t.Fatalf("fox hits = %d, want 2", len(hits))
	}
	for _, hit := range hits {
		if !strings.Contains(hit.Snippet, "fox") {
			t.Fatalf("snippet %q missing term", hit.Snippet)
		}
		if len(hit.Highlights) == 0 {
			t.Fatalf("hit %d has no highlights", hit.TurnID)
		}
	}

	roleHits, err := store.SearchChatTurns(ctx, chatID, storage.SearchQuery{Text: "fox", Role: "assistant"})
	if err != nil {
		t.Fatalf("role search: %v", err)
	}
	if len(roleHits) != 1 || roleHits[0].Member == nil || *roleHits[0].Member != 3 {
		t.Fatalf("role search = %+v", roleHits)
	}

	originHits, err := store.SearchChatTurns(ctx, chatID, storage.SearchQuery{Text: "fox", Origin: "party"})
	if err != nil {
		t.Fatalf("origin search: %v", err)
	}
	if len(originHits) != 1 {
		t.Fatalf("origin hits = %d, want 1", len(originHits))
	}

	// Empty text lists recent turns newest first without ranking.
	recent, err := store.SearchChatTurns(ctx, chatID, storage.SearchQuery{Limit: 2})
	if err != nil {
		t.Fatalf("recent search: %v", err)
	}
	if len(recent) != 2 || recent[0].Role != "system" {
		t.Fatalf("recent = %+v", recent)
	}
	// Recent ordering follows display position, not the insertion timestamp:
	// move the first user turn to the bottom and it becomes the newest row.
	if err := store.MoveChatTurn(ctx, chatID, userTurn.ID, 0); err != nil {
		t.Fatalf("MoveChatTurn: %v", err)
	}
	recent, err = store.SearchChatTurns(ctx, chatID, storage.SearchQuery{Limit: 1})
	if err != nil {
		t.Fatalf("recent after move: %v", err)
	}
	if len(recent) != 1 || recent[0].TurnID != userTurn.ID {
		t.Fatalf("recent after move = %+v, want turn %d", recent, userTurn.ID)
	}

	// Editing text must move the FTS entry.
	if err := store.EditChatTurnText(ctx, chatID, roleHits[0].TurnID, "A slow blue wolf watches"); err != nil {
		t.Fatalf("EditChatTurnText: %v", err)
	}
	if hits, err := store.SearchChatTurns(ctx, chatID, storage.SearchQuery{Text: "wolf"}); err != nil || len(hits) != 1 {
		t.Fatalf("wolf after edit = %d, %v", len(hits), err)
	}
	if hits, err := store.SearchChatTurns(ctx, chatID, storage.SearchQuery{Text: "fox"}); err != nil || len(hits) != 1 {
		t.Fatalf("fox after edit = %d, %v", len(hits), err)
	}

	// Deleting a turn must remove it from the index.
	if err := store.DeleteChatTurn(ctx, chatID, roleHits[0].TurnID); err != nil {
		t.Fatalf("DeleteChatTurn: %v", err)
	}
	if hits, err := store.SearchChatTurns(ctx, chatID, storage.SearchQuery{Text: "wolf"}); err != nil || len(hits) != 0 {
		t.Fatalf("wolf after delete = %d, %v", len(hits), err)
	}

	if _, err := store.SearchChatTurns(ctx, chatID, storage.SearchQuery{Text: `"unterminated`}); !errors.Is(err, storage.ErrSearchQuery) {
		t.Fatalf("bad query error = %v, want ErrSearchQuery", err)
	}
}
