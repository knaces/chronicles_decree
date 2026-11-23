package chat_test

import (
	"context"
	"testing"

	"chronicles-decree/server/src/chat"
)

// TestCreateDraftRejectsMissingGroup pins B-16: a generation that lands after
// its group was committed/deleted must not write an orphan draft.
func TestCreateDraftRejectsMissingGroup(t *testing.T) {
	t.Parallel()
	m, _, _, chatID := newReplyStack(t)
	if _, err := m.CreateDraft(context.Background(), chatID, chat.DraftState{
		GroupID: "gone", Slot: "main", Kind: "reply",
		OwnerKind: "universe", TargetKind: "user", Variants: []string{"x"},
	}); err == nil {
		t.Fatal("draft for a missing group should be rejected")
	}
}
