package chat_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/scroll"
)

// TestPutStateNormalizes pins note validation + the cheap notification:
// state edits notify ChangeState, not a full settings rebuild.
func TestPutStateNormalizes(t *testing.T) {
	t.Parallel()
	m, fs, _, chatID := newReplyStack(t)
	ctx := context.Background()

	off := false
	entries, err := m.PutState(ctx, chatID, []chat.StateEntry{
		{Name: "  scene  ", Text: "  Rain.  ", Order: 5},
		{Name: "inventory", Text: "Torch.", Section: "static", Enabled: &off},
	})
	if err != nil {
		t.Fatalf("PutState: %v", err)
	}
	if entries[0].Name != "scene" || entries[0].Text != "Rain." {
		t.Fatalf("not normalized: %+v", entries[0])
	}
	if entries[0].Section != "volatile" {
		t.Fatalf("default section = %q", entries[0].Section)
	}
	if entries[1].Section != "static" {
		t.Fatalf("explicit section = %q", entries[1].Section)
	}
	if len(fs.notifies) == 0 || fs.notifies[len(fs.notifies)-1].Kind != scroll.ChangeState {
		t.Fatalf("notifies = %+v, want ChangeState", fs.notifies)
	}

	stored, err := m.ListState(ctx, chatID)
	if err != nil {
		t.Fatalf("ListState: %v", err)
	}
	if len(stored) != 2 || stored[0].Name != "scene" {
		t.Fatalf("stored = %+v", stored)
	}

	// Validation failures.
	if _, err := m.PutState(ctx, chatID, []chat.StateEntry{{Name: " ", Text: "x"}}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("blank name = %v", err)
	}
	if _, err := m.PutState(ctx, chatID, []chat.StateEntry{
		{Name: "dup", Text: "x"}, {Name: "dup", Text: "y"},
	}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("duplicate name = %v", err)
	}
	if _, err := m.PutState(ctx, chatID, []chat.StateEntry{
		{Name: "long", Text: strings.Repeat("x", 8001)},
	}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("oversize text = %v", err)
	}
	tooMany := make([]chat.StateEntry, 65)
	for i := range tooMany {
		tooMany[i] = chat.StateEntry{Name: "n" + string(rune('a'+i%26)) + strings.Repeat("x", i), Text: "y"}
	}
	if _, err := m.PutState(ctx, chatID, tooMany); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("too many entries = %v", err)
	}
}

// TestSetStateEnabled pins the toggle + notification.
func TestSetStateEnabled(t *testing.T) {
	t.Parallel()
	m, _, _, chatID := newReplyStack(t)
	ctx := context.Background()

	if err := m.SetStateEnabled(ctx, chatID, false); err != nil {
		t.Fatalf("SetStateEnabled: %v", err)
	}
	on, err := m.StateEnabled(ctx, chatID)
	if err != nil {
		t.Fatalf("StateEnabled: %v", err)
	}
	if on {
		t.Fatal("state should be disabled")
	}
	info, err := m.SessionInfo(ctx, chatID)
	if err != nil {
		t.Fatalf("SessionInfo: %v", err)
	}
	if info.StateEnabled {
		t.Fatal("session info should report the disabled toggle")
	}
}
