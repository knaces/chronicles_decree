package chat

import (
	"context"
	"errors"
	"path/filepath"
	"reflect"
	"slices"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

type turnFixture struct {
	chatID string
	u1     Row
	a1     Row
	p1     Row
	uni1   Row
	u2     Row
	a2     Row
}

func setupTurnChat(t *testing.T, env *chatEnv) turnFixture {
	t.Helper()
	chat := env.createChat(CreateInput{Name: "Turns"})
	u1 := env.appendRow(chat.ID, RowInput{Role: "user", Text: "u1", Position: posPtr(0)})
	a1 := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "a1", Position: posPtr(1000), Meta: RowMeta{Phase: "reply"}})
	p1 := env.appendRow(chat.ID, RowInput{Role: "assistant", MemberID: "1", Text: "p1", Origin: "party", Meta: RowMeta{Phase: "party"}, Position: posPtr(2000)})
	uni1 := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "uni1", Origin: "universe", Meta: RowMeta{Phase: "universe"}, Position: posPtr(3000)})
	u2 := env.appendRow(chat.ID, RowInput{Role: "user", Text: "u2", Position: posPtr(4000)})
	a2 := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "a2", Position: posPtr(5000), Meta: RowMeta{Phase: "reply"}})
	return turnFixture{chatID: chat.ID, u1: u1, a1: a1, p1: p1, uni1: uni1, u2: u2, a2: a2}
}

func TestContinueSemantics(t *testing.T) {
	ctx := context.Background()

	t.Run("generate required cases", func(t *testing.T) {
		env := newChatEnv(t)
		runner := &recordingRunner{}
		env.mgr.SetStageRunner(runner)

		empty := env.createChat(CreateInput{Name: "Empty"})
		if err := env.mgr.Continue(ctx, empty.ID); !apperr.Is(err, apperr.CodeGenerateRequired) {
			t.Fatalf("empty chat continue err = %v", err)
		}
		uOnly := env.createChat(CreateInput{Name: "UserEnded"})
		env.appendRow(uOnly.ID, RowInput{Role: "user", Text: "u"})
		if err := env.mgr.Continue(ctx, uOnly.ID); !apperr.Is(err, apperr.CodeGenerateRequired) {
			t.Fatalf("user-ended continue err = %v", err)
		}
		env.addUniverse("u1", "Mira", UniverseScenario{Name: "night", Greetings: []string{"Hi"}})
		greet := env.createChat(CreateInput{Name: "Greet", UniverseID: "u1", Scenario: "night"})
		if err := env.mgr.Continue(ctx, greet.ID); !apperr.Is(err, apperr.CodeGenerateRequired) {
			t.Fatalf("greeting-only continue err = %v", err)
		}
		if len(runner.requests()) != 0 {
			t.Fatalf("generate_required invoked runner: %+v", runner.requests())
		}
		if len(env.rows(empty.ID)) != 0 || len(env.rows(uOnly.ID)) != 1 || len(env.rows(greet.ID)) != 1 {
			t.Fatal("generate_required mutated rows")
		}
	})

	t.Run("reply tail is extended as a new variant", func(t *testing.T) {
		env := newChatEnv(t)
		chat := env.createChat(CreateInput{Name: "Cont"})
		u := env.appendRow(chat.ID, RowInput{Role: "user", Text: "u", Position: posPtr(0)})
		a := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "She walks", Position: posPtr(1000), Meta: RowMeta{Phase: "reply", JobID: "j1"}})
		if err := env.mgr.Continue(ctx, chat.ID); !apperr.Is(err, apperr.CodeNotConfigured) {
			t.Fatalf("Continue without runner err = %v", err)
		}
		text := "home."
		runner := &recordingRunner{}
		runner.fn = func(ctx context.Context, req StageRunRequest) error {
			_, _, err := env.mgr.SettleStage(ctx, req.ChatID, "main", StageCommitInput{
				Text: text, Role: "assistant", Meta: RowMeta{Phase: "continue", JobID: "j2"}, ExtendRowID: req.ExtendRowID,
			})
			return err
		}
		env.mgr.SetStageRunner(runner)
		ch, unsub := env.subscribeChanges()
		defer unsub()

		if err := env.mgr.Continue(ctx, chat.ID); err != nil {
			t.Fatalf("Continue: %v", err)
		}
		req := runner.requests()[0]
		if req.Operation != "continue" || req.ExtendRowID != a.ID || req.KeepThroughRowID != a.ID ||
			req.TailRowID != a.ID || req.BoundaryID != u.ID || req.PrimaryPosition != 1000 || len(req.Stages) != 1 {
			t.Fatalf("continue request = %+v", req)
		}
		rows := env.rows(chat.ID)
		if len(rows) != 2 {
			t.Fatalf("rows after continue = %v", rowIDs(rows))
		}
		got := rows[1]
		if got.ID != a.ID || got.Position != 1000 || got.Text != "She walks home." || got.Meta.Phase != "reply" ||
			got.Meta.JobID != "j2" || got.VariantIndex != 1 ||
			!reflect.DeepEqual(got.Variants, []string{"She walks", "She walks home."}) {
			t.Fatalf("extended row = %+v", got)
		}
		changes := drainChanges(ch)
		if len(changes) != 1 || changes[0].Kind != scroll.ChangeEdited || changes[0].RefID != a.ID {
			t.Fatalf("continue changes = %+v", changes)
		}
		if len(env.mgr.Stages(chat.ID)) != 0 {
			t.Fatal("continue left a reservation")
		}

		// Continuing an earlier variant extends that one and keeps the others.
		if _, err := env.mgr.SelectVariant(ctx, chat.ID, a.ID, got.Revision, 0); err != nil {
			t.Fatal(err)
		}
		text = "\n\nLater."
		if err := env.mgr.Continue(ctx, chat.ID); err != nil {
			t.Fatal(err)
		}
		got = env.rows(chat.ID)[1]
		if !reflect.DeepEqual(got.Variants, []string{"She walks", "She walks home.", "She walks\n\nLater."}) || got.VariantIndex != 2 {
			t.Fatalf("second continue = %+v", got)
		}
	})

	t.Run("party tail gets a new row", func(t *testing.T) {
		env := newChatEnv(t)
		chat := env.createChat(CreateInput{Name: "PartyTail"})
		u := env.appendRow(chat.ID, RowInput{Role: "user", Text: "u", Position: posPtr(0)})
		env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "a", Position: posPtr(1000), Meta: RowMeta{Phase: "reply"}})
		p := env.appendRow(chat.ID, RowInput{Role: "assistant", MemberID: "1", Text: "p", Origin: "party", Position: posPtr(2000), Meta: RowMeta{Phase: "party"}})
		runner := &recordingRunner{}
		runner.fn = func(ctx context.Context, req StageRunRequest) error {
			_, _, err := env.mgr.SettleStage(ctx, req.ChatID, "main", StageCommitInput{
				Text: "continued text", Role: "assistant", Meta: RowMeta{Phase: "continue"}, ExtendRowID: req.ExtendRowID,
			})
			return err
		}
		env.mgr.SetStageRunner(runner)
		if err := env.mgr.Continue(ctx, chat.ID); err != nil {
			t.Fatal(err)
		}
		req := runner.requests()[0]
		if req.ExtendRowID != "" || req.TailRowID != p.ID || req.PrimaryPosition != 3000 {
			t.Fatalf("party tail request = %+v", req)
		}
		rows := env.rows(chat.ID)
		if len(rows) != 4 || rows[2].Text != "p" || rows[3].Text != "continued text" ||
			rows[3].Meta.Phase != "continue" || rows[3].Parent != u.ID || len(rows[3].Variants) != 0 {
			t.Fatalf("party tail rows = %+v", rows)
		}
	})

	t.Run("reserved overlay position avoids continue slot", func(t *testing.T) {
		env := newChatEnv(t)
		chat := env.createChat(CreateInput{Name: "Slot"})
		u := env.appendRow(chat.ID, RowInput{Role: "user", Text: "u", Position: posPtr(0)})
		a := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "a", Position: posPtr(1000), Origin: "universe", Meta: RowMeta{Phase: "universe"}})
		if _, err := env.mgr.ReserveStage(ctx, chat.ID, "blocker", 2000); err != nil {
			t.Fatal(err)
		}
		runner := &recordingRunner{}
		runner.fn = func(ctx context.Context, req StageRunRequest) error {
			_, _, err := env.mgr.SettleStage(ctx, req.ChatID, "main", StageCommitInput{
				Text: "after gap", Role: "assistant", Origin: "", Meta: RowMeta{Phase: "continue"},
			})
			return err
		}
		env.mgr.SetStageRunner(runner)
		if err := env.mgr.Continue(ctx, chat.ID); err != nil {
			t.Fatalf("Continue with reserved position: %v", err)
		}
		req := runner.requests()[0]
		if req.PrimaryPosition != 3000 {
			t.Fatalf("continue PrimaryPosition = %d, want 3000 (after reserved 2000)", req.PrimaryPosition)
		}
		row := env.rows(chat.ID)[2]
		if row.Position != 3000 || row.Parent != u.ID || row.TurnOrdinal != 0 || row.ID == a.ID {
			t.Fatalf("continue row with reservation = %+v", row)
		}
	})

	t.Run("runner error drops uncommitted reservation", func(t *testing.T) {
		env := newChatEnv(t)
		chat := env.createChat(CreateInput{Name: "Fail"})
		env.appendRow(chat.ID, RowInput{Role: "user", Text: "u", Position: posPtr(0)})
		env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "a", Position: posPtr(1000), Meta: RowMeta{Phase: "reply"}})
		runner := &recordingRunner{fn: func(ctx context.Context, req StageRunRequest) error {
			return errString("provider down")
		}}
		env.mgr.SetStageRunner(runner)
		if err := env.mgr.Continue(ctx, chat.ID); err == nil {
			t.Fatal("Continue with failing runner = nil, want error")
		}
		if _, ok := env.mgr.StageState(chat.ID, "main"); ok {
			t.Fatal("failed continue left reserved main stage")
		}
		if len(env.rows(chat.ID)) != 2 {
			t.Fatal("failed continue changed rows")
		}
		if _, err := env.mgr.ReserveStage(ctx, chat.ID, "main", 2000); err != nil {
			t.Fatalf("slot not released after failed continue: %v", err)
		}
	})
}

