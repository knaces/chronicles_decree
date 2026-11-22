package storage_test

import (
	"context"
	"errors"
	"testing"

	"chronicles-decree/server/src/storage"
)

// TestProfileDefaultsRoundTrip pins the profile prompt snapshot table.
func TestProfileDefaultsRoundTrip(t *testing.T) {
	t.Parallel()
	m, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = m.Close() })
	ctx := context.Background()

	if _, err := m.GetProfileDefaults(ctx); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("empty snapshot = %v, want ErrNotFound", err)
	}
	if err := m.PutProfileDefaults(ctx, storage.ProfileDefaultsRecord{
		Config: []byte(`{"party_prefix":"### {{self}}"}`), OriginVersion: "abc",
		ImportedAt: 1, UpdatedAt: 2,
	}); err != nil {
		t.Fatalf("Put: %v", err)
	}
	rec, err := m.GetProfileDefaults(ctx)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if string(rec.Config) != `{"party_prefix":"### {{self}}"}` ||
		rec.OriginVersion != "abc" || rec.ImportedAt != 1 || rec.UpdatedAt != 2 {
		t.Fatalf("record = %+v", rec)
	}
}
