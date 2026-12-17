package generation

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

func TestTargetLockResolverCanonicalAdmission(t *testing.T) {
	resolver := func(ctx context.Context, tx storage.Tx, owner Owner, typ string, payload map[string]any) (TargetLock, bool, error) {
		if owner.Kind != OwnerChat || typ != "image" {
			return TargetLock{}, false, nil
		}
		prompt, _ := payload["prompt"].(string)
		if prompt == "explode" {
			return TargetLock{}, false, apperr.Validation("bad target", "resolver failed")
		}
		member := ""
		if v, ok := payload["variant_of"].(string); ok {
			if trimmed := strings.TrimSpace(v); trimmed != "" {
				member = "group:" + trimmed
			}
		}
		turn := "latest"
		if a, ok := payload["anchor_turn_id"].(string); ok {
			if trimmed := strings.TrimSpace(a); trimmed != "" {
				turn = trimmed
			}
		}
		return TargetLock{ChatID: owner.ID, Member: member, Turn: turn, Type: "image"}, true, nil
	}
	env := newTestEnv(t, envConfig{targetLockResolver: resolver})
	chatID := env.newChat("target-lock")
	owner := chatOwner(chatID)

	// Resolver errors abort before any action row or job exists.
	err := env.submitErr(SubmitRequest{
		Owner:          owner,
		Type:           "image",
		Payload:        json.RawMessage(`{"mode":"raw","prompt":"explode"}`),
		IdempotencyKey: "tl-err",
	})
	if !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("resolver error = %v, want validation", err)
	}
	if n := chatActionCount(t, env, chatID); n != 0 {
		t.Fatalf("chat_action rows after resolver error = %d, want 0", n)
	}
	env.mgr.mu.Lock()
	jobs, actions := len(env.mgr.jobs), len(env.mgr.actions)
	env.mgr.mu.Unlock()
	if jobs != 0 || actions != 0 {
		t.Fatalf("in-memory state after resolver error: jobs=%d actions=%d", jobs, actions)
	}

	release := make(chan struct{})
	var releaseOnce sync.Once
	unblock := func() { releaseOnce.Do(func() { close(release) }) }
	t.Cleanup(unblock)
	exec := funcExecutor(func(ctx context.Context, job *JobHandle) (map[string]any, error) {
		select {
		case <-release:
			return map[string]any{"ok": true}, nil
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	})
	if err := env.mgr.RegisterExecutor(KindImage, exec); err != nil {
		t.Fatalf("RegisterExecutor: %v", err)
	}

	first := env.mustSubmit(SubmitRequest{
		Owner:          owner,
		Type:           "image",
		Payload:        json.RawMessage(`{"mode":"raw","prompt":"cat"}`),
		IdempotencyKey: "tl-1",
	})
	if first.JobID == "" || first.Action.State != stateRunning {
		t.Fatalf("first submit = %+v, want running job", first)
	}
	wantLock := TargetLock{ChatID: chatID, Member: "", Turn: "latest", Type: "image"}
	view, err := env.mgr.GetJob(context.Background(), first.JobID)
	if err != nil {
		t.Fatalf("GetJob: %v", err)
	}
	if view.TargetLock != wantLock {
		t.Fatalf("job target lock = %+v, want %+v", view.TargetLock, wantLock)
	}

	// Equivalent canonical target conflicts naming the live action/job.
	conflictErr := env.submitErr(SubmitRequest{
		Owner:          owner,
		Type:           "image",
		Payload:        json.RawMessage(`{"mode":"raw","prompt":"dog","anchor_turn_id":" latest "}`),
		IdempotencyKey: "tl-2",
	})
	if !apperr.Is(conflictErr, apperr.CodeConflict) {
		t.Fatalf("equivalent action err = %v, want conflict", conflictErr)
	}
	ae, _ := apperr.From(conflictErr)
	if ae.Details["action_id"] != first.Action.ID || ae.Details["job_id"] != first.JobID || ae.Details["kind"] != "image" {
		t.Fatalf("conflict details = %#v, want live action/job", ae.Details)
	}

	// Distinct canonical target is accepted and queues behind the running job.
	second := env.mustSubmit(SubmitRequest{
		Owner:          owner,
		Type:           "image",
		Payload:        json.RawMessage(`{"mode":"raw","prompt":"bird","anchor_turn_id":"other"}`),
		IdempotencyKey: "tl-3",
	})
	if second.Replay || second.Action.ID == first.Action.ID || second.Action.State != stateQueued || second.JobID != "" {
		t.Fatalf("distinct target submit = %+v, want queued action", second)
	}

	unblock()
	env.waitFor("first target lock action done", func() bool {
		act, err := env.mgr.GetAction(context.Background(), owner, first.Action.ID)
		return err == nil && act.State == stateDone
	})
	env.waitFor("second target lock action done", func() bool {
		act, err := env.mgr.GetAction(context.Background(), owner, second.Action.ID)
		return err == nil && act.State == stateDone
	})
	secondAct, err := env.mgr.GetAction(context.Background(), owner, second.Action.ID)
	if err != nil {
		t.Fatalf("GetAction second: %v", err)
	}
	secondView, err := env.mgr.GetJob(context.Background(), secondAct.JobID)
	if err != nil {
		t.Fatalf("GetJob second: %v", err)
	}
	wantSecond := TargetLock{ChatID: chatID, Member: "", Turn: "other", Type: "image"}
	if secondView.TargetLock != wantSecond {
		t.Fatalf("second job target lock = %+v, want %+v", secondView.TargetLock, wantSecond)
	}
}