func TestJoinContinuation(t *testing.T) {
	for _, tc := range []struct{ text, next, want string }{
		{"She walks", "home. ", "She walks home."},
		{"She walks", ", then runs.", "She walks, then runs."},
		{"She walks.", "Then rain.", "She walks.\n\nThen rain."},
		{"She walks.", " Then rain.", "She walks. Then rain."},
		{"*waves*", "Hi", "*waves*\n\nHi"},
		{"She walks\n", "\nhome", "She walks\nhome"},
	} {
		if got := joinContinuation(tc.text, tc.next); got != tc.want {
			t.Errorf("join(%q, %q) = %q, want %q", tc.text, tc.next, got, tc.want)
		}
	}
}

func TestRegeneratePrimitives(t *testing.T) {
	ctx := context.Background()

	t.Run("runner required before deletion", func(t *testing.T) {
		env := newChatEnv(t)
		fx := setupTurnChat(t, env)
		if err := env.mgr.RegeneratePrimary(ctx, fx.chatID, fx.u1.ID); !apperr.Is(err, apperr.CodeNotConfigured) {
			t.Fatalf("Regenerate without runner err = %v", err)
		}
		if len(env.rows(fx.chatID)) != 6 {
			t.Fatal("not_configured regenerate deleted rows")
		}
	})

	t.Run("R2 regenerate primary from boundary", func(t *testing.T) {
		env := newChatEnv(t)
		fx := setupTurnChat(t, env)
		runner := &recordingRunner{}
		runner.fn = func(ctx context.Context, req StageRunRequest) error {
			_, _, err := env.mgr.SettleStage(ctx, req.ChatID, "main", StageCommitInput{
				Text: "r2 primary", Role: "assistant", Origin: "", Meta: RowMeta{Phase: "reply"},
			})
			return err
		}
		env.mgr.SetStageRunner(runner)
		ch, unsub := env.subscribeChanges()
		defer unsub()

		if err := env.mgr.RegeneratePrimary(ctx, fx.chatID, fx.u1.ID); err != nil {
			t.Fatalf("RegeneratePrimary: %v", err)
		}
		reqs := runner.requests()
		if len(reqs) != 1 {
			t.Fatalf("requests = %d", len(reqs))
		}
		req := reqs[0]
		if req.Operation != "regenerate" || req.KeepThroughRowID != fx.u1.ID || req.TailRowID != fx.u1.ID ||
			req.BoundaryID != fx.u1.ID || req.BoundaryPosition != 0 || req.PrimaryPosition != 1000 ||
			len(req.Stages) != 1 || req.Stages[0].Stage != "main" || req.Stages[0].Kind != "primary" {
			t.Fatalf("R2 request = %+v", req)
		}
		rows := env.rows(fx.chatID)
		if len(rows) != 2 || rows[0].ID != fx.u1.ID || rows[1].Text != "r2 primary" || rows[1].Position != 1000 {
			t.Fatalf("R2 rows = %+v", rows)
		}
		if rows[1].Parent != fx.u1.ID || rows[1].TurnOrdinal != 0 || rows[1].Meta.Phase != "reply" {
			t.Fatalf("R2 new row = %+v", rows[1])
		}
		changes := drainChanges(ch)
		if len(changes) != 2 {
			t.Fatalf("R2 changes = %+v", changes)
		}
		if changes[0].Kind != scroll.ChangeDeleted || changes[0].OldestTouched != fx.a1.ID || changes[0].RefID != fx.a1.ID {
			t.Fatalf("R2 delete change = %+v", changes[0])
		}
		if changes[1].Kind != scroll.ChangeAppended || changes[1].RefID != rows[1].ID {
			t.Fatalf("R2 append change = %+v", changes[1])
		}
	})

	t.Run("greeting boundaries are never regenerate targets", func(t *testing.T) {
		env := newChatEnv(t)
		env.addUniverse("u1", "Mira", UniverseScenario{Name: "night", Greetings: []string{"Hi"}})
		chat := env.createChat(CreateInput{Name: "Greet", UniverseID: "u1", Scenario: "night"})
		greeting := env.rows(chat.ID)[0]
		runner := &recordingRunner{}
		env.mgr.SetStageRunner(runner)
		if err := env.mgr.RegeneratePrimary(ctx, chat.ID, greeting.ID); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("RegeneratePrimary greeting err = %v", err)
		}
		if err := env.mgr.RegenerateTurn(ctx, chat.ID, greeting.ID, nil); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("RegenerateTurn greeting err = %v", err)
		}
		if err := env.mgr.RegenerateParty(ctx, chat.ID, greeting.ID, []StagePlan{{Stage: "party:group"}}); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("RegenerateParty greeting err = %v", err)
		}
		if len(env.rows(chat.ID)) != 1 || len(runner.requests()) != 0 {
			t.Fatal("greeting regenerate mutated state")
		}
	})

	t.Run("R2 target must be boundary", func(t *testing.T) {
		env := newChatEnv(t)
		fx := setupTurnChat(t, env)
		env.mgr.SetStageRunner(&recordingRunner{})
		if err := env.mgr.RegeneratePrimary(ctx, fx.chatID, fx.a1.ID); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("RegeneratePrimary non-boundary err = %v", err)
		}
		if len(env.rows(fx.chatID)) != 6 {
			t.Fatal("invalid target deleted rows")
		}
	})

	t.Run("R3 regenerate party block after primary", func(t *testing.T) {
		env := newChatEnv(t)
		fx := setupTurnChat(t, env)
		runner := &recordingRunner{}
		runner.fn = func(ctx context.Context, req StageRunRequest) error {
			partyPos := req.PrimaryPosition + PositionGap
			if _, err := env.mgr.ReserveStage(ctx, req.ChatID, "party:group", partyPos); err != nil {
				return err
			}
			_, _, err := env.mgr.SettleStage(ctx, req.ChatID, "party:group", StageCommitInput{
				Text: "party block", Role: "assistant", Author: "Member", MemberID: "1", Origin: "party", Meta: RowMeta{Phase: "party"},
			})
			return err
		}
		env.mgr.SetStageRunner(runner)
		ch, unsub := env.subscribeChanges()
		defer unsub()

		plans := []StagePlan{{Stage: "party:group", Kind: "party", Role: "assistant", MemberID: "1", Origin: "party", Meta: RowMeta{Phase: "party"}}}
		if err := env.mgr.RegenerateParty(ctx, fx.chatID, fx.a1.ID, plans); err != nil {
			t.Fatalf("RegenerateParty: %v", err)
		}
		req := runner.requests()[0]
		if req.Operation != "regenerate" || req.KeepThroughRowID != fx.a1.ID || req.TailRowID != fx.a1.ID ||
			req.BoundaryID != fx.u1.ID || req.BoundaryPosition != 0 || req.PrimaryPosition != 1000 || len(req.Stages) != 1 {
			t.Fatalf("R3 request = %+v", req)
		}
		rows := env.rows(fx.chatID)
		if len(rows) != 3 || rows[0].ID != fx.u1.ID || rows[1].ID != fx.a1.ID || rows[2].Text != "party block" {
			t.Fatalf("R3 rows = %+v", rows)
		}
		if rows[2].Position != 2000 || rows[2].Origin != "party" || rows[2].MemberID != "1" || rows[2].Meta.Phase != "party" {
			t.Fatalf("R3 party row = %+v", rows[2])
		}
		if rows[1].Revision != 1 || rows[1].Text != "a1" {
			t.Fatalf("R3 modified kept primary: %+v", rows[1])
		}
		changes := drainChanges(ch)
		if len(changes) != 2 || changes[0].Kind != scroll.ChangeDeleted || changes[0].OldestTouched != fx.p1.ID ||
			changes[1].Kind != scroll.ChangeAppended || changes[1].RefID != rows[2].ID {
			t.Fatalf("R3 changes = %+v", changes)
		}
		// Boundary/greeting targets and empty stages reject.
		if err := env.mgr.RegenerateParty(ctx, fx.chatID, fx.u1.ID, plans); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("R3 boundary target err = %v", err)
		}
		if err := env.mgr.RegenerateParty(ctx, fx.chatID, fx.a1.ID, nil); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("R3 empty stages err = %v", err)
		}
	})

	t.Run("R4 regenerate whole turn with multiple stages", func(t *testing.T) {
		env := newChatEnv(t)
		fx := setupTurnChat(t, env)
		runner := &recordingRunner{}
		runner.fn = func(ctx context.Context, req StageRunRequest) error {
			if _, _, err := env.mgr.SettleStage(ctx, req.ChatID, "main", StageCommitInput{
				Text: "r4 primary", Role: "assistant", Origin: "", Meta: RowMeta{Phase: "reply"},
			}); err != nil {
				return err
			}
			partyPos := req.PrimaryPosition + PositionGap
			if _, err := env.mgr.ReserveStage(ctx, req.ChatID, "party:group", partyPos); err != nil {
				return err
			}
			_, _, err := env.mgr.SettleStage(ctx, req.ChatID, "party:group", StageCommitInput{
				Text: "r4 party", Role: "assistant", Origin: "party", Meta: RowMeta{Phase: "party"},
			})
			return err
		}
		env.mgr.SetStageRunner(runner)
		plans := []StagePlan{
			{Stage: "main", Kind: "primary", Role: "assistant", Origin: "", Meta: RowMeta{Phase: "reply"}},
			{Stage: "party:group", Kind: "party", Role: "assistant", Origin: "party", Meta: RowMeta{Phase: "party"}},
		}
		if err := env.mgr.RegenerateTurn(ctx, fx.chatID, fx.u1.ID, plans); err != nil {
			t.Fatalf("RegenerateTurn: %v", err)
		}
		req := runner.requests()[0]
		if len(req.Stages) != 2 || req.Stages[1].Stage != "party:group" || req.PrimaryPosition != 1000 {
			t.Fatalf("R4 request = %+v", req)
		}
		rows := env.rows(fx.chatID)
		if len(rows) != 3 || rows[0].ID != fx.u1.ID || rows[1].Text != "r4 primary" || rows[2].Text != "r4 party" {
			t.Fatalf("R4 rows = %+v", rows)
		}
		if rows[1].Position != 1000 || rows[2].Position != 2000 {
			t.Fatalf("R4 positions = %d %d", rows[1].Position, rows[2].Position)
		}
	})

	t.Run("R5 generate responses for empty tail", func(t *testing.T) {
		env := newChatEnv(t)
		chat := env.createChat(CreateInput{Name: "EmptyTail"})
		u := env.appendRow(chat.ID, RowInput{Role: "user", Text: "u", Position: posPtr(0)})
		runner := &recordingRunner{}
		runner.fn = func(ctx context.Context, req StageRunRequest) error {
			_, _, err := env.mgr.SettleStage(ctx, req.ChatID, "main", StageCommitInput{
				Text: "r5 reply", Role: "assistant", Origin: "", Meta: RowMeta{Phase: "reply"},
			})
			return err
		}
		env.mgr.SetStageRunner(runner)
		ch, unsub := env.subscribeChanges()
		defer unsub()
		if err := env.mgr.GenerateResponses(ctx, chat.ID, nil); err != nil {
			t.Fatalf("GenerateResponses: %v", err)
		}
		req := runner.requests()[0]
		if req.Operation != "regenerate" || req.KeepThroughRowID != u.ID || req.BoundaryID != u.ID ||
			req.BoundaryPosition != 0 || req.PrimaryPosition != 1000 || req.TailRowID != u.ID || len(req.Stages) != 1 {
			t.Fatalf("R5 request = %+v", req)
		}
		rows := env.rows(chat.ID)
		if len(rows) != 2 || rows[1].Text != "r5 reply" || rows[1].Position != 1000 {
			t.Fatalf("R5 rows = %+v", rows)
		}
		changes := drainChanges(ch)
		if len(changes) != 1 || changes[0].Kind != scroll.ChangeAppended {
			t.Fatalf("R5 changes = %+v", changes)
		}
		// Non-empty tail rejects without deleting.
		before := len(env.rows(chat.ID))
		if err := env.mgr.GenerateResponses(ctx, chat.ID, nil); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("R5 non-empty tail err = %v", err)
		}
		if len(env.rows(chat.ID)) != before || len(runner.requests()) != 1 {
			t.Fatal("R5 non-empty tail mutated state")
		}
		// No boundary rejects.
		noBoundary := env.createChat(CreateInput{Name: "NoBoundary"})
		if err := env.mgr.GenerateResponses(ctx, noBoundary.ID, nil); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("R5 no boundary err = %v", err)
		}
	})

	t.Run("R6 delete response and candidate removal", func(t *testing.T) {
		env := newChatEnv(t)
		fx := setupTurnChat(t, env)
		env.mgr.SetStageRunner(&recordingRunner{})
		if err := env.mgr.DeleteResponse(ctx, fx.chatID, fx.a1.ID, 99); !apperr.Is(err, apperr.CodeConflict) {
			t.Fatalf("DeleteResponse stale err = %v", err)
		}
		if err := env.mgr.DeleteResponse(ctx, fx.chatID, fx.u1.ID, 1); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("DeleteResponse boundary err = %v", err)
		}
		ch, unsub := env.subscribeChanges()
		defer unsub()
		if err := env.mgr.DeleteResponse(ctx, fx.chatID, fx.p1.ID, 1); err != nil {
			t.Fatalf("DeleteResponse: %v", err)
		}
		changes := drainChanges(ch)
		if len(changes) != 1 || changes[0].Kind != scroll.ChangeDeleted || changes[0].OldestTouched != fx.p1.ID {
			t.Fatalf("R6 changes = %+v", changes)
		}
		rows := env.rows(fx.chatID)
		if len(rows) != 5 {
			t.Fatalf("rows after R6 delete = %v", rowIDs(rows))
		}
		for _, r := range rows {
			if r.ID == fx.p1.ID {
				t.Fatal("deleted response still present")
			}
		}
		if hits, _ := env.mgr.SearchChat(ctx, fx.chatID, "p1", 0); len(hits) != 0 {
			t.Fatalf("deleted response still indexed: %+v", hits)
		}
	})

	t.Run("live guard and owner bypass on regenerate", func(t *testing.T) {
		env := newChatEnv(t)
		fx := setupTurnChat(t, env)
		runner := &recordingRunner{}
		runner.fn = func(ctx context.Context, req StageRunRequest) error {
			_, _, err := env.mgr.SettleStage(ctx, req.ChatID, "main", StageCommitInput{
				Text: "owner regen", Role: "assistant", Origin: "", Meta: RowMeta{Phase: "reply"},
			})
			return err
		}
		env.mgr.SetStageRunner(runner)
		if err := env.mgr.BeginLiveAction(ctx, fx.chatID, LiveAction{ID: "act1", JobID: "job1", Kind: "regenerate"}); err != nil {
			t.Fatal(err)
		}
		if err := env.mgr.RegeneratePrimary(ctx, fx.chatID, fx.u1.ID); !apperr.Is(err, apperr.CodeConflict) {
			t.Fatalf("guard regenerate err = %v", err)
		}
		if len(env.rows(fx.chatID)) != 6 || len(runner.requests()) != 0 {
			t.Fatal("guarded regenerate mutated state")
		}
		owner := WithActionOwner(ctx, "act1")
		if err := env.mgr.RegeneratePrimary(owner, fx.chatID, fx.u1.ID); err != nil {
			t.Fatalf("owner RegeneratePrimary: %v", err)
		}
		if len(env.rows(fx.chatID)) != 2 || len(runner.requests()) != 1 {
			t.Fatalf("owner regenerate result rows=%d reqs=%d", len(env.rows(fx.chatID)), len(runner.requests()))
		}
		env.mgr.ReleaseLiveAction(fx.chatID, "act1")
	})

	t.Run("main reservation conflict fails before delete without destroying rows", func(t *testing.T) {
		env := newChatEnv(t)
		fx := setupTurnChat(t, env)
		runner := &recordingRunner{}
		env.mgr.SetStageRunner(runner)
		// A registered position source occupies boundary.Position+PositionGap
		// (the main slot after deletion), so main reservation conflicts before
		// the delete transaction: rows are not deleted.
		env.mgr.RegisterPositionSource(fixedPositionSource{name: "image", at: 1000, hit: true})
		ch, unsub := env.subscribeChanges()
		defer unsub()
		drainChanges(ch)
		err := env.mgr.RegeneratePrimary(ctx, fx.chatID, fx.u1.ID)
		if !apperr.Is(err, apperr.CodeConflict) {
			t.Fatalf("RegeneratePrimary reservation failure err = %v, want conflict", err)
		}
		ae, _ := apperr.From(err)
		if ae.Details[PositionConflictDetailSource] != "image" {
			t.Fatalf("reservation conflict details = %#v", ae.Details)
		}
		if rows := env.rows(fx.chatID); len(rows) != 6 {
			t.Fatalf("rows after failed reservation = %v, want all 6 rows intact", rowIDs(rows))
		}
		if changes := drainChanges(ch); len(changes) != 0 {
			t.Fatalf("changes after reservation failure = %+v, want none", changes)
		}
		if len(runner.requests()) != 0 {
			t.Fatal("reservation failure still invoked stage runner")
		}
		if _, ok := env.mgr.StageState(fx.chatID, "main"); ok {
			t.Fatal("failed main reservation left overlay stage")
		}
		// Session lock was released before returning/publishing.
		waitCtx, cancel := context.WithTimeout(ctx, time.Second)
		defer cancel()
		sess, aerr := env.store.Acquire(waitCtx, fx.chatID)
		if aerr != nil {
			t.Fatalf("session still held after reservation failure: %v", aerr)
		}
		sess.Release()
	})

	t.Run("runner error drops all uncommitted planned stages and keeps committed", func(t *testing.T) {
		env := newChatEnv(t)
		fx := setupTurnChat(t, env)
		var committedID string
		runner := &recordingRunner{fn: func(ctx context.Context, req StageRunRequest) error {
			row, _, err := env.mgr.SettleStage(ctx, req.ChatID, "main", StageCommitInput{
				Text: "committed primary", Role: "assistant", Meta: RowMeta{Phase: "reply"},
			})
			if err != nil {
				return err
			}
			committedID = row.ID
			if _, err := env.mgr.ReserveStage(ctx, req.ChatID, "party:group", req.PrimaryPosition+PositionGap); err != nil {
				return err
			}
			return errString("party stage failed")
		}}
		env.mgr.SetStageRunner(runner)
		plans := []StagePlan{
			{Stage: "main", Kind: "primary", Role: "assistant", Meta: RowMeta{Phase: "reply"}},
			{Stage: "party:group", Kind: "party", Role: "assistant", Origin: "party", Meta: RowMeta{Phase: "party"}},
		}
		if err := env.mgr.RegenerateTurn(ctx, fx.chatID, fx.u1.ID, plans); err == nil {
			t.Fatal("RegenerateTurn with failing runner = nil, want error")
		}
		if committedID == "" {
			t.Fatal("runner did not commit primary row")
		}
		if _, ok := env.mgr.StageState(fx.chatID, "party:group"); ok {
			t.Fatal("runner error left uncommitted party stage")
		}
		rows := env.rows(fx.chatID)
		if len(rows) != 2 || rows[0].ID != fx.u1.ID || rows[1].ID != committedID {
			t.Fatalf("rows after runner error = %v, want boundary + committed primary", rowIDs(rows))
		}
		if got := env.chatRowInDB(fx.chatID, committedID); got.Text != "committed primary" {
			t.Fatalf("committed row lost or changed: %+v", got)
		}
	})
}

