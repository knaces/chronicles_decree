package generation

import (
	"bytes"
	"context"
	"encoding/json"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
)

func TestEventLogRollupStreamReplayAndTerminal(t *testing.T) {
	gate := newGateRunner(false)
	defer gate.releaseAll()
	env := newTestEnv(t, envConfig{textRun: gate.run, deltaFlush: 15 * time.Millisecond})
	ctx := context.Background()
	chatID := env.newChat("stream")
	owner := chatOwner(chatID)

	res := env.mustSubmit(SubmitRequest{Owner: owner, Type: "send", Payload: json.RawMessage(`{"text":"hi"}`), IdempotencyKey: "s1"})
	env.waitFor("job started", func() bool { return gate.count() == 1 })
	jobID := res.JobID
	j := env.jobPointer(jobID)
	if j == nil {
		t.Fatal("job missing from manager")
	}

	j.emit("start", StartPayload{
		JobID: jobID, ActionID: res.Action.ID, ChatID: chatID, Operation: "send",
		Stages: []StageSpec{{Stage: "main", Kind: "primary", Role: "assistant", Position: 1000}},
	})
	j.emitDelta("main", "hel")
	j.emitDelta("main", "lo")
	env.waitFor("delta flushed", func() bool { return len(env.jobLog(jobID)) >= 2 })
	log := env.jobLog(jobID)
	if len(log) != 2 {
		t.Fatalf("events after coalesced delta = %d, want 2", len(log))
	}
	if log[0].seq != 1 || log[0].event != "start" {
		t.Fatalf("event 1 = %+v", log[0])
	}
	if log[1].seq != 2 || log[1].event != "delta" {
		t.Fatalf("event 2 = %+v", log[1])
	}
	var dp DeltaPayload
	decodeInto(t, log[1].data, &dp)
	if dp.Stage != "main" || dp.Sequence != 1 || dp.Text != "hello" {
		t.Fatalf("delta payload = %+v", dp)
	}

	env.mgr.mu.Lock()
	snap1 := env.mgr.buildSnapshotLocked(j)
	env.mgr.mu.Unlock()
	if snap1.Provisional["main"] != "hello" {
		t.Fatalf("provisional after delta = %+v", snap1.Provisional)
	}
	if len(snap1.Stages) != 1 || snap1.Stages[0].Stage != "main" || snap1.Stages[0].State != "" {
		t.Fatalf("initial stages = %+v", snap1.Stages)
	}

	j.emitRetract("main", 2)
	j.emitArtifact("image", map[string]any{"id": "img1"})
	j.handle.SetPhase("streaming")
	j.handle.SetTurnID("turn1")
	j.handle.SetImageID("img1")
	j.handle.SetRetry(2, 3)
	if view, err := env.mgr.GetJob(ctx, jobID); err != nil || view.RetryAttempt != 2 || view.RetryAfter != 3 {
		t.Fatalf("job view while retrying = %+v err=%v", view, err)
	}
	j.handle.AddAttemptError("party", "upstream", "boom")

	row1 := EventRow{ID: "row1", Position: 5, Role: "assistant", Author: "Mira", Text: "hello", Meta: RowMeta{Phase: "reply", JobID: jobID}}
	j.emitCommit("main", []EventRow{row1})
	env.mgr.mu.Lock()
	snap2 := env.mgr.buildSnapshotLocked(j)
	env.mgr.mu.Unlock()
	if _, ok := snap2.Provisional["main"]; ok {
		t.Fatalf("commit did not clear provisional: %+v", snap2.Provisional)
	}

	row1Edited := row1
	row1Edited.Text = "edited"
	row2 := EventRow{ID: "row2", Position: 6, Role: "assistant", Text: "two"}
	j.emitCommit("", []EventRow{row1Edited, row2})
	j.emitStageTerminal("main", "done", "", "")

	log = env.jobLog(jobID)
	if len(log) != 7 {
		t.Fatalf("event count = %d, want 7", len(log))
	}
	wantNames := []string{"start", "delta", "retract", "artifact", "commit", "commit", "stage"}
	for i, want := range wantNames {
		if log[i].seq != int64(i+1) || log[i].event != want {
			t.Fatalf("event %d = seq %d event %s, want seq %d %s", i, log[i].seq, log[i].event, i+1, want)
		}
	}
	var rp RetractPayload
	decodeInto(t, log[2].data, &rp)
	if rp.Stage != "main" || rp.Runes != 2 {
		t.Fatalf("retract payload = %+v", rp)
	}
	var sp StagePayload
	decodeInto(t, log[6].data, &sp)
	if sp.Stage != "main" || sp.State != "done" {
		t.Fatalf("stage payload = %+v", sp)
	}

	view, err := env.mgr.GetJob(ctx, jobID)
	if err != nil {
		t.Fatalf("GetJob: %v", err)
	}
	if view.Phase != "streaming" || view.TurnID != "turn1" || view.ImageID != "img1" || view.RetryAttempt != 0 || view.RetryAfter != 0 {
		t.Fatalf("job view = %+v", view)
	}
	if len(view.AttemptErrors) != 1 || view.AttemptErrors[0] != (AttemptError{Stage: "party", Code: "upstream", Message: "boom"}) {
		t.Fatalf("attempt errors = %+v", view.AttemptErrors)
	}

	env.mgr.mu.Lock()
	snap3 := env.mgr.buildSnapshotLocked(j)
	env.mgr.mu.Unlock()
	if snap3.LastSeq != 7 {
		t.Fatalf("snapshot last seq = %d, want 7", snap3.LastSeq)
	}
	if len(snap3.CommittedRows) != 2 || snap3.CommittedRows[0].ID != "row1" || snap3.CommittedRows[0].Text != "edited" || snap3.CommittedRows[1].ID != "row2" {
		t.Fatalf("committed rows = %+v", snap3.CommittedRows)
	}
	if len(snap3.Artifacts) != 1 || snap3.Artifacts[0].Kind != "image" {
		t.Fatalf("artifacts = %+v", snap3.Artifacts)
	}
	if len(snap3.Stages) != 1 || snap3.Stages[0].State != "done" {
		t.Fatalf("stages = %+v", snap3.Stages)
	}

	// Live replay from cursor 0 returns all 7 events in order.
	s, err := env.mgr.OpenJobStream(ctx, jobID, 0)
	if err != nil {
		t.Fatalf("OpenJobStream: %v", err)
	}
	for i := 0; i < 7; i++ {
		seq, ev, data := mustRead(t, env, s)
		if seq != int64(i+1) || ev != wantNames[i] {
			t.Fatalf("replay event %d = seq %d %s, want %d %s", i, seq, ev, i+1, wantNames[i])
		}
		if ev == "delta" {
			var got DeltaPayload
			decodeInto(t, data, &got)
			if got.Text != "hello" || got.Sequence != 1 || got.Stage != "main" {
				t.Fatalf("replayed delta = %+v", got)
			}
		}
	}
	s.Close()

	// Cursor resume is stable across two streams.
	s2, err := env.mgr.OpenJobStream(ctx, jobID, 4)
	if err != nil {
		t.Fatalf("OpenJobStream cursor 4: %v", err)
	}
	s3, err := env.mgr.OpenJobStream(ctx, jobID, 4)
	if err != nil {
		t.Fatalf("OpenJobStream cursor 4 second: %v", err)
	}
	seq2, ev2, data2 := mustRead(t, env, s2)
	seq3, ev3, data3 := mustRead(t, env, s3)
	if seq2 != 5 || seq2 != seq3 || ev2 != "commit" || ev2 != ev3 || !bytes.Equal(data2, data3) {
		t.Fatalf("cursor replay mismatch: %d/%s vs %d/%s", seq2, ev2, seq3, ev3)
	}
	// Past the end of retained events no new events remain until emit.
	s2.Close()
	s3.Close()

	// Release job: done with merged outcome + attempt errors.
	gate.release(0)
	env.waitFor("job done", func() bool {
		act, err := env.mgr.GetAction(ctx, owner, res.Action.ID)
		return err == nil && act.State == stateDone
	})
	log = env.jobLog(jobID)
	if len(log) != 8 || log[7].event != "job_done" || log[7].seq != 8 {
		t.Fatalf("terminal log = %+v", log)
	}
	var done JobDonePayload
	decodeInto(t, log[7].data, &done)
	if done.JobID != jobID || done.Outcome["action_id"] != res.Action.ID || done.Outcome["attempt_errors"] == nil {
		t.Fatalf("job_done payload = %+v", done)
	}

	// Terminal replay: snapshot then terminal, both at terminal seq.
	ts, err := env.mgr.OpenJobStream(ctx, jobID, 0)
	if err != nil {
		t.Fatalf("OpenJobStream terminal: %v", err)
	}
	seq, ev, data := mustRead(t, env, ts)
	if ev != "snapshot" || seq != 8 {
		t.Fatalf("terminal snapshot seq=%d event=%s", seq, ev)
	}
	var tsSnap SnapshotPayload
	decodeInto(t, data, &tsSnap)
	if tsSnap.State != stateDone || tsSnap.LastSeq != 8 || len(tsSnap.CommittedRows) != 2 || len(tsSnap.Artifacts) != 1 {
		t.Fatalf("terminal snapshot = %+v", tsSnap)
	}
	if tsSnap.Provisional["main"] != "" {
		t.Fatalf("terminal snapshot provisional = %+v", tsSnap.Provisional)
	}
	if tsSnap.Outcome["action_id"] != res.Action.ID {
		t.Fatalf("terminal snapshot outcome = %+v", tsSnap.Outcome)
	}
	seq, ev, data = mustRead(t, env, ts)
	if ev != "job_done" || seq != 8 || !bytes.Equal(data, log[7].data) {
		t.Fatalf("terminal replay seq=%d event=%s data=%s", seq, ev, data)
	}
	expectEOF(t, env, ts)
	ts.Close()

	// Action stream terminal replay uses the live job snapshot as well.
	as, err := env.mgr.OpenActionStream(ctx, owner, res.Action.ID, 0)
	if err != nil {
		t.Fatalf("OpenActionStream terminal: %v", err)
	}
	seq, ev, _ = mustRead(t, env, as)
	if ev != "snapshot" || seq != 8 {
		t.Fatalf("action terminal snapshot seq=%d event=%s", seq, ev)
	}
	seq, ev, data = mustRead(t, env, as)
	if ev != "job_done" || seq != 8 {
		t.Fatalf("action terminal event seq=%d event=%s data=%s", seq, ev, data)
	}
	expectEOF(t, env, as)
	as.Close()

	act, err := env.mgr.GetAction(ctx, owner, res.Action.ID)
	if err != nil || act.State != stateDone {
		t.Fatalf("final action = %+v err=%v", act, err)
	}
	if act.Outcome["action_id"] != res.Action.ID || act.Outcome["attempt_errors"] == nil {
		t.Fatalf("final action outcome = %+v", act.Outcome)
	}
	if len(env.mgr.ActiveJobsForOwner(owner)) != 0 {
		t.Fatalf("active jobs after done = %+v", env.mgr.ActiveJobsForOwner(owner))
	}
}

