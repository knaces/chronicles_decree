package chat

import (
	"context"
	"slices"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/scroll"
)

func assertVariants(t *testing.T, row Row, selected int, want ...string) {
	t.Helper()
	if !slices.Equal(row.Variants, want) || row.VariantIndex != selected {
		t.Fatalf("variants = %q at %d, want %q at %d", row.Variants, row.VariantIndex, want, selected)
	}
	if len(want) > 0 && row.Text != want[selected] {
		t.Fatalf("text = %q, want the selected variant %q", row.Text, want[selected])
	}
}

func TestVariantSelectEditRemoveOnLastTurn(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Variants"})
	env.appendRow(chat.ID, RowInput{Role: "user", Text: "u1", Position: posPtr(0)})
	row := env.commitVariants(chat.ID, 1000, "alpha", "beta", "gamma")
	assertVariants(t, row, 2, "alpha", "beta", "gamma")
	env.seedRowCompression(chat.ID, row.ID, "sum", "comp", "model", env.nowMs()+100000)

	ch, unsub := env.subscribeChanges()
	defer unsub()
	row, err := env.mgr.SelectVariant(ctx, chat.ID, row.ID, row.Revision, 0)
	if err != nil {
		t.Fatalf("SelectVariant: %v", err)
	}
	assertVariants(t, row, 0, "alpha", "beta", "gamma")
	stored := env.chatRowInDB(chat.ID, row.ID)
	if stored.Summary != "" || stored.CompressedText != "" || env.leaseExists(chat.ID, row.ID) {
		t.Fatalf("selection kept derived text: %+v", stored)
	}
	if got := drainChanges(ch); len(got) != 1 || got[0].Kind != scroll.ChangeEdited || got[0].OldestTouched != row.ID {
		t.Fatalf("select changes = %+v", got)
	}
	// Only the selected text is searchable.
	for text, want := range map[string]int{"alpha": 1, "beta": 0, "gamma": 0} {
		if hits, _ := env.mgr.SearchChat(ctx, chat.ID, text, 0); len(hits) != want {
			t.Fatalf("search %q = %d hits, want %d", text, len(hits), want)
		}
	}

	same, err := env.mgr.SelectVariant(ctx, chat.ID, row.ID, row.Revision, 0)
	if err != nil || same.Revision != row.Revision || len(drainChanges(ch)) != 0 {
		t.Fatalf("reselect = rev %d, %v; want no write", same.Revision, err)
	}
	if _, err := env.mgr.SelectVariant(ctx, chat.ID, row.ID, row.Revision, 3); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("out of range err = %v", err)
	}
	if _, err := env.mgr.SelectVariant(ctx, chat.ID, row.ID, row.Revision-1, 1); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("stale revision err = %v", err)
	}

	// An edit replaces the selected text only.
	row, err = env.mgr.EditRow(ctx, chat.ID, row.ID, row.Revision, "edited")
	if err != nil {
		t.Fatalf("EditRow: %v", err)
	}
	assertVariants(t, row, 0, "edited", "beta", "gamma")
	drainChanges(ch)

	// Removing an unselected variant leaves the text, so prompts stay valid.
	row, err = env.mgr.RemoveVariant(ctx, chat.ID, row.ID, row.Revision, 1)
	if err != nil {
		t.Fatalf("RemoveVariant unselected: %v", err)
	}
	assertVariants(t, row, 0, "edited", "gamma")
	if got := drainChanges(ch); len(got) != 0 {
		t.Fatalf("unselected removal published %+v", got)
	}
	// Removing the selected one selects its neighbor; a single text is no list.
	row, err = env.mgr.RemoveVariant(ctx, chat.ID, row.ID, row.Revision, 0)
	if err != nil || row.Text != "gamma" {
		t.Fatalf("RemoveVariant selected = %+v, %v", row, err)
	}
	assertVariants(t, row, 0)
	if _, err := env.mgr.RemoveVariant(ctx, chat.ID, row.ID, row.Revision, 0); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("remove only text err = %v", err)
	}
}

