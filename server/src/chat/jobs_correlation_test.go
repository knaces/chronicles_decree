package chat

import (
	"context"
	"testing"

	"chronicles-decree/server/src/storage"
)

func TestStampJobCorrelation(t *testing.T) {
	var meta storage.TurnMeta
	stampJobCorrelation(context.Background(), &meta)
	if meta.JobID != "" {
		t.Fatalf("background context should not stamp a job: %q", meta.JobID)
	}

	ctx := context.WithValue(context.Background(), jobContextKey{}, &Job{ID: "job-1"})
	stampJobCorrelation(ctx, &meta)
	if meta.JobID != "job-1" {
		t.Fatalf("job id = %q, want job-1", meta.JobID)
	}

	// An explicit id wins (a draft that already names its producing job).
	meta.JobID = "pinned"
	stampJobCorrelation(ctx, &meta)
	if meta.JobID != "pinned" {
		t.Fatalf("explicit job id overwritten: %q", meta.JobID)
	}
}

func TestTurnMetaJobIDRoundTrip(t *testing.T) {
	meta := storage.TurnMeta{GroupID: "g1", Slot: "main", JobID: "job-9"}
	decoded := storage.DecodeTurnMeta(storage.EncodeTurnMeta(meta))
	if decoded.JobID != "job-9" {
		t.Fatalf("job id round trip = %q", decoded.JobID)
	}
}