func TestReasoningRollupCoalesceFlushAndClear(t *testing.T) {
	gate := newGateRunner(false)
	defer gate.releaseAll()
	env := newTestEnv(t, envConfig{textRun: gate.run, deltaFlush: 15 * time.Millisecond})
	ctx := context.Background()
	chatID := env.newChat("reasoning")
	res := env.mustSubmit(SubmitRequest{Owner: chatOwner(chatID), Type: "send", Payload: json.RawMessage(`{"text":"hi"}`), IdempotencyKey: "rs1"})
	env.waitFor("job started", func() bool { return gate.count() == 1 })
	jobID := res.JobID
	j := env.jobPointer(jobID)
	if j == nil {
		t.Fatal("job missing from manager")
	}

	j.emit("start", StartPayload{
		JobID: jobID, ActionID: res.Action.ID, ChatID: chatID, Operation: "send",
		Stages: []StageSpec{{Stage: "main", Kind: "primary", Role: "assistant", Position: 1000}},
	})
	j.emitReasoning("main", "think ")
	j.emitReasoning("main", "more")
	env.waitFor("reasoning flushed", func() bool { return len(env.jobLog(jobID)) >= 2 })
	log := env.jobLog(jobID)
	if len(log) != 2 || log[1].seq != 2 || log[1].event != "reasoning" {
		t.Fatalf("log after reasoning coalesce = %+v", log)
	}
	var rp ReasoningPayload
	decodeInto(t, log[1].data, &rp)
	if rp.Stage != "main" || rp.Sequence != 1 || rp.Text != "think more" {
		t.Fatalf("reasoning payload = %+v", rp)
	}
	env.mgr.mu.Lock()
	snap := env.mgr.buildSnapshotLocked(j)
	env.mgr.mu.Unlock()
	if snap.Reasoning["main"] != "think more" {
		t.Fatalf("snapshot reasoning = %+v", snap.Reasoning)
	}
	if _, ok := snap.Provisional["main"]; ok {
		t.Fatalf("reasoning leaked into provisional: %+v", snap.Provisional)
	}

	// Visible delta sequence starts at 1 independently of reasoning.
	j.emitDelta("main", "hi")
	env.waitFor("delta flushed", func() bool { return len(env.jobLog(jobID)) >= 3 })
	log = env.jobLog(jobID)
	var dp DeltaPayload
	decodeInto(t, log[2].data, &dp)
	if dp.Stage != "main" || dp.Sequence != 1 || dp.Text != "hi" {
		t.Fatalf("delta payload = %+v", dp)
	}

	// Pending reasoning + delta flush before stage terminal, reasoning first.
	j.emitReasoning("main", " tail")
	j.emitDelta("main", "!")
	j.emitStageTerminal("main", "done", "", "")
	log = env.jobLog(jobID)
	wantNames := []string{"start", "reasoning", "delta", "reasoning", "delta", "stage"}
	if len(log) != len(wantNames) {
		t.Fatalf("log after terminal flush = %+v", log)
	}
	for i, want := range wantNames {
		if log[i].seq != int64(i+1) || log[i].event != want {
			t.Fatalf("event %d = seq %d %s, want seq %d %s", i, log[i].seq, log[i].event, i+1, want)
		}
	}
	decodeInto(t, log[3].data, &rp)
	if rp.Stage != "main" || rp.Sequence != 2 || rp.Text != " tail" {
		t.Fatalf("second reasoning = %+v", rp)
	}
	decodeInto(t, log[4].data, &dp)
	if dp.Stage != "main" || dp.Sequence != 2 || dp.Text != "!" {
		t.Fatalf("second delta = %+v", dp)
	}
	env.mgr.mu.Lock()
	snap = env.mgr.buildSnapshotLocked(j)
	env.mgr.mu.Unlock()
	if _, ok := snap.Reasoning["main"]; ok {
		t.Fatalf("stage terminal did not clear reasoning: %+v", snap.Reasoning)
	}
	if _, ok := snap.Provisional["main"]; ok {
		t.Fatalf("stage terminal did not clear provisional: %+v", snap.Provisional)
	}

	// Commit flushes pending reasoning first, then clears reasoning for its stage.
	j.emitReasoning("s2", "scratch")
	j.emitCommit("s2", nil)
	log = env.jobLog(jobID)
	lastThree := log[len(log)-3:] // a second stage also starts the progress counts
	if lastThree[0].event != "reasoning" || lastThree[1].event != "commit" || lastThree[2].event != "progress" {
		t.Fatalf("commit ordering = %+v", lastThree)
	}
	env.mgr.mu.Lock()
	snap = env.mgr.buildSnapshotLocked(j)
	env.mgr.mu.Unlock()
	if _, ok := snap.Reasoning["s2"]; ok {
		t.Fatalf("commit did not clear reasoning: %+v", snap.Reasoning)
	}

	// Per-stage reasoning sequences are independent.
	j.emitReasoning("party:p1", "a")
	j.flushDeltas()
	j.emitReasoning("party:p2", "b")
	j.flushDeltas()
	j.emitReasoning("party:p1", "c")
	j.flushDeltas()
	log = env.jobLog(jobID)
	got := make([]ReasoningPayload, 0)
	for _, ev := range log {
		if ev.event != "reasoning" {
			continue
		}
		var p ReasoningPayload
		decodeInto(t, ev.data, &p)
		got = append(got, p)
	}
	if len(got) < 3 {
		t.Fatalf("reasoning events = %+v", got)
	}
	tail := got[len(got)-3:]
	if tail[0].Stage != "party:p1" || tail[0].Sequence != 1 ||
		tail[1].Stage != "party:p2" || tail[1].Sequence != 1 ||
		tail[2].Stage != "party:p1" || tail[2].Sequence != 2 {
		t.Fatalf("per-stage reasoning sequences = %+v", tail)
	}

	// Live snapshot carries reasoning for an unterminated stage; terminal
	// snapshot never contains reasoning.
	j.emitReasoning("ghost", "unterminated")
	j.flushDeltas()
	env.mgr.mu.Lock()
	snap = env.mgr.buildSnapshotLocked(j)
	env.mgr.mu.Unlock()
	if snap.Reasoning["ghost"] != "unterminated" {
		t.Fatalf("live ghost reasoning snapshot = %+v", snap.Reasoning)
	}
	gate.release(0)
	env.waitFor("job done", func() bool {
		act, err := env.mgr.GetAction(ctx, chatOwner(chatID), res.Action.ID)
		return err == nil && act.State == stateDone
	})
	ts, err := env.mgr.OpenJobStream(ctx, jobID, 0)
	if err != nil {
		t.Fatalf("OpenJobStream terminal: %v", err)
	}
	seq, ev, data := mustRead(t, env, ts)
	if ev != "snapshot" {
		t.Fatalf("terminal snapshot first event = %s", ev)
	}
	var tsSnap SnapshotPayload
	decodeInto(t, data, &tsSnap)
	if tsSnap.State != stateDone || tsSnap.LastSeq != seq {
		t.Fatalf("terminal snapshot state/seq = %s/%d, want done/%d", tsSnap.State, tsSnap.LastSeq, seq)
	}
	if len(tsSnap.Reasoning) != 0 {
		t.Fatalf("terminal snapshot reasoning = %+v, want none", tsSnap.Reasoning)
	}
	ts.Close()
}

