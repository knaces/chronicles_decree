package storage_test

import (
	"context"
	"errors"
	"testing"

	"chronicles-decree/server/src/storage"
)

// newManager boots a Manager over a temp data dir.
func newManager(t *testing.T) *storage.Manager {
	t.Helper()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Fatalf("Close: %v", err)
		}
	})
	return store
}

func appendTurn(t *testing.T, store *storage.Manager, chatID int64, text string) storage.ChatTurn {
	t.Helper()
	member := int64(0)
	turn, err := store.AppendChatTurn(context.Background(), chatID, "user", &member, text, "")
	if err != nil {
		t.Fatalf("AppendChatTurn: %v", err)
	}
	return turn
}

// TestChatTurnPositions pins append spacing and midpoint/top/bottom
// moves: id is identity, position is order.
func TestChatTurnPositions(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}

	t1 := appendTurn(t, store, chatID, "one")
	t2 := appendTurn(t, store, chatID, "two")
	t3 := appendTurn(t, store, chatID, "three")
	if t1.Position != 1000 || t2.Position != 2000 || t3.Position != 3000 {
		t.Fatalf("append positions = %v/%v/%v, want 1000/2000/3000",
			t1.Position, t2.Position, t3.Position)
	}

	// Midpoint: move three before two -> between one and two.
	if err := store.MoveChatTurn(ctx, chatID, t3.ID, t2.ID); err != nil {
		t.Fatalf("MoveChatTurn midpoint: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 3 || turns[0].ID != t1.ID || turns[1].ID != t3.ID || turns[2].ID != t2.ID {
		t.Fatalf("midpoint order = %v", turnIDs(turns))
	}
	if !(turns[1].Position > turns[0].Position && turns[1].Position < turns[2].Position) {
		t.Fatalf("midpoint position not between neighbours: %v", turns[1].Position)
	}

	// Top: move two before one.
	if err := store.MoveChatTurn(ctx, chatID, t2.ID, t1.ID); err != nil {
		t.Fatalf("MoveChatTurn top: %v", err)
	}
	turns, _ = store.ListChatTurns(ctx, chatID)
	if turns[0].ID != t2.ID {
		t.Fatalf("top order = %v, want two first", turnIDs(turns))
	}
	if turns[0].Position >= turns[1].Position {
		t.Fatalf("top position should be below next: %v >= %v", turns[0].Position, turns[1].Position)
	}

	// Bottom: move two to the end (beforeID 0).
	if err := store.MoveChatTurn(ctx, chatID, t2.ID, 0); err != nil {
		t.Fatalf("MoveChatTurn bottom: %v", err)
	}
	turns, _ = store.ListChatTurns(ctx, chatID)
	if turns[len(turns)-1].ID != t2.ID {
		t.Fatalf("bottom order = %v, want two last", turnIDs(turns))
	}
	if turns[len(turns)-1].Position <= turns[len(turns)-2].Position {
		t.Fatalf("bottom position should be above previous: %v", turns[len(turns)-1].Position)
	}

	// Move with self is a no-op; unknown ids are ErrNotFound.
	if err := store.MoveChatTurn(ctx, chatID, t2.ID, t2.ID); err != nil {
		t.Fatalf("self move should no-op: %v", err)
	}
	if err := store.MoveChatTurn(ctx, chatID, 9999, 0); err == nil {
		t.Fatal("unknown turn move should fail")
	}
}

// TestChatTurnRebalance hammers midpoint insertion between the same
// two neighbours until the gap collapses, forcing the ROW_NUMBER
// rebalance; order must stay correct throughout.
func TestChatTurnRebalance(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}

	const n = 40
	turns := make([]storage.ChatTurn, n)
	for i := range turns {
		turns[i] = appendTurn(t, store, chatID, "turn")
	}
	// Move turns n-1 .. 1 before the last turn, in reverse, so each
	// move halves the same gap; 39 halvings from 1000.0 go below 1e-7.
	for i := n - 2; i >= 0; i-- {
		if err := store.MoveChatTurn(ctx, chatID, turns[i].ID, turns[n-1].ID); err != nil {
			t.Fatalf("move %d before last: %v", i, err)
		}
	}

	got, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(got) != n {
		t.Fatalf("turn count = %d, want %d", len(got), n)
	}
	// Expected order: moved rows in move order, then the anchor last.
	want := make([]int64, 0, n)
	for i := n - 2; i >= 0; i-- {
		want = append(want, turns[i].ID)
	}
	want = append(want, turns[n-1].ID)
	for i := range want {
		if got[i].ID != want[i] {
			t.Fatalf("order[%d] = %d, want %d", i, got[i].ID, want[i])
		}
	}
	// Positions strictly increasing after rebalance.
	for i := 1; i < len(got); i++ {
		if got[i].Position <= got[i-1].Position {
			t.Fatalf("positions not increasing at %d: %v <= %v",
				i, got[i].Position, got[i-1].Position)
		}
	}
}