func TestBeginSendSemantics(t *testing.T) {
	ctx := context.Background()

	t.Run("validates text and writes nothing", func(t *testing.T) {
		env := newChatEnv(t)
		chat := env.createChat(CreateInput{Name: "SendValidate"})
		runner := &recordingRunner{}
		env.mgr.SetStageRunner(runner)
		for _, text := range []string{"", "   ", "\n\t"} {
			if _, err := env.mgr.BeginSend(ctx, chat.ID, text); !apperr.Is(err, apperr.CodeValidation) {
				t.Fatalf("BeginSend(%q) err = %v, want validation", text, err)
			}
		}
		if len(env.rows(chat.ID)) != 0 || len(env.mgr.Stages(chat.ID)) != 0 || len(runner.requests()) != 0 {
			t.Fatal("invalid BeginSend mutated state")
		}
	})

	t.Run("success appends user boundary and reserves main", func(t *testing.T) {
		env := newChatEnv(t)
		chat := env.createChat(CreateInput{Name: "Send"})
		runner := &recordingRunner{}
		env.mgr.SetStageRunner(runner)
		ch, unsub := env.subscribeChanges()
		defer unsub()

		env.clock.Advance(time.Millisecond)
		start, err := env.mgr.BeginSend(ctx, chat.ID, "  hello world  ")
		if err != nil {
			t.Fatalf("BeginSend: %v", err)
		}
		b := start.Boundary
		if b.ID == "" || b.Position != 0 || b.Role != "user" || b.Text != "  hello world  " ||
			b.Origin != "" || !reflect.DeepEqual(b.Meta, RowMeta{}) || b.Author != "" || b.MemberID != "" ||
			b.Parent != "" || b.TurnOrdinal != 0 || b.CreatedAt != env.nowMs() || b.UpdatedAt != env.nowMs() || b.Revision != 1 {
			t.Fatalf("boundary row = %+v", b)
		}
		req := start.Request
		if req.ChatID != chat.ID || req.Operation != "send" || req.KeepThroughRowID != "" ||
			req.BoundaryID != b.ID || req.BoundaryPosition != 0 || req.PrimaryPosition != 1000 ||
			req.TailRowID != "" || len(req.Stages) != 1 {
			t.Fatalf("send request = %+v", req)
		}
		plan := req.Stages[0]
		if plan.Stage != "main" || plan.Kind != "primary" || plan.Role != "assistant" ||
			plan.Origin != "" || plan.Author != "" || plan.MemberID != "" || plan.Meta.Phase != "reply" {
			t.Fatalf("send plan = %+v", plan)
		}
		rows := env.rows(chat.ID)
		if len(rows) != 1 || rows[0].ID != b.ID || rows[0].Text != b.Text || rows[0].Position != 0 {
			t.Fatalf("rows after BeginSend = %+v", rows)
		}
		stage, ok := env.mgr.StageState(chat.ID, "main")
		if !ok || stage.Position != 1000 {
			t.Fatalf("reserved main stage = %+v ok=%v", stage, ok)
		}
		if len(runner.requests()) != 0 {
			t.Fatal("BeginSend invoked the stage runner")
		}
		changes := drainChanges(ch)
		if len(changes) != 1 || changes[0].Kind != scroll.ChangeAppended ||
			changes[0].ChatID != chat.ID || changes[0].RefID != b.ID {
			t.Fatalf("BeginSend changes = %+v", changes)
		}
		if hits, _ := env.mgr.SearchChat(ctx, chat.ID, "hello", 0); len(hits) != 1 || hits[0].Row.ID != b.ID {
			t.Fatalf("BeginSend FTS hits = %+v", hits)
		}
		committed, ok, err := env.mgr.SettleStage(ctx, chat.ID, "main", StageCommitInput{
			Text: "reply text", Role: "assistant", Meta: RowMeta{Phase: "reply"},
		})
		if err != nil || !ok || committed.Position != 1000 || committed.Parent != b.ID || committed.TurnOrdinal != 0 {
			t.Fatalf("commit reserved main = %+v ok=%v err=%v", committed, ok, err)
		}
	})

	t.Run("allocates after existing rows and stage reservations", func(t *testing.T) {
		env := newChatEnv(t)
		chat := env.createChat(CreateInput{Name: "SendAlloc"})
		env.appendRow(chat.ID, RowInput{Role: "user", Text: "u", Position: posPtr(0)})
		env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "a", Position: posPtr(1000), Meta: RowMeta{Phase: "reply"}})
		if _, err := env.mgr.ReserveStage(ctx, chat.ID, "blocker", 2000); err != nil {
			t.Fatal(err)
		}
		start, err := env.mgr.BeginSend(ctx, chat.ID, "next")
		if err != nil {
			t.Fatalf("BeginSend: %v", err)
		}
		if start.Boundary.Position != 3000 || start.Boundary.Parent != "" || start.Boundary.TurnOrdinal != 1 ||
			start.Request.BoundaryPosition != 3000 || start.Request.PrimaryPosition != 4000 {
			t.Fatalf("BeginSend with reservation = %+v", start)
		}
		blocker, ok := env.mgr.StageState(chat.ID, "blocker")
		if !ok || blocker.Position != 2000 {
			t.Fatalf("blocker stage = %+v ok=%v", blocker, ok)
		}
		main, ok := env.mgr.StageState(chat.ID, "main")
		if !ok || main.Position != 4000 {
			t.Fatalf("main stage = %+v ok=%v", main, ok)
		}

		// A second send respects rows and the prior main reservation, and
		// re-reserving main replaces its slot.
		second, err := env.mgr.BeginSend(ctx, chat.ID, "again")
		if err != nil {
			t.Fatalf("second BeginSend: %v", err)
		}
		if second.Boundary.Position != 5000 || second.Boundary.TurnOrdinal != 2 ||
			second.Request.PrimaryPosition != 6000 {
			t.Fatalf("second BeginSend = %+v", second)
		}
		if mainAgain, ok := env.mgr.StageState(chat.ID, "main"); !ok || mainAgain.Position != 6000 {
			t.Fatalf("re-reserved main = %+v ok=%v", mainAgain, ok)
		}
		if blockerAgain, ok := env.mgr.StageState(chat.ID, "blocker"); !ok || blockerAgain.Position != 2000 {
			t.Fatalf("blocker after second send = %+v ok=%v", blockerAgain, ok)
		}
	})

	t.Run("allocates after registered position source maxima", func(t *testing.T) {
		env := newChatEnv(t)
		chat := env.createChat(CreateInput{Name: "SendSource"})
		env.mgr.RegisterPositionSource(fixedPositionSource{name: "image", max: 5000, exists: true})
		start, err := env.mgr.BeginSend(ctx, chat.ID, "source aware")
		if err != nil {
			t.Fatalf("BeginSend: %v", err)
		}
		if start.Boundary.Position != 6000 || start.Request.PrimaryPosition != 7000 {
			t.Fatalf("BeginSend with source max = %+v", start)
		}
	})

	t.Run("primary source conflict writes nothing and preserves overlay", func(t *testing.T) {
		env := newChatEnv(t)
		chat := env.createChat(CreateInput{Name: "SendConflict"})
		// Max reports no existence so allocation yields boundary 1500 after the
		// 500 overlay reservation; the source occupies the resulting primary.
		env.mgr.RegisterPositionSource(fixedPositionSource{name: "image", at: 2500, hit: true})
		if _, err := env.mgr.ReserveStage(ctx, chat.ID, "other", 500); err != nil {
			t.Fatal(err)
		}
		ch, unsub := env.subscribeChanges()
		defer unsub()
		_, err := env.mgr.BeginSend(ctx, chat.ID, "conflict")
		ae := mustAppErr(t, err, apperr.CodeConflict)
		if ae.Message != "stage position unavailable" ||
			ae.Details["position"] != int64(2500) ||
			ae.Details[PositionConflictDetailSource] != "image" {
			t.Fatalf("source conflict details = %+v", ae)
		}
		if _, has := ae.Details["existing_row"]; has {
			t.Fatalf("source conflict carries existing_row: %#v", ae.Details)
		}
		if rows := env.rows(chat.ID); len(rows) != 0 {
			t.Fatalf("conflict committed rows: %v", rowIDs(rows))
		}
		if _, ok := env.mgr.StageState(chat.ID, "main"); ok {
			t.Fatal("conflict left main reservation")
		}
		other, ok := env.mgr.StageState(chat.ID, "other")
		if !ok || other.Position != 500 {
			t.Fatalf("pre-existing overlay changed on conflict: %+v ok=%v", other, ok)
		}
		if changes := drainChanges(ch); len(changes) != 0 {
			t.Fatalf("conflict published %+v", changes)
		}
	})

	t.Run("closed manager returns busy and writes nothing", func(t *testing.T) {
		env := newChatEnv(t)
		chat := env.createChat(CreateInput{Name: "SendClosed"})
		if err := env.mgr.Close(); err != nil {
			t.Fatalf("Close: %v", err)
		}
		if _, err := env.mgr.BeginSend(ctx, chat.ID, "closed"); !apperr.Is(err, apperr.CodeBusy) {
			t.Fatalf("closed BeginSend err = %v, want busy", err)
		}
		sess, err := env.store.Acquire(ctx, chat.ID)
		if err != nil {
			t.Fatalf("Acquire: %v", err)
		}
		defer sess.Release()
		var count int
		if err := sess.DB.Read(ctx, func(tx storage.Tx) error {
			return tx.QueryRow(ctx, `SELECT COUNT(*) FROM chat_row`).Scan(&count)
		}); err != nil {
			t.Fatalf("count rows: %v", err)
		}
		if count != 0 {
			t.Fatalf("closed BeginSend wrote %d rows, want 0", count)
		}
	})

	t.Run("live action guard and owner bypass", func(t *testing.T) {
		env := newChatEnv(t)
		chat := env.createChat(CreateInput{Name: "SendLive"})
		if err := env.mgr.BeginLiveAction(ctx, chat.ID, LiveAction{ID: "act1", JobID: "job1", Kind: "reply"}); err != nil {
			t.Fatal(err)
		}
		_, err := env.mgr.BeginSend(ctx, chat.ID, "blocked")
		ae := mustAppErr(t, err, apperr.CodeConflict)
		if ae.Details["action_id"] != "act1" || ae.Details["job_id"] != "job1" || ae.Details["kind"] != "reply" {
			t.Fatalf("live conflict details = %#v", ae.Details)
		}
		if len(env.rows(chat.ID)) != 0 {
			t.Fatal("guarded BeginSend wrote a row")
		}
		start, err := env.mgr.BeginSend(WithActionOwner(ctx, "act1"), chat.ID, "allowed")
		if err != nil {
			t.Fatalf("owner BeginSend: %v", err)
		}
		if start.Boundary.Text != "allowed" || start.Request.PrimaryPosition != 1000 {
			t.Fatalf("owner BeginSend = %+v", start)
		}
		env.mgr.ReleaseLiveAction(chat.ID, "act1")
	})
}

