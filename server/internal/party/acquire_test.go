package party

import (
	"context"
	"testing"

	"chronicles-decree/server/internal/apperr"
)

func TestMalformedChatIDRejectedBeforeHook(t *testing.T) {
	env := newPartyEnv(t)
	calls := 0
	env.chatExistsFn = func(ctx context.Context, chatID string) error {
		calls++
		return apperr.NotFound("chat not found")
	}
	if _, err := env.mgr.Get(context.Background(), "bad/id"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Get malformed chat id = %v, want validation", err)
	}
	if calls != 0 {
		t.Fatalf("ChatExists called %d times before chat id validation", calls)
	}
}
