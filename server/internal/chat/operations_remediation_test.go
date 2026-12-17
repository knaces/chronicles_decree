package chat

import (
	"context"
	"fmt"
	"testing"

	"chronicles-decree/server/internal/apperr"
)

func TestRegenerateTargetValidationRemediation(t *testing.T) {
	ctx := context.Background()

	t.Run("RegenerateParty rejects non-primary response rows", func(t *testing.T) {
		env := newChatEnv(t)
		fx := setupTurnChat(t, env)
		runner := &recordingRunner{}
		env.mgr.SetStageRunner(runner)
		// Party row p1 is a response row but not a primary reply.
		err := env.mgr.RegenerateParty(ctx, fx.chatID, fx.p1.ID, []StagePlan{{Stage: "party:1", Origin: "party", Meta: RowMeta{Phase: "party"}}})
		if !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("RegenerateParty party-row target err = %v, want validation", err)
		}
		if len(env.rows(fx.chatID)) != 6 || len(runner.requests()) != 0 {
			t.Fatalf("invalid party target mutated state: rows=%d reqs=%d", len(env.rows(fx.chatID)), len(runner.requests()))
		}
		// Universe row is also not a primary target.
		if err := env.mgr.RegenerateParty(ctx, fx.chatID, fx.uni1.ID, []StagePlan{{Stage: "party:group"}}); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("RegenerateParty universe-row target err = %v, want validation", err)
		}
	})

	t.Run("RegenerateParty rejects main stage plans", func(t *testing.T) {
		env := newChatEnv(t)
		fx := setupTurnChat(t, env)
		runner := &recordingRunner{}
		env.mgr.SetStageRunner(runner)
		err := env.mgr.RegenerateParty(ctx, fx.chatID, fx.a1.ID, []StagePlan{
			{Stage: "main", Role: "assistant", Meta: RowMeta{Phase: "reply"}},
		})
		if !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("RegenerateParty main-stage err = %v, want validation", err)
		}
		if len(env.rows(fx.chatID)) != 6 {
			t.Fatalf("invalid stage plan mutated rows: %v", rowIDs(env.rows(fx.chatID)))
		}
	})

	t.Run("R5 empty tail requires the primary stage", func(t *testing.T) {
		env := newChatEnv(t)
		chat := env.createChat(CreateInput{Name: "R5PartyOnly"})
		env.appendRow(chat.ID, RowInput{Role: "user", Text: "u"})
		runner := &recordingRunner{}
		env.mgr.SetStageRunner(runner)
		err := env.mgr.GenerateResponses(ctx, chat.ID, []StagePlan{{Stage: "party:group", Origin: "party", Meta: RowMeta{Phase: "party"}}})
		if !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("R5 party-only err = %v, want validation", err)
		}
		if len(env.rows(chat.ID)) != 1 || len(runner.requests()) != 0 {
			t.Fatalf("R5 party-only mutated state: rows=%v reqs=%d", rowIDs(env.rows(chat.ID)), len(runner.requests()))
		}
	})

	t.Run("R3 party slots anchor to moved primary row position", func(t *testing.T) {
		env := newChatEnv(t)
		chat := env.createChat(CreateInput{Name: "MovedAnchor"})
		u := env.appendRow(chat.ID, RowInput{Role: "user", Text: "u", Position: posPtr(0)})
		primary := env.appendRow(chat.ID, RowInput{
			Role: "assistant", Text: "primary", Meta: RowMeta{Phase: "reply"}, Position: posPtr(2500),
		})
		runner := &recordingRunner{}
		env.mgr.SetStageRunner(runner)
		if err := env.mgr.RegenerateParty(ctx, chat.ID, primary.ID, []StagePlan{{Stage: "party:group", Origin: "party", Meta: RowMeta{Phase: "party"}}}); err != nil {
			t.Fatalf("RegenerateParty moved primary: %v", err)
		}
		req := runner.requests()[0]
		if req.PrimaryPosition != primary.Position || req.BoundaryID != u.ID {
			t.Fatalf("R3 request = %+v, want PrimaryPosition %d boundary %s", req, primary.Position, u.ID)
		}
		if len(env.rows(chat.ID)) != 2 {
			t.Fatalf("R3 moved anchor rows = %v", rowIDs(env.rows(chat.ID)))
		}
	})
}

func TestAllRowsFullChatRead(t *testing.T) {
	ctx := context.Background()
	env := newChatEnv(t)
	chat := env.createChat(CreateInput{Name: "Long"})
	const n = 240
	for i := 0; i < n; i++ {
		role := "assistant"
		if i%2 == 0 {
			role = "user"
		}
		if _, err := env.mgr.AppendRow(ctx, chat.ID, RowInput{Role: role, Text: fmt.Sprintf("row %d", i)}); err != nil {
			t.Fatalf("AppendRow %d: %v", i, err)
		}
	}
	rows, err := env.mgr.AllRows(ctx, chat.ID)
	if err != nil {
		t.Fatalf("AllRows: %v", err)
	}
	if len(rows) != n {
		t.Fatalf("AllRows = %d, want %d", len(rows), n)
	}
	if rows[0].Position != 0 || rows[n-1].Position <= rows[n-2].Position {
		t.Fatalf("AllRows order/positions = first %d last %d", rows[0].Position, rows[n-1].Position)
	}
}