func TestStagePositionConflictDetailShapes(t *testing.T) {
	ctx := context.Background()
	rowErr := stagePositionConflict(1500, chatRowSourceName, "row-1")
	rowAE := mustAppErr(t, rowErr, apperr.CodeConflict)
	if rowAE.Message != "stage position unavailable" ||
		rowAE.Details["position"] != int64(1500) || rowAE.Details["existing_row"] != "row-1" {
		t.Fatalf("chat row conflict = %+v", rowAE)
	}
	if _, has := rowAE.Details[PositionConflictDetailSource]; has {
		t.Fatalf("chat row conflict carries %s: %#v", PositionConflictDetailSource, rowAE.Details)
	}

	env := newChatEnv(t)
	chat := env.createChat(CreateInput{Name: "OverlayConflict"})
	if _, err := env.mgr.ReserveStage(ctx, chat.ID, "main", 1500); err != nil {
		t.Fatal(err)
	}
	_, _, err := env.mgr.reserveStageSlot(chat.ID, "other", 1500)
	reserved := mustAppErr(t, err, apperr.CodeConflict)
	if reserved.Message != "stage position already reserved" ||
		reserved.Details["position"] != int64(1500) || reserved.Details["stage"] != "main" {
		t.Fatalf("overlay conflict = %+v", reserved)
	}

	snap, restore, err := env.mgr.reserveStageSlot(chat.ID, "main", 2500)
	if err != nil || snap.Stage != "main" || snap.Position != 2500 {
		t.Fatalf("same-name re-reserve = %+v, %v", snap, err)
	}
	restore()
	if st, ok := env.mgr.StageState(chat.ID, "main"); !ok || st.Position != 1500 {
		t.Fatalf("restore did not revert prior main reservation: %+v ok=%v", st, ok)
	}
	_, restoreNew, err := env.mgr.reserveStageSlot(chat.ID, "fresh", 3000)
	if err != nil {
		t.Fatalf("fresh reserve: %v", err)
	}
	restoreNew()
	if _, ok := env.mgr.StageState(chat.ID, "fresh"); ok {
		t.Fatal("restore left fresh reservation")
	}
}

