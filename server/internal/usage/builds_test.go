package usage

import (
	"encoding/json"
	"slices"
	"testing"

	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/scroll"
)

// ledgerCalls builds reply calls from steps given oldest first and returns them
// newest first, as the ledger reads them.
type step struct {
	op, job string
	reason  scroll.BuildReason // empty = append
	buildMs float64
	first   int64
	status  string
}

func ledgerCalls(steps ...step) []UsageCall {
	var out []UsageCall
	for i, s := range steps {
		if s.status == "" {
			s.status = provider.CallOK
		}
		out = append(out, UsageCall{
			CreatedAt: int64(100 + i), Purpose: "reply", Operation: s.op, JobID: s.job,
			Status: s.status, FirstTokenMs: s.first,
			Build: &scroll.PromptBuild{
				Rebuilt: s.reason != "", Reason: s.reason, BuildMs: s.buildMs, ContextSize: 32768,
			},
		})
	}
	slices.Reverse(out)
	return out
}

func TestSummarizeBuilds(t *testing.T) {
	const failed = provider.CallError
	calls := ledgerCalls(
		step{op: "send", job: "1", reason: scroll.BuildNew, buildMs: 10, first: 900},
		// Swipes and continues read the cached prompt; they are not turns.
		step{op: "regenerate", job: "2", buildMs: 1, first: 50},
		step{op: "continue", job: "3", buildMs: 1, first: 50},
		step{op: "send", job: "4", buildMs: 2, first: 300},
		// One rebuild with a retry: one turn, timed by the attempt that answered.
		step{op: "send", job: "5", reason: scroll.BuildRoom, buildMs: 20, status: failed},
		step{op: "send", job: "5", reason: scroll.BuildRoom, buildMs: 20, first: 1100},
		// A swipe that rebuilt makes its turn a rebuild.
		step{op: "send", job: "6", buildMs: 2, first: 300},
		step{op: "regenerate", job: "7", reason: scroll.BuildSettings, buildMs: 30, first: 1000},
		// A failed send and the message sent again are one turn.
		step{op: "send", job: "8", reason: scroll.BuildRoom, buildMs: 20, status: failed},
		step{op: "send", job: "9", buildMs: 2, first: 100},
		step{op: "send", job: "10", buildMs: 4, first: 500},
		// Not answered yet.
		step{op: "send", job: "11", buildMs: 99, status: failed},
	)
	// Other calls and records from before tracking are left out.
	calls = append(calls,
		UsageCall{Purpose: "reply", Operation: "send", JobID: "old", Status: provider.CallOK, FirstTokenMs: 5},
		UsageCall{Purpose: "party", JobID: "1", Status: provider.CallOK, Build: &scroll.PromptBuild{Rebuilt: true}})

	got := summarizeBuilds(calls)
	if got.Turns != 6 || got.Rebuilds != 4 || got.Appends != 2 || got.Since != 100 {
		t.Fatalf("counts = %+v", got)
	}
	// Rebuilds at turns 1, 3, 4, 5.
	if want := 4.0 / 3; got.TurnsBetween != want {
		t.Errorf("turns between = %v, want %v", got.TurnsBetween, want)
	}
	if want := []BuildReasonCount{{scroll.BuildRoom, 2}, {scroll.BuildNew, 1}, {scroll.BuildSettings, 1}}; !slices.Equal(got.Reasons, want) {
		t.Errorf("reasons = %+v", got.Reasons)
	}
	if want := (BuildTiming{BuildMs: 20, FirstTokenMs: 1000, FirstTokenTurns: 3}); got.RebuildTime != want {
		t.Errorf("rebuild time = %+v, want %+v", got.RebuildTime, want)
	}
	if want := (BuildTiming{BuildMs: 3, FirstTokenMs: 400, FirstTokenTurns: 2}); got.AppendTime != want {
		t.Errorf("append time = %+v, want %+v", got.AppendTime, want)
	}
	if got.Hint != nil {
		t.Errorf("hint = %+v", got.Hint)
	}
}

func TestSummarizeBuildsWithoutTrackedTurns(t *testing.T) {
	// A record written before tracking still reads.
	var old UsageCall
	if err := json.Unmarshal([]byte(`{"id":"x","purpose":"reply","operation":"send","status":"ok"}`), &old); err != nil {
		t.Fatal(err)
	}
	got := summarizeBuilds([]UsageCall{old})
	if got.Turns != 0 || got.Since != 0 || got.Reasons == nil || got.Hint != nil {
		t.Fatalf("summary = %+v", got)
	}
}