func TestVariantsOfAnEarlierTurnAreSealed(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Sealed"})
	env.appendRow(chat.ID, RowInput{Role: "user", Text: "u1", Position: posPtr(0)})
	row := env.commitVariants(chat.ID, 1000, "alpha", "beta")
	next := env.appendRow(chat.ID, RowInput{Role: "user", Text: "u2", Position: posPtr(2000)})

	if _, err := env.mgr.SelectVariant(ctx, chat.ID, row.ID, row.Revision, 0); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("select on an earlier turn = %v", err)
	}
	if _, err := env.mgr.RemoveVariant(ctx, chat.ID, row.ID, row.Revision, 0); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("remove on an earlier turn = %v", err)
	}
	stored := env.chatRowInDB(chat.ID, row.ID)
	if stored.Revision != row.Revision {
		t.Fatalf("refused change wrote revision %d", stored.Revision)
	}
	assertVariants(t, stored, 1, "alpha", "beta")

	// A branch that ends here can use the other version; this chat keeps its own.
	branch, err := env.mgr.Branch(ctx, chat.ID, row.ID, "Other version")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.mgr.SelectVariant(ctx, branch.ID, row.ID, row.Revision, 0); err != nil {
		t.Fatalf("select on the branch: %v", err)
	}
	assertVariants(t, env.chatRowInDB(branch.ID, row.ID), 0, "alpha", "beta")
	assertVariants(t, env.chatRowInDB(chat.ID, row.ID), 1, "alpha", "beta")

	// Deleting the later turn makes this one the last again.
	if err := env.mgr.DeleteRow(ctx, chat.ID, next.ID, next.Revision); err != nil {
		t.Fatal(err)
	}
	row, err = env.mgr.SelectVariant(ctx, chat.ID, row.ID, row.Revision, 0)
	if err != nil {
		t.Fatalf("select after the later turn is gone: %v", err)
	}
	assertVariants(t, row, 0, "alpha", "beta")
}

func TestVariantRemoveLastSelectedAndBeforeSelected(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Remove"})
	row := env.commitVariants(chat.ID, 0, "a", "b", "c", "d")
	row, err := env.mgr.RemoveVariant(ctx, chat.ID, row.ID, row.Revision, 0)
	if err != nil {
		t.Fatal(err)
	}
	assertVariants(t, row, 2, "b", "c", "d")
	row, err = env.mgr.RemoveVariant(ctx, chat.ID, row.ID, row.Revision, 2)
	if err != nil {
		t.Fatal(err)
	}
	assertVariants(t, row, 1, "b", "c")
}

func TestRemovedVariantTakesItsMarks(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Marks"})
	row := env.commitVariants(chat.ID, 0, "a", "b", "c")
	for i, name := range []string{"joy", "anger", "fear"} {
		var err error
		if row, err = env.mgr.SelectVariant(ctx, chat.ID, row.ID, row.Revision, i); err != nil {
			t.Fatal(err)
		}
		if err := env.mgr.SetRowExpression(ctx, chat.ID, row.ID, name); err != nil {
			t.Fatal(err)
		}
		row = env.chatRowInDB(chat.ID, row.ID)
	}
	for _, step := range []struct {
		remove, left int
		shown        string
	}{{2, 2, "anger"}, {0, 1, "anger"}} { // the selected one, then another
		var err error
		if row, err = env.mgr.RemoveVariant(ctx, chat.ID, row.ID, row.Revision, step.remove); err != nil {
			t.Fatal(err)
		}
		if row.Meta.Expression != step.shown || len(row.Marks) != step.left {
			t.Fatalf("after removing %d: %q with %d marks", step.remove, row.Meta.Expression, len(row.Marks))
		}
	}
}

// Two speakers can say the same words with other feelings.
func TestPriorMarksStayWithTheirSpeaker(t *testing.T) {
	row := func(member, feeling string) Row {
		return Row{Role: "assistant", Origin: "party", MemberID: member, Text: "Yes.",
			Marks: map[string]TextMarks{textKey("Yes."): {Expression: feeling}}}
	}
	a, b := row("1", "joy"), row("2", "anger")
	prior := priorMarks([]Row{a, b})
	for _, r := range []Row{a, b} {
		if got := keepMarks(prior[variantKey(r)], r); got[textKey("Yes.")].Expression != r.Marks[textKey("Yes.")].Expression {
			t.Errorf("member %s got %+v", r.MemberID, got)
		}
	}
}