func TestSnapshotOmitsProvisionalForTerminalStagesAndJobs(t *testing.T) {
	gate := newGateRunner(false)
	defer gate.releaseAll()
	env := newTestEnv(t, envConfig{textRun: gate.run, deltaFlush: 15 * time.Millisecond})
	ctx := context.Background()
	chatID := env.newChat("terminal-snapshot")
	res := env.mustSubmit(SubmitRequest{Owner: chatOwner(chatID), Type: "send", Payload: json.RawMessage(`{"text":"hi"}`), IdempotencyKey: "ts1"})
	env.waitFor("job started", func() bool { return gate.count() == 1 })
	jobID := res.JobID
	j := env.jobPointer(jobID)
	if j == nil {
		t.Fatal("job missing from manager")
	}
	snapshot := func() SnapshotPayload {
		env.mgr.mu.Lock()
		defer env.mgr.mu.Unlock()
		return env.mgr.buildSnapshotLocked(j)
	}

	j.emit("start", StartPayload{
		JobID: jobID, ActionID: res.Action.ID, ChatID: chatID, Operation: "send",
		Stages: []StageSpec{
			{Stage: "main", Kind: "primary", Role: "assistant", Position: 1000},
			{Stage: "s2", Kind: "primary", Role: "assistant", Position: 1001},
			{Stage: "s3", Kind: "primary", Role: "assistant", Position: 1002},
		},
	})
	j.emitDelta("main", "main text")
	j.emitDelta("s2", "s2 text")
	j.emitDelta("s3", "s3 text")
	j.emitReasoning("main", "main think")
	j.emitReasoning("s3", "s3 think")
	j.flushDeltas()

	live := snapshot()
	if live.Provisional["main"] != "main text" || live.Provisional["s2"] != "s2 text" || live.Provisional["s3"] != "s3 text" {
		t.Fatalf("live provisional = %+v", live.Provisional)
	}
	if live.Reasoning["main"] != "main think" || live.Reasoning["s3"] != "s3 think" {
		t.Fatalf("live reasoning = %+v", live.Reasoning)
	}

	// Stage-terminal rollups clear provisional text and reasoning for every
	// terminal stage state before any commit.
	for _, tc := range []struct{ stage, state string }{
		{"main", "done"}, {"s2", "remove"}, {"s3", "error"},
	} {
		j.emitStageTerminal(tc.stage, tc.state, "", "")
	}
	afterTerminal := snapshot()
	if len(afterTerminal.Provisional) != 0 || len(afterTerminal.Reasoning) != 0 {
		t.Fatalf("stage terminal snapshot provisional=%+v reasoning=%+v, want none", afterTerminal.Provisional, afterTerminal.Reasoning)
	}

	// The snapshot guard itself omits provisional/reasoning for a terminal
	// stage state even if the rollup still held text.
	j.emitDelta("live", "leftover")
	j.emitReasoning("live", "leftover think")
	j.flushDeltas()
	if snap := snapshot(); snap.Provisional["live"] != "leftover" || snap.Reasoning["live"] != "leftover think" {
		t.Fatalf("live stage state missing = %+v / %+v", snap.Provisional, snap.Reasoning)
	}
	env.mgr.mu.Lock()
	env.mgr.ensureStageLocked(j, "live").state = "done"
	env.mgr.mu.Unlock()
	guarded := snapshot()
	if _, ok := guarded.Provisional["live"]; ok {
		t.Fatalf("terminal stage provisional leaked into snapshot: %+v", guarded.Provisional)
	}
	if _, ok := guarded.Reasoning["live"]; ok {
		t.Fatalf("terminal stage reasoning leaked into snapshot: %+v", guarded.Reasoning)
	}

	// Reopen the stage (non-terminal state with text) so the job reaches its
	// terminal state with a non-terminal stage; the terminal job snapshot still
	// carries neither provisional nor reasoning.
	env.mgr.mu.Lock()
	env.mgr.ensureStageLocked(j, "live").state = "start"
	env.mgr.mu.Unlock()
	gate.release(0)
	env.waitFor("job done", func() bool {
		act, err := env.mgr.GetAction(ctx, chatOwner(chatID), res.Action.ID)
		return err == nil && act.State == stateDone
	})
	terminal := snapshot()
	if terminal.State != stateDone {
		t.Fatalf("terminal snapshot state = %s, want done", terminal.State)
	}
	if len(terminal.Provisional) != 0 || len(terminal.Reasoning) != 0 {
		t.Fatalf("terminal job snapshot provisional=%+v reasoning=%+v, want none", terminal.Provisional, terminal.Reasoning)
	}
}

