package chat

import (
	"context"
	"errors"
	"testing"
	"time"

	"chronicles-decree/server/internal/storage"
)

func TestReentrantChatSessionBlocksUntilContextEnd(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	created := env.createChat(CreateInput{Name: "LockOrder"})
	env.appendRow(created.ID, RowInput{Role: "user", Text: "hello"})

	sess, err := env.store.Acquire(ctx, created.ID)
	if err != nil {
		t.Fatalf("Acquire: %v", err)
	}
	waitCtx, cancel := context.WithTimeout(ctx, 40*time.Millisecond)
	nested, err := env.store.Acquire(waitCtx, created.ID)
	cancel()
	if nested != nil {
		nested.Release()
		t.Fatal("reentrant Acquire returned a session while lock held")
	}
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("reentrant Acquire err = %v, want context.DeadlineExceeded", err)
	}
	sess.Release()

	// Normal acquire works after release.
	normal, err := env.store.Acquire(ctx, created.ID)
	if err != nil {
		t.Fatalf("normal Acquire after release: %v", err)
	}
	normal.Release()

	// A session-opening chat call inside ReadTx waits on the held lock and
	// returns the context error instead of deadlocking.
	reenterCtx, cancel2 := context.WithTimeout(ctx, 40*time.Millisecond)
	defer cancel2()
	err = env.mgr.ReadTx(ctx, created.ID, func(tx storage.Tx) error {
		var n int
		if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM chat_row`).Scan(&n); err != nil {
			return err
		}
		if n != 1 {
			t.Fatalf("tx rows = %d, want 1", n)
		}
		_, gerr := env.mgr.GetSettings(reenterCtx, created.ID)
		return gerr
	})
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("reentrant ReadTx/GetSettings err = %v, want context.DeadlineExceeded", err)
	}
	// Lock released by ReadTx: normal read and session-opening API work.
	if _, err := env.mgr.GetSettings(ctx, created.ID); err != nil {
		t.Fatalf("GetSettings after reentrant timeout: %v", err)
	}
	again, err := env.store.Acquire(ctx, created.ID)
	if err != nil {
		t.Fatalf("Acquire after reentrant timeout: %v", err)
	}
	again.Release()
}