// crash abandons every in-memory owner and reopens the chat files, as a new
// process does.
func (e *chatEnv) crash() {
	e.t.Helper()
	if err := e.store.Close(); err != nil {
		e.t.Fatalf("close store: %v", err)
	}
	hooks := e.mgr.hooks
	e.store = NewStore(filepath.Join(e.dir, "chats"), StoreOptions{IdleTTL: time.Hour, Clock: e.clock.Now})
	e.mgr = NewManager(e.profile, e.store, e.bus, e.clock.Now, Options{Hooks: hooks})
}

func (e *chatEnv) replacedRowCount(chatID string) int {
	e.t.Helper()
	var n int
	if err := e.mgr.ReadTx(context.Background(), chatID, func(tx storage.Tx) error {
		return tx.QueryRow(context.Background(), `SELECT COUNT(*) FROM replaced_row`).Scan(&n)
	}); err != nil {
		e.t.Fatalf("count replaced rows: %v", err)
	}
	return n
}

// The line about a new name does not go with the reply it stands after.
func TestRegenerateKeepsRenames(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	id := env.createChat(CreateInput{Name: "Names"}).ID
	line := []Rename{{MemberID: "1", From: "Guard", To: "Tomas"}}
	user := env.appendRow(id, RowInput{Role: "user", Text: "Who are you?"})
	env.appendRow(id, RowInput{Role: "assistant", Text: "Tomas.", Meta: RowMeta{Phase: "reply", Renames: line}})
	env.mgr.SetStageRunner(&recordingRunner{fn: func(ctx context.Context, req StageRunRequest) error {
		_, _, err := env.mgr.SettleStage(ctx, req.ChatID, "main", StageCommitInput{Text: "Again.", Meta: RowMeta{Phase: "reply"}})
		return err
	}})
	if err := env.mgr.RegeneratePrimary(ctx, id, user.ID); err != nil {
		t.Fatal(err)
	}
	rows := env.rows(id)
	if len(rows) != 2 || !slices.Equal(rows[0].Meta.Renames, line) || len(rows[1].Meta.Renames) != 0 {
		t.Fatalf("rows = %+v", rows)
	}
}

