package usage

import (
	"context"
	"path/filepath"
	"testing"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/storage"
)

func TestLargestReplyCountsThinkingOfRecentReplies(t *testing.T) {
	ctx := context.Background()
	db, err := storage.Open(ctx, filepath.Join(t.TempDir(), "profile.db"), storage.Profile)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	l := New(db, nil, nil)
	at := int64(0)
	record := func(purpose string, completion, estimate int) {
		t.Helper()
		at++
		if err := l.record(ctx, provider.CallReport{
			Tag: provider.CallTag{Purpose: purpose}, StartedAt: at, EstCompletionToks: estimate,
			Reported: &api.Usage{CompletionTokens: completion, ReasoningTokens: completion / 2},
		}); err != nil {
			t.Fatal(err)
		}
	}
	want := func(size int) {
		t.Helper()
		var got int
		if err := db.Read(ctx, func(tx storage.Tx) (err error) {
			got, err = LargestReplyTx(ctx, tx)
			return err
		}); err != nil || got != size {
			t.Fatalf("largest reply = %d, %v, want %d", got, err, size)
		}
	}
	want(0)
	record("reply", 6000, 900)
	record("guided", 30000, 0)
	record("party", 0, 700)
	want(6000)
	for range recentReplies {
		record("reply", 500, 1200)
	}
	want(1200)
}
