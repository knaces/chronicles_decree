package chat

import (
	"context"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

func TestMaxHistoryPositionExport(t *testing.T) {
	const want int64 = (1 << 62) - PositionGap
	got := MaxHistoryPosition
	if got != want {
		t.Fatalf("MaxHistoryPosition = %d, want %d", got, want)
	}
	if got != maxPosition {
		t.Fatalf("MaxHistoryPosition = %d, want internal maxPosition %d", got, maxPosition)
	}
}

func TestRowPositionTx(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "row position"})
	row := env.appendRow(chat.ID, RowInput{Role: "user", Text: "hello", Position: posPtr(4000)})

	var got int64
	if err := env.mgr.ReadTx(ctx, chat.ID, func(tx storage.Tx) error {
		var err error
		got, err = env.mgr.RowPositionTx(ctx, tx, row.ID)
		return err
	}); err != nil {
		t.Fatalf("RowPositionTx: %v", err)
	}
	if got != 4000 {
		t.Fatalf("RowPositionTx = %d, want 4000", got)
	}

	for _, id := range []string{"missing", ""} {
		err := env.mgr.ReadTx(ctx, chat.ID, func(tx storage.Tx) error {
			_, rerr := env.mgr.RowPositionTx(ctx, tx, id)
			return rerr
		})
		if !apperr.Is(err, apperr.CodeNotFound) {
			t.Fatalf("RowPositionTx(%q) err = %v, want not_found", id, err)
		}
	}

	// A nil transaction rejects with an internal error instead of panicking.
	if _, err := env.mgr.RowPositionTx(ctx, nil, row.ID); !apperr.Is(err, apperr.CodeInternal) {
		t.Fatalf("RowPositionTx nil tx err = %v, want internal", err)
	}
}

func TestEnsureHistoryPositionFreeTx(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "position free"})
	first := env.appendRow(chat.ID, RowInput{Role: "user", Text: "first", Position: posPtr(1000)})
	second := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "second", Position: posPtr(2000)})
	env.mgr.RegisterPositionSource(fixedPositionSource{name: "chat_image", at: 5000, hit: true})

	check := func(position int64, ignoreRowID string, wantConflict func(*testing.T, error)) {
		t.Helper()
		err := env.mgr.ReadTx(ctx, chat.ID, func(tx storage.Tx) error {
			return env.mgr.EnsureHistoryPositionFreeTx(ctx, tx, position, ignoreRowID)
		})
		if wantConflict == nil {
			if err != nil {
				t.Fatalf("EnsureHistoryPositionFreeTx(%d, %q) = %v, want nil", position, ignoreRowID, err)
			}
			return
		}
		wantConflict(t, err)
	}

	check(3000, "", nil)
	check(5000, "", func(t *testing.T, err error) {
		if !apperr.Is(err, apperr.CodeConflict) {
			t.Fatalf("other source err = %v, want conflict", err)
		}
		ae, _ := apperr.From(err)
		if ae.Details["position"] != int64(5000) ||
			ae.Details[PositionConflictDetailSource] != "chat_image" {
			t.Fatalf("other source details = %#v", ae.Details)
		}
		if _, has := ae.Details["existing_row"]; has {
			t.Fatalf("other source collision carries existing_row: %#v", ae.Details)
		}
	})
	check(2000, "", func(t *testing.T, err error) {
		if !apperr.Is(err, apperr.CodeConflict) {
			t.Fatalf("row collision err = %v, want conflict", err)
		}
		ae, _ := apperr.From(err)
		if ae.Details["position"] != int64(2000) || ae.Details["existing_row"] != second.ID {
			t.Fatalf("row collision details = %#v", ae.Details)
		}
		if _, has := ae.Details[PositionConflictDetailSource]; has {
			t.Fatalf("row collision carries existing_source: %#v", ae.Details)
		}
	})
	// Ignoring the occupying row frees the position; ignoring another row keeps
	// the collision.
	check(1000, first.ID, nil)
	check(1000, second.ID, func(t *testing.T, err error) {
		ae, _ := apperr.From(err)
		if ae.Details["existing_row"] != first.ID {
			t.Fatalf("ignored-other details = %#v, want existing_row %s", ae.Details, first.ID)
		}
	})
	// Nil context is tolerated and nil transaction rejects.
	if err := env.mgr.ReadTx(ctx, chat.ID, func(tx storage.Tx) error {
		return env.mgr.EnsureHistoryPositionFreeTx(nil, tx, 3000, "")
	}); err != nil {
		t.Fatalf("nil ctx EnsureHistoryPositionFreeTx = %v", err)
	}
	if err := env.mgr.EnsureHistoryPositionFreeTx(ctx, nil, 3000, ""); !apperr.Is(err, apperr.CodeInternal) {
		t.Fatalf("nil tx EnsureHistoryPositionFreeTx = %v, want internal", err)
	}
}