func TestVariantsSurviveRestartMoveBranchAndDelete(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Durable"})
	user := env.appendRow(chat.ID, RowInput{Role: "user", Text: "u", Position: posPtr(0)})
	row := env.commitVariants(chat.ID, 1000, "one", "two")
	note := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "n", Position: posPtr(3000), Meta: RowMeta{Phase: "continue"}})

	if _, err := env.mgr.MoveRow(ctx, chat.ID, row.ID, note.ID, ""); err != nil {
		t.Fatalf("MoveRow: %v", err)
	}
	if err := env.mgr.Close(); err != nil {
		t.Fatal(err)
	}
	env.mgr = NewManager(env.profile, env.store, env.bus, env.clock.Now, Options{Hooks: env.mgr.hooks})
	row = env.chatRowInDB(chat.ID, row.ID)
	assertVariants(t, row, 1, "one", "two")

	branch, err := env.mgr.Branch(ctx, chat.ID, row.ID, "Copy")
	if err != nil {
		t.Fatalf("Branch: %v", err)
	}
	copied := env.chatRowInDB(branch.ID, row.ID)
	assertVariants(t, copied, 1, "one", "two")
	if _, err := env.mgr.SelectVariant(ctx, branch.ID, copied.ID, copied.Revision, 0); err != nil {
		t.Fatalf("SelectVariant on branch: %v", err)
	}
	assertVariants(t, env.chatRowInDB(chat.ID, row.ID), 1, "one", "two")

	if err := env.mgr.DeleteRow(ctx, chat.ID, user.ID, user.Revision); err != nil {
		t.Fatalf("DeleteRow: %v", err)
	}
	if rows := env.rows(chat.ID); len(rows) != 0 {
		t.Fatalf("rows after turn delete = %+v", rows)
	}
}

func TestRegenerateCarriesVariantsByWhoSpeaks(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Regenerate"})
	user := env.appendRow(chat.ID, RowInput{Role: "user", Text: "u", Position: posPtr(0)})

	type reply struct {
		stage, origin, member, text string
	}
	var replies []reply
	env.mgr.SetStageRunner(&recordingRunner{fn: func(ctx context.Context, req StageRunRequest) error {
		for i, r := range replies {
			phase := r.origin
			if phase == "" {
				phase = "reply"
			}
			if _, err := env.mgr.ReserveStage(ctx, req.ChatID, r.stage, req.PrimaryPosition+int64(i)*PositionGap); err != nil {
				return err
			}
			if _, _, err := env.mgr.SettleStage(ctx, req.ChatID, r.stage, StageCommitInput{
				Text: r.text, Origin: r.origin, MemberID: r.member, Meta: RowMeta{Phase: phase},
				PriorVariants: req.PriorVariants,
			}); err != nil {
				return err
			}
		}
		return nil
	}})
	run := func(next ...reply) []Row {
		t.Helper()
		replies = next
		if err := env.mgr.RegenerateTurn(ctx, chat.ID, user.ID, nil); err != nil {
			t.Fatalf("RegenerateTurn: %v", err)
		}
		return env.rows(chat.ID)[1:]
	}

	run(reply{"main", "", "", "m1"}, reply{"party:group", "party", "1", "a1"},
		reply{"party:group#1", "party", "2", "b1"}, reply{"universe:1", "universe", "", "w1"})
	// The next turn belongs to other rows: its texts are not variants of these.
	env.appendRow(chat.ID, RowInput{Role: "user", Text: "u2"})
	env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "other turn", Meta: RowMeta{Phase: "reply"}})
	// Members answer in another order and through individual stages.
	rows := run(reply{"main", "", "", "m2"}, reply{"party:2", "party", "2", "b2"},
		reply{"party:1", "party", "1", "a2"}, reply{"universe:1", "universe", "", "w2"})
	if len(rows) != 4 {
		t.Fatalf("rows = %v", rowIDs(rows))
	}
	assertVariants(t, rows[0], 1, "m1", "m2")
	assertVariants(t, rows[1], 1, "b1", "b2")
	assertVariants(t, rows[2], 1, "a1", "a2")
	assertVariants(t, rows[3], 1, "w1", "w2")

	// A member that is new this time starts without variants, and a repeated
	// text is selected instead of stored twice.
	rows = run(reply{"main", "", "", "m1"}, reply{"party:3", "party", "3", "c1"})
	assertVariants(t, rows[0], 0, "m1", "m2")
	assertVariants(t, rows[1], 0)

	// A run that commits nothing restores the rows with their variants.
	before := env.rows(chat.ID)
	run()
	after := env.rows(chat.ID)
	if len(after) != len(before) {
		t.Fatalf("rows after empty run = %v, want %v", rowIDs(after), rowIDs(before))
	}
	for i := range before {
		if after[i].ID != before[i].ID || after[i].Revision != before[i].Revision {
			t.Fatalf("restored row %d = %+v, want %+v", i, after[i], before[i])
		}
	}
	assertVariants(t, after[1], 0, "m1", "m2")
}
