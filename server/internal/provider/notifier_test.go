package provider_test

import (
	"context"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/provider"
)

func TestManagerNotifierPostCommit(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, nil)
	ctx := context.Background()

	var events []string
	reentered := 0
	env.m.SetNotifier(func(connectionID string) {
		events = append(events, connectionID)
		if connectionID != "" {
			// The callback runs after commit and outside the DB write lock, so a
			// provider read re-enters cleanly.
			reentered++
			_, _ = env.m.GetConnection(ctx, connectionID)
		}
	})

	apiRow, err := env.m.CreateAPI(ctx, validAPIInput())
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	conn, err := env.m.CreateConnection(ctx, validConnectionInput(apiRow.ID))
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	newModel := "gpt-4o-mini"
	updatedConn, err := env.m.UpdateConnection(ctx, conn.ID, conn.Revision, provider.ConnectionPatch{Model: &newModel})
	if err != nil {
		t.Fatalf("UpdateConnection: %v", err)
	}
	newBase := "https://api.example.test/v2/"
	updatedAPI, err := env.m.UpdateAPI(ctx, apiRow.ID, apiRow.Revision, provider.APIPatch{BaseURL: &newBase})
	if err != nil {
		t.Fatalf("UpdateAPI: %v", err)
	}
	if err := env.m.DeleteConnectionWithRevision(ctx, conn.ID, updatedConn.Revision); err != nil {
		t.Fatalf("DeleteConnectionWithRevision: %v", err)
	}
	if err := env.m.DeleteAPIWithRevision(ctx, apiRow.ID, updatedAPI.Revision); err != nil {
		t.Fatalf("DeleteAPIWithRevision: %v", err)
	}

	want := []string{"", conn.ID, conn.ID, "", conn.ID, ""}
	if len(events) != len(want) {
		t.Fatalf("events = %#v, want %#v", events, want)
	}
	for i := range want {
		if events[i] != want[i] {
			t.Fatalf("event[%d] = %q, want %q (all %#v)", i, events[i], want[i], events)
		}
	}
	if reentered != 3 {
		t.Fatalf("re-entered provider reads = %d, want 3", reentered)
	}

	// Failures never publish.
	before := len(events)
	if _, err := env.m.CreateConnection(ctx, provider.ConnectionInput{}); err == nil {
		t.Fatal("invalid CreateConnection succeeded")
	}
	if _, err := env.m.UpdateAPI(ctx, "missing", 1, provider.APIPatch{}); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing UpdateAPI err = %v, want not_found", err)
	}
	if err := env.m.DeleteConnection(ctx, "missing"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing DeleteConnection err = %v, want not_found", err)
	}
	if len(events) != before {
		t.Fatalf("failed writes published events: %#v", events[before:])
	}
}

func TestManagerNotifierSkipsFailedDeletes(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, nil)
	ctx := context.Background()
	conn := seedConnection(t, env)
	var events []string
	env.m.SetNotifier(func(connectionID string) { events = append(events, connectionID) })

	checker := &fakeConnectionChecker{referenced: true}
	env.m.ConnectionReferences = checker
	if err := env.m.DeleteConnection(ctx, conn.ID); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("referenced delete err = %v, want conflict", err)
	}
	if len(events) != 0 {
		t.Fatalf("failed delete published events: %#v", events)
	}

	env.m.ConnectionReferences = nil
	staleRevision := conn.Revision + 5
	if _, err := env.m.UpdateConnection(ctx, conn.ID, staleRevision, provider.ConnectionPatch{}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("stale update err = %v, want conflict", err)
	}
	if len(events) != 0 {
		t.Fatalf("conflicting update published events: %#v", events)
	}
}
