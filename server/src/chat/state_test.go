package chat_test

import (
	"context"
	"errors"
	"strconv"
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
	if len(stored) != 2 {
		t.Fatalf("stored = %+v", stored)
	}
	byName := map[string]string{}
	for _, entry := range stored {
		byName[entry.Name] = entry.Text
	}
	if byName["scene"] != "Rain." || byName["inventory"] != "Torch." {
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
	tooMany := make([]chat.StateEntry, 513)
	for i := range tooMany {
		tooMany[i] = chat.StateEntry{Name: "n" + string(rune('a'+i%26)) + strings.Repeat("x", i), Text: "y"}
	}
	if _, err := m.PutState(ctx, chatID, tooMany); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("too many entries = %v", err)
	}
}

// TestStatePerRowAndLargeList pins the table-backed write paths: one-note
// upsert/delete and lists beyond the old 64-entry cap.
func TestStatePerRowAndLargeList(t *testing.T) {
	t.Parallel()
	m, fs, _, chatID := newReplyStack(t)
	ctx := context.Background()

	entry, err := m.PutStateEntry(ctx, chatID, chat.StateEntry{Name: "  scene  ", Text: " Rain. "})
	if err != nil {
		t.Fatalf("PutStateEntry: %v", err)
	}
	if entry.Name != "scene" || entry.Text != "Rain." {
		t.Fatalf("not normalized: %+v", entry)
	}
	if _, err := m.PutStateEntry(ctx, chatID, chat.StateEntry{Name: "scene", Text: "Sun."}); err != nil {
		t.Fatalf("upsert: %v", err)
	}
	stored, err := m.ListState(ctx, chatID)
	if err != nil || len(stored) != 1 || stored[0].Text != "Sun." {
		t.Fatalf("after upsert = %+v, err=%v", stored, err)
	}
	if len(fs.notifies) == 0 || fs.notifies[len(fs.notifies)-1].Kind != scroll.ChangeState {
		t.Fatalf("notifies = %+v", fs.notifies)
	}

	many := make([]chat.StateEntry, 100)
	for i := range many {
		many[i] = chat.StateEntry{Name: "note-" + strconv.Itoa(i), Text: "x", Order: i}
	}
	if _, err := m.PutState(ctx, chatID, many); err != nil {
		t.Fatalf("large PutState: %v", err)
	}
	stored, err = m.ListState(ctx, chatID)
	if err != nil || len(stored) != 100 {
		t.Fatalf("large list = %d, err=%v", len(stored), err)
	}

	if err := m.DeleteStateEntry(ctx, chatID, "note-1"); err != nil {
		t.Fatalf("DeleteStateEntry: %v", err)
	}
	stored, _ = m.ListState(ctx, chatID)
	if len(stored) != 99 {
		t.Fatalf("after delete = %d", len(stored))
	}
	for _, entry := range stored {
		if entry.Name == "note-1" {
			t.Fatal("deleted entry still present")
		}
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