func TestDeltaRetractRunesAndFlushOrder(t *testing.T) {
	gate := newGateRunner(false)
	defer gate.releaseAll()
	env := newTestEnv(t, envConfig{textRun: gate.run, deltaFlush: 15 * time.Millisecond})
	chatID := env.newChat("runes")
	res := env.mustSubmit(SubmitRequest{Owner: chatOwner(chatID), Type: "send", Payload: json.RawMessage(`{"text":"hi"}`), IdempotencyKey: "r1"})
	env.waitFor("job started", func() bool { return gate.count() == 1 })
	j := env.jobPointer(res.JobID)

	j.emitDelta("main", "héllo🌍")
	j.emitDelta("main", "!")
	env.waitFor("first delta", func() bool { return len(env.jobLog(res.JobID)) >= 1 })
	j.emitRetract("main", 2)
	log := env.jobLog(res.JobID)
	if len(log) != 2 || log[0].event != "delta" || log[1].event != "retract" {
		t.Fatalf("first log = %+v", log)
	}
	var rp RetractPayload
	decodeInto(t, log[1].data, &rp)
	if rp.Runes != 2 {
		t.Fatalf("retract runes = %d, want 2", rp.Runes)
	}
	env.mgr.mu.Lock()
	snap := env.mgr.buildSnapshotLocked(j)
	env.mgr.mu.Unlock()
	if snap.Provisional["main"] != "héllo" {
		t.Fatalf("provisional after rune retract = %q", snap.Provisional["main"])
	}

	// Pending delta is flushed before the retract event.
	j.emitDelta("s2", "ab")
	j.emitRetract("s2", 1)
	log = env.jobLog(res.JobID)
	if len(log) != 4 || log[2].event != "delta" || log[3].event != "retract" {
		t.Fatalf("flush-before-retract log = %+v", log)
	}
	var dp DeltaPayload
	decodeInto(t, log[2].data, &dp)
	if dp.Text != "ab" || dp.Stage != "s2" {
		t.Fatalf("flushed delta = %+v", dp)
	}
	decodeInto(t, log[3].data, &rp)
	if rp.Runes != 1 || rp.Stage != "s2" {
		t.Fatalf("second retract = %+v", rp)
	}
	env.mgr.mu.Lock()
	snap = env.mgr.buildSnapshotLocked(j)
	env.mgr.mu.Unlock()
	if snap.Provisional["s2"] != "a" {
		t.Fatalf("provisional after pending flush retract = %q", snap.Provisional["s2"])
	}

	// Retract larger than provisional clamps to available runes.
	j.emitRetract("s2", 99)
	log = env.jobLog(res.JobID)
	decodeInto(t, log[len(log)-1].data, &rp)
	if rp.Runes != 1 {
		t.Fatalf("clamped retract runes = %d, want 1", rp.Runes)
	}
	env.mgr.mu.Lock()
	snap = env.mgr.buildSnapshotLocked(j)
	env.mgr.mu.Unlock()
	if _, ok := snap.Provisional["s2"]; ok {
		t.Fatalf("s2 provisional not cleared after clamp retract: %+v", snap.Provisional)
	}
	gate.release(0)
	env.waitFor("job done", func() bool {
		act, err := env.mgr.GetAction(context.Background(), chatOwner(chatID), res.Action.ID)
		return err == nil && act.State == stateDone
	})
}

