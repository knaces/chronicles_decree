package chat

import (
	"context"
	"errors"
	"os"
	"reflect"
	"sort"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
)

func TestStoredCompressionTurnsListsCompressedAndLeased(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	created := env.createChat(CreateInput{Name: "Stored"})
	env.appendRow(created.ID, RowInput{Role: "user", Text: "clean row"})
	compressed := env.appendRow(created.ID, RowInput{Role: "assistant", Text: "compressed row", Meta: RowMeta{Phase: "reply"}})
	leaseOnly := env.appendRow(created.ID, RowInput{Role: "assistant", Text: "lease-only row", Meta: RowMeta{Phase: "reply"}})
	both := env.appendRow(created.ID, RowInput{Role: "assistant", Text: "both row", Meta: RowMeta{Phase: "reply"}})

	env.seedRowCompression(created.ID, compressed.ID, "", "compressed body", "model-x", 0)
	if _, err := env.mgr.AcquireCompressionLease(ctx, created.ID, leaseOnly.ID, "browser", 60000); err != nil {
		t.Fatalf("AcquireCompressionLease lease-only: %v", err)
	}
	env.seedRowCompression(created.ID, both.ID, "", "both body", "model-y", env.nowMs()+60000)

	expected := []string{compressed.ID, leaseOnly.ID, both.ID}
	sort.Strings(expected)

	got, err := env.mgr.StoredCompressionTurns(ctx, created.ID)
	if err != nil {
		t.Fatalf("StoredCompressionTurns: %v", err)
	}
	if !reflect.DeepEqual(got, expected) {
		t.Fatalf("StoredCompressionTurns = %v, want %v", got, expected)
	}
	again, err := env.mgr.StoredCompressionTurns(ctx, created.ID)
	if err != nil || !reflect.DeepEqual(again, expected) {
		t.Fatalf("StoredCompressionTurns repeat = %v, %v; want %v", again, err, expected)
	}

	// Missing chat returns typed NotFound without creating files.
	if _, err := env.mgr.StoredCompressionTurns(ctx, "missing-chat"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("StoredCompressionTurns missing chat err = %v, want not_found", err)
	}
	ghost := env.createChat(CreateInput{Name: "Ghost"})
	ghostPath, err := env.store.Path(ghost.ID)
	if err != nil {
		t.Fatalf("store.Path ghost: %v", err)
	}
	if err := env.store.Delete(ctx, ghost.ID); err != nil {
		t.Fatalf("store.Delete ghost: %v", err)
	}
	filesBefore := len(env.chatFiles())
	if _, err := env.mgr.StoredCompressionTurns(ctx, ghost.ID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("StoredCompressionTurns missing file err = %v, want not_found", err)
	}
	if _, err := os.Stat(ghostPath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("ghost chat file exists/recreated: %v", err)
	}
	if len(env.chatFiles()) != filesBefore {
		t.Fatal("StoredCompressionTurns recreated chat files")
	}

	// Held session lock blocks the wrapper until the context ends.
	held, err := env.store.Acquire(ctx, created.ID)
	if err != nil {
		t.Fatalf("Acquire held: %v", err)
	}
	waitCtx, cancel := context.WithTimeout(ctx, 40*time.Millisecond)
	_, lockErr := env.mgr.StoredCompressionTurns(waitCtx, created.ID)
	cancel()
	held.Release()
	if !errors.Is(lockErr, context.DeadlineExceeded) {
		t.Fatalf("StoredCompressionTurns while session held err = %v, want deadline", lockErr)
	}
	after, err := env.mgr.StoredCompressionTurns(ctx, created.ID)
	if err != nil || !reflect.DeepEqual(after, expected) {
		t.Fatalf("StoredCompressionTurns after release = %v, %v; want %v", after, err, expected)
	}
}
