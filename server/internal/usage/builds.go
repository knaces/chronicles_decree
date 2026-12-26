package usage

import (
	"context"
	"slices"
	"strings"

	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/scroll"
)

// hintCalls bounds the reply calls read for the rebuild hint: its longest
// window of turns with room for retries and swipes.
const hintCalls = 200

// PromptBuilds counts a chat's turns by how their prompt came about. A turn is
// one message sent with everything that answered it: retries, swipes, and
// continues belong to it, and it counts as a rebuild when any of them rebuilt.
// Only main replies count; turns before tracking began are not known.
type PromptBuilds struct {
	// Since is when the first counted turn was sent (0 = none yet).
	Since    int64 `json:"since,omitempty"`
	Turns    int   `json:"turns"`
	Rebuilds int   `json:"rebuilds"`
	Appends  int   `json:"appends"`
	// TurnsBetween is the average distance between two rebuilds (0 = fewer than
	// two).
	TurnsBetween float64            `json:"turns_between,omitempty"`
	Reasons      []BuildReasonCount `json:"reasons"`
	RebuildTime  BuildTiming        `json:"rebuild_time"`
	AppendTime   BuildTiming        `json:"append_time"`
	Hint         *scroll.BudgetHint `json:"hint,omitempty"`
}

// BuildReasonCount is how many turns rebuilt for one reason.
type BuildReasonCount struct {
	Reason scroll.BuildReason `json:"reason"`
	Count  int                `json:"count"`
}

// BuildTiming averages one kind of turn. Each turn gives one measurement, from
// the call that set its kind.
type BuildTiming struct {
	BuildMs float64 `json:"build_ms"`
	// FirstTokenMs averages the FirstTokenTurns turns whose call brought text.
	FirstTokenMs    float64 `json:"first_token_ms"`
	FirstTokenTurns int     `json:"first_token_turns"`
}

// buildTurn is one counted turn.
type buildTurn struct {
	at           int64
	build        scroll.PromptBuild
	jobID        string // the job of the call that set build
	firstTokenMs int64
	answered     bool
}

// buildTurns groups reply calls, given newest first, into turns, oldest first.
func buildTurns(calls []UsageCall) []buildTurn {
	var turns []buildTurn
	for _, c := range slices.Backward(calls) {
		if c.Purpose != "reply" || c.Build == nil {
			continue
		}
		n := len(turns)
		// A send repeats the turn of a send that got no answer, and every retry
		// of a send is a call of the same job.
		if n == 0 || (c.Operation == "send" && turns[n-1].answered && c.JobID != turns[n-1].jobID) {
			turns = append(turns, buildTurn{at: c.CreatedAt, build: *c.Build, jobID: c.JobID})
			n++
		}
		t := &turns[n-1]
		// The call that rebuilt stands for the turn, else the first one answered.
		if !t.build.Rebuilt && (c.Build.Rebuilt || !t.answered) {
			t.build, t.jobID, t.firstTokenMs = *c.Build, c.JobID, 0
		}
		if t.firstTokenMs == 0 && c.JobID == t.jobID {
			t.firstTokenMs = c.FirstTokenMs
		}
		t.answered = t.answered || c.FirstTokenMs > 0 || c.Status == provider.CallOK
	}
	if n := len(turns); n > 0 && !turns[n-1].answered {
		turns = turns[:n-1]
	}
	return turns
}

func summarizeBuilds(calls []UsageCall) PromptBuilds {
	turns := buildTurns(calls)
	out := PromptBuilds{Turns: len(turns), Reasons: []BuildReasonCount{}}
	if len(turns) == 0 {
		return out
	}
	out.Since = turns[0].at
	reasons := map[scroll.BuildReason]int{}
	first, last := -1, -1
	for i, t := range turns {
		timing := &out.AppendTime
		if t.build.Rebuilt {
			timing = &out.RebuildTime
			out.Rebuilds++
			reasons[t.build.Reason]++
			if first < 0 {
				first = i
			}
			last = i
		}
		timing.BuildMs += t.build.BuildMs
		if t.firstTokenMs > 0 {
			timing.FirstTokenMs += float64(t.firstTokenMs)
			timing.FirstTokenTurns++
		}
	}
	out.Appends = out.Turns - out.Rebuilds
	if out.Rebuilds > 1 {
		out.TurnsBetween = float64(last-first) / float64(out.Rebuilds-1)
	}
	out.RebuildTime.average(out.Rebuilds)
	out.AppendTime.average(out.Appends)
	for reason, count := range reasons {
		out.Reasons = append(out.Reasons, BuildReasonCount{Reason: reason, Count: count})
	}
	slices.SortFunc(out.Reasons, func(a, b BuildReasonCount) int {
		if a.Count != b.Count {
			return b.Count - a.Count
		}
		return strings.Compare(string(a.Reason), string(b.Reason))
	})
	out.Hint = rebuildHint(turns)
	return out
}

func (t *BuildTiming) average(turns int) {
	if turns > 0 {
		t.BuildMs /= float64(turns)
	}
	if t.FirstTokenTurns > 0 {
		t.FirstTokenMs /= float64(t.FirstTokenTurns)
	}
}

func rebuildHint(turns []buildTurn) *scroll.BudgetHint {
	builds := make([]scroll.PromptBuild, 0, len(turns))
	for _, t := range slices.Backward(turns) {
		builds = append(builds, t.build)
	}
	if hint, often := scroll.RebuildHint(builds); often {
		return &hint
	}
	return nil
}

// RebuildHint is the overview's hint alone, read from the newest calls.
func (l *Ledger) RebuildHint(ctx context.Context, chatID string) (*scroll.BudgetHint, error) {
	calls, err := l.query(ctx, chatID,
		`SELECT record_json FROM llm_call WHERE purpose = 'reply' ORDER BY created_at DESC, id DESC LIMIT ?`, hintCalls)
	if err != nil {
		return nil, err
	}
	return rebuildHint(buildTurns(calls)), nil
}