func TestGapSnapshotAndTerminalReplay(t *testing.T) {
	gate := newGateRunner(false)
	defer gate.releaseAll()
	env := newTestEnv(t, envConfig{textRun: gate.run, eventLogCap: 3})
	ctx := context.Background()
	chatID := env.newChat("gap")
	owner := chatOwner(chatID)
	res := env.mustSubmit(SubmitRequest{Owner: owner, Type: "send", Payload: json.RawMessage(`{"text":"hi"}`), IdempotencyKey: "g1"})
	env.waitFor("job started", func() bool { return gate.count() == 1 })
	jobID := res.JobID
	j := env.jobPointer(jobID)

	for i := 1; i <= 5; i++ {
		j.handle.Emit("custom", map[string]any{"n": i})
	}
	log := env.jobLog(jobID)
	if len(log) != 3 || log[0].seq != 3 || log[2].seq != 5 {
		t.Fatalf("retained log after cap = %+v", log)
	}

	// Cursor contiguous with retained base replays retained events.
	sc, err := env.mgr.OpenJobStream(ctx, jobID, 2)
	if err != nil {
		t.Fatalf("OpenJobStream cursor 2: %v", err)
	}
	seq, ev, data := mustRead(t, env, sc)
	if seq != 3 || ev != "custom" {
		t.Fatalf("cursor replay first = seq %d %s data=%s", seq, ev, data)
	}
	var custom map[string]any
	decodeInto(t, data, &custom)
	if custom["n"] != float64(3) {
		t.Fatalf("cursor replay custom = %+v", custom)
	}
	j.handle.Emit("custom", map[string]any{"n": 6})
	for want := int64(4); want <= 6; want++ {
		seq, ev, data = mustRead(t, env, sc)
		if seq != want || ev != "custom" {
			t.Fatalf("live event after cursor = seq %d %s data=%s, want seq %d", seq, ev, data, want)
		}
		decodeInto(t, data, &custom)
		if custom["n"] != float64(want) {
			t.Fatalf("live custom = %+v, want n=%d", custom, want)
		}
	}
	sc.Close()

	// Cursor before the retained window yields a snapshot at lastSeq.
	sg, err := env.mgr.OpenJobStream(ctx, jobID, 0)
	if err != nil {
		t.Fatalf("OpenJobStream gap: %v", err)
	}
	seq, ev, data = mustRead(t, env, sg)
	if ev != "snapshot" || seq != 6 {
		t.Fatalf("gap snapshot seq=%d event=%s data=%s", seq, ev, data)
	}
	var snap SnapshotPayload
	decodeInto(t, data, &snap)
	if snap.LastSeq != 6 || snap.State != stateRunning || snap.JobID != jobID {
		t.Fatalf("gap snapshot payload = %+v", snap)
	}
	sg.Close()

	// Release to terminal: snapshot + terminal replay.
	gate.release(0)
	env.waitFor("job done", func() bool {
		act, err := env.mgr.GetAction(ctx, owner, res.Action.ID)
		return err == nil && act.State == stateDone
	})
	log = env.jobLog(jobID)
	terminal := log[len(log)-1]
	if terminal.event != "job_done" || terminal.seq != 7 {
		t.Fatalf("terminal log = %+v", log)
	}

	openTerminal := func() (int64, string, []byte, SnapshotPayload) {
		ts, err := env.mgr.OpenJobStream(ctx, jobID, 0)
		if err != nil {
			t.Fatalf("OpenJobStream terminal: %v", err)
		}
		defer ts.Close()
		_, ev, data := mustRead(t, env, ts)
		if ev != "snapshot" {
			t.Fatalf("terminal first event = %s", ev)
		}
		var sp SnapshotPayload
		decodeInto(t, data, &sp)
		tseq, tev, tdata := mustRead(t, env, ts)
		if tev != "job_done" {
			t.Fatalf("terminal event = %s", tev)
		}
		expectEOF(t, env, ts)
		return tseq, tev, tdata, sp
	}
	tseq1, tev1, tdata1, sp1 := openTerminal()
	tseq2, tev2, tdata2, sp2 := openTerminal()
	if tseq1 != 7 || tseq2 != 7 || tev1 != tev2 || !bytes.Equal(tdata1, tdata2) {
		t.Fatalf("terminal replay unstable: %d/%s vs %d/%s", tseq1, tev1, tseq2, tev2)
	}
	if !bytes.Equal(tdata1, terminal.data) {
		t.Fatalf("terminal replay data mismatch: %s vs %s", tdata1, terminal.data)
	}
	if sp1.State != stateDone || sp1.LastSeq != 7 || sp2.LastSeq != 7 {
		t.Fatalf("terminal snapshot = %+v / %+v", sp1, sp2)
	}
	if sp1.Outcome["action_id"] != res.Action.ID {
		t.Fatalf("terminal snapshot outcome = %+v", sp1.Outcome)
	}
}

