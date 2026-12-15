package storage_test

import (
	"context"
	"errors"
	"testing"

	"chronicles-decree/server/src/storage"
)

// TestUpdateUserTxAtomic pins the B-06 seam: the callback sees the stored row,
// a returned error leaves the row untouched, and a successful callback writes
// its result in the same transaction.
func TestUpdateUserTxAtomic(t *testing.T) {
	t.Parallel()
	m, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = m.Close() })
	ctx := context.Background()

	if err := m.UpdateUser(ctx, storage.UserRecord{
		ID: 1, Name: "Tester", Config: `{"ui":{"radius":6}}`,
	}, ""); err != nil {
		t.Fatalf("seed: %v", err)
	}

	// The callback reads the committed row.
	seen := ""
	if _, err := m.UpdateUserTx(ctx, "", func(rec storage.UserRecord) (storage.UserRecord, error) {
		seen = rec.Name + "|" + rec.Config
		return rec, nil
	}); err != nil {
		t.Fatalf("read tx: %v", err)
	}
	if seen != `Tester|{"ui":{"radius":6}}` {
		t.Fatalf("callback saw %q", seen)
	}

	// A callback error rolls the whole transaction back.
	sentinel := errors.New("reject")
	if _, err := m.UpdateUserTx(ctx, "", func(rec storage.UserRecord) (storage.UserRecord, error) {
		rec.Name = "Changed"
		return rec, sentinel
	}); !errors.Is(err, sentinel) {
		t.Fatalf("error tx = %v", err)
	}
	got, err := m.GetUser(ctx)
	if err != nil {
		t.Fatalf("GetUser: %v", err)
	}
	if got.Name != "Tester" {
		t.Fatalf("rolled-back write leaked: %+v", got)
	}

	// A successful callback writes its result.
	if _, err := m.UpdateUserTx(ctx, "", func(rec storage.UserRecord) (storage.UserRecord, error) {
		rec.Note = "updated"
		return rec, nil
	}); err != nil {
		t.Fatalf("write tx: %v", err)
	}
	got, err = m.GetUser(ctx)
	if err != nil {
		t.Fatalf("GetUser: %v", err)
	}
	if got.Note != "updated" || got.Config != `{"ui":{"radius":6}}` {
		t.Fatalf("write tx result = %+v", got)
	}
}
