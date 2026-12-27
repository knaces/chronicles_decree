package httpapi

import (
	"fmt"
	"net/http"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// Data from an older or a newer version says so in words instead of "internal error".
func TestDataFromAnotherVersionHasAPlainMessage(t *testing.T) {
	for cause, message := range map[error]string{
		storage.ErrSchemaTooOld: oldDataMessage,
		storage.ErrSchemaTooNew: newDataMessage,
	} {
		status, err := classify(fmt.Errorf("chat: open chat: %w", cause))
		if status != http.StatusServiceUnavailable || err.Code != apperr.CodeNotConfigured || err.Message != message {
			t.Fatalf("classify(%v) = %d, %+v", cause, status, err)
		}
	}
}