// TestAppendAfterMove lands new rows at the end even after reordering.
func TestAppendAfterMove(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	t1 := appendTurn(t, store, chatID, "one")
	t2 := appendTurn(t, store, chatID, "two")
	if err := store.MoveChatTurn(ctx, chatID, t1.ID, t2.ID); err != nil {
		t.Fatalf("move: %v", err)
	}
	t3 := appendTurn(t, store, chatID, "three")
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if turns[len(turns)-1].ID != t3.ID {
		t.Fatalf("append did not land last: %v", turnIDs(turns))
	}
}

// TestSetCompressedText pins the compressor write path and the
// edit-clears contract.
func TestSetCompressedText(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	turn := appendTurn(t, store, chatID, "a long original message")

	if err := store.SetCompressedText(ctx, chatID, turn.ID, "short compressed"); err != nil {
		t.Fatalf("SetCompressedText: %v", err)
	}
	got, err := store.ChatTurnByID(ctx, chatID, turn.ID)
	if err != nil {
		t.Fatalf("ChatTurnByID: %v", err)
	}
	if !got.Compressed || got.CompressedText == nil || *got.CompressedText != "short compressed" {
		t.Fatalf("compressed state wrong: %+v", got)
	}

	// Saving identical text keeps the compressed rendering.
	if err := store.EditChatTurnText(ctx, chatID, turn.ID, "a long original message"); err != nil {
		t.Fatalf("EditChatTurnText same: %v", err)
	}
	got, _ = store.ChatTurnByID(ctx, chatID, turn.ID)
	if !got.Compressed || got.CompressedText == nil || *got.CompressedText != "short compressed" {
		t.Fatalf("identical save cleared compression: %+v", got)
	}

	// Editing the text clears the compression flag (work queue).
	if err := store.EditChatTurnText(ctx, chatID, turn.ID, "edited"); err != nil {
		t.Fatalf("EditChatTurnText: %v", err)
	}
	got, _ = store.ChatTurnByID(ctx, chatID, turn.ID)
	if got.Compressed || got.CompressedText != nil {
		t.Fatalf("edit did not clear compression: %+v", got)
	}

	// A stale compressor result is refused when the source text changed.
	if ok, err := store.SetCompressedTextIfUnchanged(ctx, chatID, turn.ID, "old text", "stale"); err != nil || ok {
		t.Fatalf("stale compressed write = %v, %v; want skipped", ok, err)
	}
	if ok, err := store.SetCompressedTextIfUnchanged(ctx, chatID, turn.ID, "edited", "guarded"); err != nil || !ok {
		t.Fatalf("guarded compressed write = %v, %v; want written", ok, err)
	}
	got, _ = store.ChatTurnByID(ctx, chatID, turn.ID)
	if got.CompressedText == nil || *got.CompressedText != "guarded" {
		t.Fatalf("guarded compression missing: %+v", got)
	}

	// Unknown turn -> ErrNotFound.
	if err := store.SetCompressedText(ctx, chatID, 9999, "x"); err == nil {
		t.Fatal("unknown turn should fail")
	}

	// Clear resets a compressed turn.
	if err := store.SetCompressedText(ctx, chatID, turn.ID, "again"); err != nil {
		t.Fatalf("SetCompressedText: %v", err)
	}
	if err := store.ClearCompressedText(ctx, chatID, turn.ID); err != nil {
		t.Fatalf("ClearCompressedText: %v", err)
	}
	got, _ = store.ChatTurnByID(ctx, chatID, turn.ID)
	if got.Compressed || got.CompressedText != nil {
		t.Fatalf("clear failed: %+v", got)
	}
}

func turnIDs(turns []storage.ChatTurn) []int64 {
	ids := make([]int64, len(turns))
	for i, t := range turns {
		ids[i] = t.ID
	}
	return ids
}

