package provider_test

import (
	"context"
	"errors"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/storage"
)

type fakeConnectionChecker struct {
	referenced bool
	err        error
	calls      int
	lastID     string
}

func (f *fakeConnectionChecker) ConnectionReferencedTx(_ context.Context, _ storage.Tx, connectionID string) (bool, error) {
	f.calls++
	f.lastID = connectionID
	return f.referenced, f.err
}

func seedConnection(t *testing.T, env *testEnv) provider.Connection {
	t.Helper()
	ctx := context.Background()
	apiRow, err := env.m.CreateAPI(ctx, validAPIInput())
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	conn, err := env.m.CreateConnection(ctx, validConnectionInput(apiRow.ID))
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	return conn
}

func TestDeleteConnectionReferenceGuard(t *testing.T) {
	t.Parallel()

	t.Run("referenced blocks delete", func(t *testing.T) {
		t.Parallel()
		env := newTestEnv(t, nil)
		ctx := context.Background()
		conn := seedConnection(t, env)
		checker := &fakeConnectionChecker{referenced: true}
		env.m.ConnectionReferences = checker
		err := env.m.DeleteConnection(ctx, conn.ID)
		if !apperr.Is(err, apperr.CodeConflict) {
			t.Fatalf("delete referenced conn err = %v, want conflict", err)
		}
		ae, _ := apperr.From(err)
		if ae.Message != "connection is referenced" {
			t.Fatalf("conflict message = %q", ae.Message)
		}
		if checker.calls != 1 || checker.lastID != conn.ID {
			t.Fatalf("checker calls = %d id = %q", checker.calls, checker.lastID)
		}
		if _, err := env.m.GetConnection(ctx, conn.ID); err != nil {
			t.Fatalf("referenced connection row missing: %v", err)
		}
	})

	t.Run("unreferenced deletes", func(t *testing.T) {
		t.Parallel()
		env := newTestEnv(t, nil)
		ctx := context.Background()
		conn := seedConnection(t, env)
		checker := &fakeConnectionChecker{referenced: false}
		env.m.ConnectionReferences = checker
		if err := env.m.DeleteConnectionWithRevision(ctx, conn.ID, conn.Revision); err != nil {
			t.Fatalf("DeleteConnectionWithRevision: %v", err)
		}
		if checker.calls != 1 || checker.lastID != conn.ID {
			t.Fatalf("checker calls = %d id = %q", checker.calls, checker.lastID)
		}
		if _, err := env.m.GetConnection(ctx, conn.ID); !apperr.Is(err, apperr.CodeNotFound) {
			t.Fatalf("deleted connection get err = %v, want not_found", err)
		}
	})

	t.Run("nil checker keeps unconditional delete", func(t *testing.T) {
		t.Parallel()
		env := newTestEnv(t, nil)
		ctx := context.Background()
		conn := seedConnection(t, env)
		if err := env.m.DeleteConnection(ctx, conn.ID); err != nil {
			t.Fatalf("DeleteConnection: %v", err)
		}
		if _, err := env.m.GetConnection(ctx, conn.ID); !apperr.Is(err, apperr.CodeNotFound) {
			t.Fatalf("deleted connection get err = %v, want not_found", err)
		}
	})

	t.Run("stale revision skips checker", func(t *testing.T) {
		t.Parallel()
		env := newTestEnv(t, nil)
		ctx := context.Background()
		conn := seedConnection(t, env)
		checker := &fakeConnectionChecker{referenced: true}
		env.m.ConnectionReferences = checker
		err := env.m.DeleteConnectionWithRevision(ctx, conn.ID, conn.Revision+3)
		if !apperr.Is(err, apperr.CodeConflict) {
			t.Fatalf("stale revision delete err = %v, want conflict", err)
		}
		ae, _ := apperr.From(err)
		current, ok := ae.Details["current"].(provider.Connection)
		if !ok || current.ID != conn.ID || current.Revision != conn.Revision {
			t.Fatalf("conflict current = %#v", ae.Details["current"])
		}
		if checker.calls != 0 {
			t.Fatalf("checker invoked %d times on stale revision", checker.calls)
		}
		if _, err := env.m.GetConnection(ctx, conn.ID); err != nil {
			t.Fatalf("connection row missing after stale delete: %v", err)
		}
	})

	t.Run("checker error propagates", func(t *testing.T) {
		t.Parallel()
		env := newTestEnv(t, nil)
		ctx := context.Background()
		conn := seedConnection(t, env)
		checker := &fakeConnectionChecker{err: errors.New("chat registry unavailable")}
		env.m.ConnectionReferences = checker
		err := env.m.DeleteConnection(ctx, conn.ID)
		if !apperr.Is(err, apperr.CodeInternal) {
			t.Fatalf("checker error delete err = %v, want internal", err)
		}
		if checker.calls != 1 || checker.lastID != conn.ID {
			t.Fatalf("checker calls = %d id = %q", checker.calls, checker.lastID)
		}
		if _, err := env.m.GetConnection(ctx, conn.ID); err != nil {
			t.Fatalf("connection row missing after checker error: %v", err)
		}
	})

	t.Run("checker apperr passes through", func(t *testing.T) {
		t.Parallel()
		env := newTestEnv(t, nil)
		ctx := context.Background()
		conn := seedConnection(t, env)
		checker := &fakeConnectionChecker{err: apperr.NotFound("chat missing")}
		env.m.ConnectionReferences = checker
		err := env.m.DeleteConnection(ctx, conn.ID)
		if !apperr.Is(err, apperr.CodeNotFound) {
			t.Fatalf("checker apperr delete err = %v, want not_found", err)
		}
		if _, err := env.m.GetConnection(ctx, conn.ID); err != nil {
			t.Fatalf("connection row missing after checker apperr: %v", err)
		}
	})
}