func TestRegenerateSurvivesProcessExit(t *testing.T) {
	for _, tc := range []struct {
		name          string
		commit, asked bool
	}{
		{"before a commit restores", false, false},
		{"after a commit discards", true, false},
		{"an asked reply that stayed does not count as a commit", false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			env := newChatEnv(t)
			ctx := context.Background()
			chat := env.createChat(CreateInput{Name: "Crash"})
			user := env.appendRow(chat.ID, RowInput{Role: "user", Text: "u", Position: posPtr(0)})
			reply := env.commitVariants(chat.ID, 1000, "alpha", "beta")
			env.seedRowCompression(chat.ID, reply.ID, "sum", "comp", "model", 0)
			kept := 1
			if tc.asked {
				kept = 2
				env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "asked", Origin: "party", MemberID: "bob", Meta: RowMeta{Phase: "party", Asked: true}})
			}
			env.appendRow(chat.ID, RowInput{Role: "user", Text: "u2"})
			env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "later", Meta: RowMeta{Phase: "reply"}})
			before := env.rows(chat.ID)

			running, exit := make(chan struct{}), make(chan struct{})
			old := env.mgr
			old.SetStageRunner(&recordingRunner{fn: func(ctx context.Context, req StageRunRequest) error {
				if tc.commit {
					if _, _, err := old.SettleStage(ctx, chat.ID, "main", StageCommitInput{
						Text: "gamma", Meta: RowMeta{Phase: "reply"}, PriorVariants: req.PriorVariants,
					}); err != nil {
						t.Errorf("SettleStage: %v", err)
					}
				}
				close(running)
				<-exit
				return errors.New("process exited")
			}})
			done := make(chan struct{})
			go func() {
				defer close(done)
				_ = old.RegenerateTurn(ctx, chat.ID, user.ID, nil)
			}()
			<-running
			// An idle close and reopen while the run is live restores nothing.
			env.clock.Advance(2 * time.Hour)
			env.createChat(CreateInput{Name: "Sweeps idle handles"})
			live := env.rows(chat.ID)
			if got := env.replacedRowCount(chat.ID); got != 3 {
				t.Errorf("journaled rows while running = %d, want 3", got)
			}

			env.crash()
			after := env.rows(chat.ID)
			if got := env.replacedRowCount(chat.ID); got != 0 {
				t.Errorf("journaled rows after reopen = %d, want 0", got)
			}
			// The old store is closed, so the abandoned run cannot settle.
			close(exit)
			<-done

			if tc.commit {
				if len(live) != 2 || len(after) != 2 {
					t.Fatalf("rows = %v live, %v after", rowIDs(live), rowIDs(after))
				}
				assertVariants(t, after[1], 2, "alpha", "beta", "gamma")
				return
			}
			if len(live) != kept {
				t.Fatalf("rows while running = %v", rowIDs(live))
			}
			if !reflect.DeepEqual(after, before) {
				t.Fatalf("rows after reopen = %+v, want %+v", after, before)
			}
			if stored := env.chatRowInDB(chat.ID, reply.ID); stored.Summary != "sum" || stored.CompressedText != "comp" {
				t.Fatalf("restored compression = %+v", stored)
			}
			if hits, err := env.mgr.SearchChat(ctx, chat.ID, "beta", 0); err != nil || len(hits) != 1 {
				t.Fatalf("search restored text = %d, %v", len(hits), err)
			}
		})
	}
}
