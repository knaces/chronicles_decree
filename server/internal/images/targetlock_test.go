package images

import (
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/generation"
)

func requireTargetConflict(t *testing.T, err error, liveActionID, liveJobID, kind string) {
	t.Helper()
	if !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("conflict err = %v, want conflict", err)
	}
	ae, ok := apperr.From(err)
	if !ok {
		t.Fatalf("conflict err missing apperr: %v", err)
	}
	if ae.Details["action_id"] != liveActionID || ae.Details["job_id"] != liveJobID || ae.Details["kind"] != kind {
		t.Fatalf("conflict details = %#v, want action_id=%s job_id=%s kind=%s",
			ae.Details, liveActionID, liveJobID, kind)
	}
}

func TestTargetLockCanonicalDefaultAndExplicitAnchor(t *testing.T) {
	env := newTestEnv(t)
	defer env.releaseProvider()
	ch := env.createChat("target-lock-default")
	owner := chatOwner(ch.ID)
	r1 := env.appendRow(ch.ID, "user", "u1", posPtr(1000))
	env.appendRow(ch.ID, "assistant", "a1", posPtr(2000))
	r3 := env.appendRow(ch.ID, "user", "u3", posPtr(3000))
	env.appendRow(ch.ID, "assistant", "a3", posPtr(4000))

	first := env.mustSubmit(owner, "image", map[string]any{"mode": "raw", "prompt": "blocked"}, "lock-default-1")
	if first.JobID == "" {
		t.Fatalf("first image action = %+v, want started job", first)
	}
	waitSignal(t, env.providerStarted, "provider start")
	wantLock := generation.TargetLock{ChatID: ch.ID, Member: "", Turn: r3.ID, Type: "image"}
	view, err := env.gen.GetJob(env.ctx, first.JobID)
	if err != nil {
		t.Fatalf("GetJob: %v", err)
	}
	if view.TargetLock != wantLock {
		t.Fatalf("job target lock = %+v, want %+v", view.TargetLock, wantLock)
	}

	// Explicit anchor equivalent to the default resolves to the same lock.
	_, err = env.submit(owner, "image", map[string]any{
		"mode": "raw", "prompt": "same explicit", "anchor_turn_id": r3.ID,
	}, "lock-default-conflict")
	requireTargetConflict(t, err, first.Action.ID, first.JobID, "image")

	// A distinct explicit anchor does not conflict.
	third, err := env.submit(owner, "image", map[string]any{
		"mode": "raw", "prompt": "distinct", "anchor_turn_id": r1.ID,
	}, "lock-default-distinct")
	if err != nil {
		t.Fatalf("distinct anchor submit: %v", err)
	}
	if third.Replay || third.Action.ID == first.Action.ID || third.Action.State != "queued" {
		t.Fatalf("distinct anchor result = %+v, want queued action", third)
	}

	env.releaseProvider()
	firstAct := env.waitActionTerminal(owner, first.Action.ID)
	if firstAct.State != "done" {
		t.Fatalf("first action = %+v, want done", firstAct)
	}
	thirdAct := env.waitActionTerminal(owner, third.Action.ID)
	if thirdAct.State != "done" {
		t.Fatalf("third action = %+v, want done", thirdAct)
	}

	terminalView, err := env.gen.GetJob(env.ctx, first.JobID)
	if err != nil {
		t.Fatalf("GetJob terminal: %v", err)
	}
	if terminalView.TargetLock != wantLock {
		t.Fatalf("terminal job target lock = %+v, want %+v", terminalView.TargetLock, wantLock)
	}
}

func TestTargetLockVariantGroupRegenerateAndImage(t *testing.T) {
	env := newTestEnv(t)
	defer env.releaseProvider()
	ch := env.createChat("target-lock-variants")
	owner := chatOwner(ch.ID)
	r1 := env.appendRow(ch.ID, "user", "u1", posPtr(1000))
	env.appendRow(ch.ID, "assistant", "a1", posPtr(2000))
	r3 := env.appendRow(ch.ID, "user", "u3", posPtr(3000))
	env.appendRow(ch.ID, "assistant", "a3", posPtr(4000))

	root := env.seedImage(ch.ID, Image{
		ID: "rootimg", Position: 5000, AnchorTurnID: &r3.ID, Status: StatusReady, Prompt: "root",
	}, nil)
	child := env.seedImage(ch.ID, Image{
		ID: "childimg", Position: 6000, VariantOf: root.ID, AnchorTurnID: &r3.ID,
		Status: StatusReady, Prompt: "child",
	}, nil)

	// Blocking regenerate on the child locks the group root and source anchor.
	first := env.mustSubmit(owner, "image.regenerate", map[string]any{"image_id": child.ID}, "lock-var-1")
	if first.JobID == "" {
		t.Fatalf("first regenerate action = %+v, want started job", first)
	}
	waitSignal(t, env.providerStarted, "provider start")
	wantLock := generation.TargetLock{ChatID: ch.ID, Member: root.ID, Turn: r3.ID, Type: "image"}
	view, err := env.gen.GetJob(env.ctx, first.JobID)
	if err != nil {
		t.Fatalf("GetJob: %v", err)
	}
	if view.TargetLock != wantLock {
		t.Fatalf("regenerate job target lock = %+v, want %+v", view.TargetLock, wantLock)
	}

	// Regenerating the root with an equivalent anchor override conflicts.
	_, err = env.submit(owner, "image.regenerate", map[string]any{
		"image_id":  root.ID,
		"overrides": map[string]any{"anchor_turn_id": r3.ID},
	}, "lock-var-conflict-regen")
	requireTargetConflict(t, err, first.Action.ID, first.JobID, "image.regenerate")

	// Image generation variant_of a group member resolves to the same group root.
	_, err = env.submit(owner, "image", map[string]any{
		"mode": "raw", "prompt": "variant image",
		"variant_of": child.ID, "anchor_turn_id": r3.ID,
	}, "lock-var-conflict-image")
	requireTargetConflict(t, err, first.Action.ID, first.JobID, "image.regenerate")

	// A distinct anchor override is allowed and queues behind the running job.
	allowed, err := env.submit(owner, "image.regenerate", map[string]any{
		"image_id":  root.ID,
		"overrides": map[string]any{"anchor_turn_id": r1.ID, "prompt": "distinct"},
	}, "lock-var-distinct")
	if err != nil {
		t.Fatalf("distinct anchor submit: %v", err)
	}
	if allowed.Replay || allowed.Action.ID == first.Action.ID || allowed.Action.State != "queued" {
		t.Fatalf("distinct anchor result = %+v, want queued action", allowed)
	}

	env.releaseProvider()
	firstAct := env.waitActionTerminal(owner, first.Action.ID)
	if firstAct.State != "done" {
		t.Fatalf("first regenerate action = %+v, want done", firstAct)
	}
	allowedAct := env.waitActionTerminal(owner, allowed.Action.ID)
	if allowedAct.State != "done" {
		t.Fatalf("allowed action = %+v, want done", allowedAct)
	}
	allowedView, err := env.gen.GetJob(env.ctx, allowedAct.JobID)
	if err != nil {
		t.Fatalf("GetJob allowed: %v", err)
	}
	wantAllowed := generation.TargetLock{ChatID: ch.ID, Member: root.ID, Turn: r1.ID, Type: "image"}
	if allowedView.TargetLock != wantAllowed {
		t.Fatalf("allowed job target lock = %+v, want %+v", allowedView.TargetLock, wantAllowed)
	}
}