// TestMarkPromptStaleFrom pins prompt staleness scoping: the edited turn and
// every later prompt become stale, earlier ones stay current.
func TestMarkPromptStaleFrom(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	assistant := int64(0)
	meta := storage.TurnMeta{Prompt: &storage.PromptMeta{PromptTokens: 10, TotalTokens: 10}}
	first, err := store.AppendChatTurnMeta(ctx, chatID, "assistant", &assistant, "one", "", "", meta)
	if err != nil {
		t.Fatalf("append first: %v", err)
	}
	second, err := store.AppendChatTurnMeta(ctx, chatID, "assistant", &assistant, "two", "", "", meta)
	if err != nil {
		t.Fatalf("append second: %v", err)
	}
	third, err := store.AppendChatTurnMeta(ctx, chatID, "assistant", &assistant, "three", "", "", meta)
	if err != nil {
		t.Fatalf("append third: %v", err)
	}
	if err := store.MarkPromptStaleFrom(ctx, chatID, second.Position, true); err != nil {
		t.Fatalf("MarkPromptStaleFrom: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	byID := map[int64]storage.ChatTurn{}
	for _, turn := range turns {
		byID[turn.ID] = turn
	}
	if byID[first.ID].Meta.Prompt == nil || byID[first.ID].Meta.Prompt.Stale {
		t.Fatalf("first prompt stale = %+v", byID[first.ID].Meta.Prompt)
	}
	if byID[second.ID].Meta.Prompt == nil || !byID[second.ID].Meta.Prompt.Stale {
		t.Fatalf("second prompt stale = %+v", byID[second.ID].Meta.Prompt)
	}
	if byID[third.ID].Meta.Prompt == nil || !byID[third.ID].Meta.Prompt.Stale {
		t.Fatalf("third prompt stale = %+v", byID[third.ID].Meta.Prompt)
	}
}

// TestCommitTurnGroupAtomic pins the group commit transaction: a mid-batch
// failure leaves no partial history and keeps the group open, so a retry
// cannot duplicate replies. Reply-to-draft keys resolve inside the batch.
func TestCommitTurnGroupAtomic(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	chatID, err := m.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	const groupID = "g-atomic"
	if err := m.CreateTurnGroup(ctx, chatID, storage.TurnGroupRecord{GroupID: groupID, State: "generating"}); err != nil {
		t.Fatalf("CreateTurnGroup: %v", err)
	}
	if err := m.PutTurnDraft(ctx, chatID, storage.TurnDraftRecord{
		DraftKey: groupID + ":main", GroupID: groupID, Slot: "main",
		Variants: `[{"text":"hi"}]`, Selected: 0, Meta: storage.TurnMeta{},
	}); err != nil {
		t.Fatalf("PutTurnDraft: %v", err)
	}
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		t.Fatalf("Chat: %v", err)
	}
	if _, err := db.ExecContext(ctx, `CREATE TRIGGER commit_guard BEFORE INSERT ON chatlog
		WHEN NEW.text = 'boom' BEGIN SELECT RAISE(ABORT, 'boom'); END;`); err != nil {
		t.Fatalf("create trigger: %v", err)
	}

	_, err = m.CommitTurnGroup(ctx, chatID, groupID, []storage.CommittedTurn{
		{DraftKey: "a", Role: "assistant", Text: "ok", Position: 1000},
		{DraftKey: "b", Role: "assistant", Text: "boom", Position: 2000},
	})
	if err == nil {
		t.Fatal("guarded insert should fail the commit")
	}
	if turns, err := m.ListChatTurns(ctx, chatID); err != nil || len(turns) != 0 {
		t.Fatalf("partial history survived: %+v, %v", turns, err)
	}
	if _, err := m.GetTurnGroup(ctx, chatID, groupID); err != nil {
		t.Fatalf("group dropped on failure: %v", err)
	}
	if drafts, err := m.ListTurnDraftsByGroup(ctx, chatID, groupID); err != nil || len(drafts) != 1 {
		t.Fatalf("drafts after failure = %+v, %v", drafts, err)
	}

	if _, err := db.ExecContext(ctx, `DROP TRIGGER commit_guard`); err != nil {
		t.Fatalf("drop trigger: %v", err)
	}
	main := storage.CommittedTurn{DraftKey: "main", Role: "assistant", Text: "reply", Position: 3000}
	follow := storage.CommittedTurn{
		DraftKey: "party", Role: "assistant", Text: "party reply", Position: 4000,
		Meta: storage.TurnMeta{ReplyToDraftKeys: []string{"main"}},
	}
	turns, err := m.CommitTurnGroup(ctx, chatID, groupID, []storage.CommittedTurn{main, follow})
	if err != nil {
		t.Fatalf("retry commit: %v", err)
	}
	if len(turns) != 2 {
		t.Fatalf("committed turns = %+v", turns)
	}
	if len(turns[1].Meta.ReplyToTurnIDs) != 1 || turns[1].Meta.ReplyToTurnIDs[0] != turns[0].ID {
		t.Fatalf("reply-to ids = %+v, want %d", turns[1].Meta.ReplyToTurnIDs, turns[0].ID)
	}
	if len(turns[1].Meta.ReplyToDraftKeys) != 0 {
		t.Fatalf("draft keys survived commit: %+v", turns[1].Meta.ReplyToDraftKeys)
	}
	all, err := m.ListChatTurns(ctx, chatID)
	if err != nil || len(all) != 2 {
		t.Fatalf("history after retry = %+v, %v", all, err)
	}
	if _, err := m.GetTurnGroup(ctx, chatID, groupID); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("group after commit = %v, want ErrNotFound", err)
	}
}
