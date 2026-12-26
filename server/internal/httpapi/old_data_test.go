package httpapi

import (
	"fmt"
	"net/http"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// Data from an older version says so in words instead of "internal error".
func TestOldDataHasAPlainMessage(t *testing.T) {
	status, err := classify(fmt.Errorf("chat: open chat: %w", storage.ErrSchemaTooOld))
	if status != http.StatusServiceUnavailable || err.Code != apperr.CodeNotConfigured || err.Message != oldDataMessage {
		t.Fatalf("classify = %d, %+v", status, err)
	}
}
