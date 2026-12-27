package usage

import (
	"context"
	"encoding/json"
	"path/filepath"
	"testing"
	"time"

	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/storage"
)

// Old requests and error texts go, counts and costs stay, and newer calls keep
// everything.
func TestDetailsExpireAndCountsStay(t *testing.T) {
	ctx := context.Background()
	db, err := storage.Open(ctx, filepath.Join(t.TempDir(), "profile.db"), storage.Profile)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
	ledger := New(db, nil, func() time.Time { return now })
	days := 10
	ledger.KeepDays = func(context.Context) (int, error) { return days, nil }
	record := func(age int) {
		cost := 0.5
		if err := ledger.record(ctx, provider.CallReport{
			Tag: provider.CallTag{Purpose: "guided", JobID: "j"}, StartedAt: now.AddDate(0, 0, -age).UnixMilli(),
			Status: provider.CallError, Error: "said something", EstPromptTokens: 7, EstCostUSD: &cost,
			Request: json.RawMessage(`{"a":1}`),
		}); err != nil {
			t.Fatal(err)
		}
	}
	record(9)
	record(5)
	days = 7
	calls, err := ledger.JobDetails(ctx, "", "j", 5)
	if err != nil || len(calls) != 2 {
		t.Fatalf("calls = %v, %v", calls, err)
	}
	fresh, old := calls[0], calls[1]
	if fresh.Call.DetailsExpired || fresh.Call.Error == "" || len(fresh.Request) == 0 {
		t.Errorf("fresh call = %+v", fresh)
	}
	if !old.Call.DetailsExpired || old.Call.Error != "" || len(old.Request) != 0 {
		t.Errorf("old call = %+v", old)
	}
	totals, err := ledger.Totals(ctx, "")
	if err != nil || totals.Calls != 2 || totals.Errors != 2 || totals.EstPromptTokens != 14 || totals.EstCostUSD != 1 {
		t.Errorf("totals = %+v, %v", totals, err)
	}
	last, err := ledger.LastFailure(ctx, "")
	if err != nil || len(last) != 1 || last[0].Call.ID != fresh.Call.ID {
		t.Errorf("last failure = %+v, %v", last, err)
	}
	if err := ledger.record(ctx, provider.CallReport{Tag: provider.CallTag{Purpose: "reply"}, StartedAt: now.UnixMilli(), Status: provider.CallOK}); err != nil {
		t.Fatal(err)
	}
	if last, err := ledger.LastFailure(ctx, ""); err != nil || len(last) != 0 {
		t.Errorf("a failure before a good call = %+v, %v", last, err)
	}
}
