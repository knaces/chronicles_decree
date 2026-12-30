package chat

import (
	"errors"
	"fmt"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// Only a chat that is gone or not to be read is passed over; a real database
// error always reaches the caller.
func TestSkipPassesOverNoRealError(t *testing.T) {
	for _, err := range []error{
		apperr.NotFound("chat not found"),
		fmt.Errorf("x: %w", &UnreadableError{ChatID: "c", Reason: UnreadableOlder, Err: storage.ErrSchemaTooOld}),
	} {
		if !Skip("c", err) {
			t.Errorf("Skip(%v) = false", err)
		}
	}
	for _, err := range []error{nil, errors.New("disk I/O error"), errors.New("database is locked"), storage.ErrSchemaTooOld} {
		if Skip("c", err) {
			t.Errorf("Skip(%v) = true", err)
		}
	}
}