// A replay says whether a send wrote its message, also once the job is gone.
func TestReplayTellsWhetherASendWroteItsMessage(t *testing.T) {
	refused := apperr.New(apperr.CodeUpstream, "refused", nil)
	write := func(job *JobHandle) {
		job.Emit("start", StartPayload{JobID: job.ID(), Operation: "send", Stages: []StageSpec{}, BoundaryID: "u1"})
	}
	stop := func(ctx context.Context, env *testEnv, chatID string) error {
		env.mustSubmit(SubmitRequest{Owner: chatOwner(chatID), Type: "cancel", Payload: payloadOf(t, map[string]any{}), IdempotencyKey: "stop"})
		<-ctx.Done()
		return ctx.Err()
	}
	for _, tc := range []struct {
		name, state, want string
		run               func(ctx context.Context, env *testEnv, chatID string, job *JobHandle) error
	}{
		{"refused before the message", stateError, "", func(context.Context, *testEnv, string, *JobHandle) error { return refused }},
		{"stopped before the message", stateCancelled, "", func(ctx context.Context, env *testEnv, chatID string, _ *JobHandle) error {
			return stop(ctx, env, chatID)
		}},
		{"refused after a wait", stateError, "", func(_ context.Context, _ *testEnv, _ string, job *JobHandle) error {
			job.EmitThrottled(1, 1, false)
			return refused
		}},
		{"failed after the message", stateError, "u1", func(_ context.Context, _ *testEnv, _ string, job *JobHandle) error {
			write(job)
			return refused
		}},
		{"stopped after the message", stateCancelled, "u1", func(ctx context.Context, env *testEnv, chatID string, job *JobHandle) error {
			write(job)
			return stop(ctx, env, chatID)
		}},
		{"answered", stateDone, "u1", func(_ context.Context, _ *testEnv, _ string, job *JobHandle) error {
			write(job)
			return nil
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			env := newTestEnv(t, envConfig{})
			chatID := env.newChat("sent")
			env.textMu.Lock()
			env.textRun = func(ctx context.Context, job *JobHandle) (map[string]any, error) {
				return nil, tc.run(ctx, env, chatID, job)
			}
			env.textMu.Unlock()
			res := env.mustSubmit(SubmitRequest{Owner: chatOwner(chatID), Type: "send", Payload: payloadOf(t, map[string]any{"text": "Hi"}), IdempotencyKey: "send"})
			env.waitFor("send ended", func() bool {
				act, err := env.mgr.GetAction(context.Background(), chatOwner(chatID), res.Action.ID)
				return err == nil && act.State == tc.state
			})
			check := func(from string) {
				t.Helper()
				s, err := env.mgr.OpenActionStream(context.Background(), chatOwner(chatID), res.Action.ID, 0)
				if err != nil {
					t.Fatalf("%s: OpenActionStream: %v", from, err)
				}
				defer s.Close()
				_, ev, data := mustRead(t, env, s)
				var snap SnapshotPayload
				decodeInto(t, data, &snap)
				if ev != "snapshot" || snap.State != tc.state || snap.MessageID != tc.want {
					t.Fatalf("%s: %s %+v, want message id %q", from, ev, snap, tc.want)
				}
			}
			check("job")
			if err := env.mgr.Close(); err != nil {
				t.Fatalf("close manager: %v", err)
			}
			env.mgr = env.buildManager()
			check("stored action")
		})
	}
}
