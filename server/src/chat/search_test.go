package chat_test

import (
	"context"
	"errors"
	"testing"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chat"
)

func TestSearchFanOut(t *testing.T) {
	m, _, store := newStack(t)
	ctx := context.Background()
	first, err := m.CreateSession(ctx, chat.CreateSessionOpts{UniverseName: "CYOA", Name: "First story"})
	if err != nil {
		t.Fatalf("CreateSession first: %v", err)
	}
	second, err := m.CreateSession(ctx, chat.CreateSessionOpts{UniverseName: "CYOA", Name: "Second story"})
	if err != nil {
		t.Fatalf("CreateSession second: %v", err)
	}
	user := int64(0)
	if _, err := store.AppendChatTurnOrigin(ctx, first.ID, "user", &user, "A dragon guards the pass", "", ""); err != nil {
		t.Fatalf("append first: %v", err)
	}
	if _, err := store.AppendChatTurnOrigin(ctx, second.ID, "assistant", nil, "The dragon sleeps", "", ""); err != nil {
		t.Fatalf("append second: %v", err)
	}
	if _, err := store.AppendChatTurnOrigin(ctx, second.ID, "user", &user, "A quiet morning", "", ""); err != nil {
		t.Fatalf("append second 2: %v", err)
	}

	all, err := m.Search(ctx, chat.SearchRequest{Text: "dragon"})
	if err != nil {
		t.Fatalf("Search profile: %v", err)
	}
	if len(all.Hits) != 2 || all.ChatsSearched != 2 {
		t.Fatalf("profile hits=%d chats=%d, want 2/2", len(all.Hits), all.ChatsSearched)
	}
	names := map[string]bool{}
	for _, hit := range all.Hits {
		names[hit.ChatName] = true
		if hit.Snippet == "" || len(hit.Highlights) == 0 {
			t.Fatalf("hit missing snippet/highlights: %+v", hit)
		}
	}
	if !names["First story"] || !names["Second story"] {
		t.Fatalf("chat names = %v", names)
	}

	scoped, err := m.Search(ctx, chat.SearchRequest{Text: "dragon", Scope: "chat", ChatID: second.ID})
	if err != nil {
		t.Fatalf("Search chat: %v", err)
	}
	if len(scoped.Hits) != 1 || scoped.Hits[0].ChatID != second.ID {
		t.Fatalf("scoped hits = %+v", scoped.Hits)
	}

	userOnly, err := m.Search(ctx, chat.SearchRequest{Text: "dragon", Role: "user"})
	if err != nil {
		t.Fatalf("Search role: %v", err)
	}
	if len(userOnly.Hits) != 1 || userOnly.Hits[0].Owner != "User" {
		t.Fatalf("role hits = %+v", userOnly.Hits)
	}

	recent, err := m.Search(ctx, chat.SearchRequest{Limit: 2})
	if err != nil {
		t.Fatalf("Search recent: %v", err)
	}
	if len(recent.Hits) != 2 || recent.Hits[0].Snippet == "" {
		t.Fatalf("recent hits = %+v", recent.Hits)
	}

	if _, err := m.Search(ctx, chat.SearchRequest{Text: `"unterminated`}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("bad query error = %v, want validation", err)
	}
	if _, err := m.Search(ctx, chat.SearchRequest{Scope: "chat"}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("missing chat id error = %v, want validation", err)
	}
}
