package httpapi

import (
	"fmt"
	"net/http"
	"strings"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/storage"
)

// Data from an older or a newer version says so in words instead of "internal error".
func TestDataFromAnotherVersionHasAPlainMessage(t *testing.T) {
	for cause, message := range map[error]string{
		storage.ErrSchemaTooOld: oldDataMessage,
		storage.ErrSchemaTooNew: newDataMessage,
	} {
		status, err := classify(fmt.Errorf("space: open profile db: %w", cause))
		if status != http.StatusServiceUnavailable || err.Code != apperr.CodeNotConfigured || err.Message != message {
			t.Fatalf("classify(%v) = %d, %+v", cause, status, err)
		}
	}
}

// One chat that cannot be read never sounds like the whole data folder.
func TestAnUnreadableChatSaysThatOnlyItIsAffected(t *testing.T) {
	for _, reason := range []string{chat.UnreadableOlder, chat.UnreadableNewer, chat.UnreadableDamaged} {
		status, err := classify(&chat.UnreadableError{ChatID: "c", Reason: reason, Err: storage.ErrSchemaTooOld})
		if status != http.StatusUnprocessableEntity || err.Code != apperr.CodeChatUnreadable || err.Details["reason"] != reason ||
			!strings.Contains(err.Message, "Your other chats and your library are not affected") || strings.Contains(err.Message, "data folder") {
			t.Fatalf("classify(%s) = %d, %+v", reason, status, err)
		}
	}
}
