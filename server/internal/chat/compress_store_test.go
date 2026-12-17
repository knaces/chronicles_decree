package chat

import (
	"context"
	"errors"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/compress"
	"chronicles-decree/server/internal/scroll"
)

func TestCompressionLeaseAcquireRefreshConflictRelease(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	created := env.createChat(CreateInput{Name: "Lease"})
	row := env.appendRow(created.ID, RowInput{Role: "assistant", Text: "lease row", Meta: RowMeta{Phase: "reply"}})
	ch, unsub := env.subscribeChanges()
	defer unsub()

	lease, err := env.mgr.AcquireCompressionLease(ctx, created.ID, row.ID, "owner-a", 1000)
	if err != nil {
		t.Fatalf("AcquireCompressionLease: %v", err)
	}
	if lease.TurnID != row.ID || lease.Owner != "owner-a" || lease.Token == "" ||
		lease.GrantedAt != env.nowMs() || lease.ExpiresAt != env.nowMs()+1000 {
		t.Fatalf("lease = %+v", lease)
	}
	if changes := drainChanges(ch); len(changes) != 0 {
		t.Fatalf("acquire published %+v", changes)
	}

	env.clock.Advance(100 * time.Millisecond)
	refreshed, err := env.mgr.AcquireCompressionLease(ctx, created.ID, row.ID, "owner-a", 500)
	if err != nil {
		t.Fatalf("refresh lease: %v", err)
	}
	if refreshed.Token == lease.Token || refreshed.GrantedAt != env.nowMs() || refreshed.ExpiresAt != env.nowMs()+500 {
		t.Fatalf("refreshed lease = %+v (old %+v)", refreshed, lease)
	}

	if _, err := env.mgr.AcquireCompressionLease(ctx, created.ID, row.ID, "owner-b", 500); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("conflicting owner err = %v, want conflict", err)
	} else {
		ae, _ := apperr.From(err)
		current, ok := ae.Details["current"].(compress.Lease)
		if !ok || current.Token != refreshed.Token || current.Owner != "owner-a" {
			t.Fatalf("conflict current = %#v", ae.Details["current"])
		}
	}
	if changes := drainChanges(ch); len(changes) != 0 {
		t.Fatalf("refresh/conflict published %+v", changes)
	}

	// Wrong token release is a no-op; correct token removes the lease.
	if err := env.mgr.ReleaseCompressionLease(ctx, created.ID, row.ID, "wrong-token"); err != nil {
		t.Fatalf("ReleaseCompressionLease wrong token: %v", err)
	}
	if !env.leaseExists(created.ID, row.ID) {
		t.Fatal("wrong token release removed lease")
	}
	if err := env.mgr.ReleaseCompressionLease(ctx, created.ID, row.ID, refreshed.Token); err != nil {
		t.Fatalf("ReleaseCompressionLease: %v", err)
	}
	if env.leaseExists(created.ID, row.ID) {
		t.Fatal("lease still present after release")
	}
	if changes := drainChanges(ch); len(changes) != 0 {
		t.Fatalf("release published %+v", changes)
	}

	// Expired lease can be acquired by another owner.
	short, err := env.mgr.AcquireCompressionLease(ctx, created.ID, row.ID, "owner-a", 50)
	if err != nil {
		t.Fatalf("short lease: %v", err)
	}
	env.clock.Advance(100 * time.Millisecond)
	if next, err := env.mgr.AcquireCompressionLease(ctx, created.ID, row.ID, "owner-b", 500); err != nil || next.Owner != "owner-b" || next.Token == short.Token {
		t.Fatalf("expired lease acquire = %+v, %v", next, err)
	}

	// Validation and missing chat errors propagate.
	if _, err := env.mgr.AcquireCompressionLease(ctx, created.ID, row.ID, "owner-a", 0); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("zero ttl err = %v, want validation", err)
	}
	if _, err := env.mgr.AcquireCompressionLease(ctx, "missing-chat", row.ID, "owner-a", 1000); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing chat acquire err = %v, want not_found", err)
	}
	if err := env.mgr.ReleaseCompressionLease(ctx, "missing-chat", row.ID, "tok"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing chat release err = %v, want not_found", err)
	}
}

func TestCompressionLeaseRequiresCommittedTurn(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	created := env.createChat(CreateInput{Name: "LeaseRows"})
	_, err := env.mgr.AcquireCompressionLease(ctx, created.ID, "missing-turn", "owner-a", 1000)
	if !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("AcquireCompressionLease missing turn err = %v, want not_found", err)
	}
	if ae, _ := apperr.From(err); ae.Message != "turn not found" {
		t.Fatalf("missing turn message = %q, want turn not found", ae.Message)
	}
	if env.leaseExists(created.ID, "missing-turn") {
		t.Fatal("missing-turn acquire created a lease row")
	}
}

func TestCompressScanAndClearWrappersLockOrderAndMissing(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	created := env.createChat(CreateInput{Name: "Wrappers"})
	user := env.appendRow(created.ID, RowInput{Role: "user", Text: "user text long enough", Position: posPtr(0)})
	assistant := env.appendRow(created.ID, RowInput{Role: "assistant", Text: "assistant reply long enough", Position: posPtr(1000), Meta: RowMeta{Phase: "reply"}})
	filesBefore := len(env.chatFiles())

	// Holding a session blocks both wrappers until the context ends.
	held, err := env.store.Acquire(ctx, created.ID)
	if err != nil {
		t.Fatalf("Acquire held: %v", err)
	}
	waitCtx, cancel := context.WithTimeout(ctx, 40*time.Millisecond)
	_, scanErr := env.mgr.ScanCompressed(waitCtx, created.ID, compress.ScanPolicy{})
	cancel()
	if !errors.Is(scanErr, context.DeadlineExceeded) {
		held.Release()
		t.Fatalf("ScanCompressed while session held err = %v, want deadline", scanErr)
	}
	waitCtx2, cancel2 := context.WithTimeout(ctx, 40*time.Millisecond)
	_, clearErr := env.mgr.ClearCompressed(waitCtx2, created.ID, user.ID)
	cancel2()
	if !errors.Is(clearErr, context.DeadlineExceeded) {
		held.Release()
		t.Fatalf("ClearCompressed while session held err = %v, want deadline", clearErr)
	}
	held.Release()

	// Scan correctness through the wrapper.
	cands, err := env.mgr.ScanCompressed(ctx, created.ID, compress.ScanPolicy{KeepTurns: 1, MinChars: 4})
	if err != nil {
		t.Fatalf("ScanCompressed: %v", err)
	}
	if len(cands) != 1 || cands[0].TurnID != user.ID || cands[0].Position != int(user.Position) || cands[0].Leased {
		t.Fatalf("ScanCompressed candidates = %+v, want user row only", cands)
	}
	if cands, err := env.mgr.ScanCompressed(ctx, created.ID, compress.ScanPolicy{}); err != nil || len(cands) != 2 {
		t.Fatalf("ScanCompressed all = %+v, %v; want 2", cands, err)
	}

	// Missing chat and registered-but-missing-file return NotFound without
	// creating files.
	if _, err := env.mgr.ScanCompressed(ctx, "missing-chat", compress.ScanPolicy{}); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("ScanCompressed missing chat err = %v, want not_found", err)
	}
	if _, err := env.mgr.ClearCompressed(ctx, "missing-chat", user.ID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("ClearCompressed missing chat err = %v, want not_found", err)
	}
	ghost := env.createChat(CreateInput{Name: "Ghost"})
	ghostPath, _ := env.store.Path(ghost.ID)
	if err := env.store.Delete(ctx, ghost.ID); err != nil {
		t.Fatalf("store.Delete ghost: %v", err)
	}
	filesBefore = len(env.chatFiles())
	if _, err := env.mgr.ScanCompressed(ctx, ghost.ID, compress.ScanPolicy{}); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("ScanCompressed missing file err = %v, want not_found", err)
	}
	if _, err := env.mgr.ClearCompressed(ctx, ghost.ID, user.ID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("ClearCompressed missing file err = %v, want not_found", err)
	}
	if fileExists(ghostPath) || len(env.chatFiles()) != filesBefore {
		t.Fatal("compress wrappers recreated a missing chat database file")
	}

	// Clear compresses state + lease, reports changed=true and publishes once;
	// repeats and empty compressed rows are no-ops with no publish.
	lease, err := env.mgr.AcquireCompressionLease(ctx, created.ID, user.ID, "owner-a", 5000)
	if err != nil {
		t.Fatalf("AcquireCompressionLease: %v", err)
	}
	if written, err := env.mgr.WriteCompressed(ctx, created.ID, user.ID, user.Text, "short compressed", lease.Token, ""); err != nil || !written {
		t.Fatalf("WriteCompressed = %v, %v", written, err)
	}
	emptyRow := env.appendRow(created.ID, RowInput{Role: "assistant", Text: "no compression", Position: posPtr(2000), Meta: RowMeta{Phase: "reply"}})
	ch, unsub := env.subscribeChanges()
	defer unsub()
	changed, err := env.mgr.ClearCompressed(ctx, created.ID, user.ID)
	if err != nil || !changed {
		t.Fatalf("ClearCompressed = %v, %v; want true, nil", changed, err)
	}
	got := env.chatRowInDB(created.ID, user.ID)
	if got.CompressedText != "" || got.CompressedAt != 0 || got.CompressedModel != "" {
		t.Fatalf("compressed columns not cleared: %+v", got)
	}
	if env.leaseExists(created.ID, user.ID) {
		t.Fatal("ClearCompressed did not revoke lease")
	}
	changes := drainChanges(ch)
	if len(changes) != 1 || changes[0].Kind != scroll.ChangeCompression ||
		changes[0].ChatID != created.ID || changes[0].OldestTouched != user.ID || changes[0].RefID != user.ID {
		t.Fatalf("ClearCompressed changes = %+v", changes)
	}
	if changed, err := env.mgr.ClearCompressed(ctx, created.ID, user.ID); err != nil || changed {
		t.Fatalf("ClearCompressed repeat = %v, %v; want false, nil", changed, err)
	}
	if changed, err := env.mgr.ClearCompressed(ctx, created.ID, "missing-turn"); err != nil || changed {
		t.Fatalf("ClearCompressed missing turn = %v, %v; want false, nil", changed, err)
	}
	if changed, err := env.mgr.ClearCompressed(ctx, created.ID, emptyRow.ID); err != nil || changed {
		t.Fatalf("ClearCompressed empty compressed row = %v, %v; want false, nil", changed, err)
	}
	if chgs := drainChanges(ch); len(chgs) != 0 {
		t.Fatalf("no-op ClearCompressed published %+v", chgs)
	}
	_ = assistant
	_ = filesBefore
}

func TestWriteCompressedCASAndPublish(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	created := env.createChat(CreateInput{Name: "Write"})
	row := env.appendRow(created.ID, RowInput{Role: "assistant", Text: "source text", Meta: RowMeta{Phase: "reply"}})
	ch, unsub := env.subscribeChanges()
	defer unsub()

	lease, err := env.mgr.AcquireCompressionLease(ctx, created.ID, row.ID, "owner-a", 5000)
	if err != nil {
		t.Fatalf("AcquireCompressionLease: %v", err)
	}
	if changes := drainChanges(ch); len(changes) != 0 {
		t.Fatalf("acquire published %+v", changes)
	}
	env.clock.Advance(100 * time.Millisecond)
	written, err := env.mgr.WriteCompressed(ctx, created.ID, row.ID, row.Text, "compressed body", lease.Token, "provider-model")
	if err != nil || !written {
		t.Fatalf("WriteCompressed = %v, %v; want true, nil", written, err)
	}
	got := env.chatRowInDB(created.ID, row.ID)
	if got.CompressedText != "compressed body" || got.CompressedAt != env.nowMs() ||
		got.CompressedModel != "provider-model" || got.UpdatedAt != env.nowMs() || got.Revision != row.Revision+1 {
		t.Fatalf("compressed row = %+v", got)
	}
	changes := drainChanges(ch)
	if len(changes) != 1 || changes[0].Kind != scroll.ChangeCompression ||
		changes[0].ChatID != created.ID || changes[0].OldestTouched != row.ID || changes[0].RefID != row.ID {
		t.Fatalf("changes = %+v", changes)
	}

	// Already compressed: no-op false, no publish.
	if written, err := env.mgr.WriteCompressed(ctx, created.ID, row.ID, row.Text, "again", lease.Token, ""); err != nil || written {
		t.Fatalf("already compressed write = %v, %v; want false, nil", written, err)
	}
	if changes := drainChanges(ch); len(changes) != 0 {
		t.Fatalf("already compressed published %+v", changes)
	}

	// Stale source after a revisioned text edit: no-op false, no publish.
	staleRow := env.appendRow(created.ID, RowInput{Role: "assistant", Text: "original", Meta: RowMeta{Phase: "reply"}})
	drainChanges(ch)
	env.directRowEdit(created.ID, staleRow.ID, "edited", true)
	if written, err := env.mgr.WriteCompressed(ctx, created.ID, staleRow.ID, "original", "compressed", "", ""); err != nil || written {
		t.Fatalf("stale write = %v, %v; want false, nil", written, err)
	}
	if after := env.chatRowInDB(created.ID, staleRow.ID); after.CompressedText != "" {
		t.Fatalf("stale row compressed_text = %q", after.CompressedText)
	}
	if changes := drainChanges(ch); len(changes) != 0 {
		t.Fatalf("stale published %+v", changes)
	}

	// Active lease without the matching token: no-op false, no publish.
	leasedRow := env.appendRow(created.ID, RowInput{Role: "assistant", Text: "leased source", Meta: RowMeta{Phase: "reply"}})
	drainChanges(ch)
	if _, err := env.mgr.AcquireCompressionLease(ctx, created.ID, leasedRow.ID, "owner-a", 5000); err != nil {
		t.Fatalf("lease leasedRow: %v", err)
	}
	if written, err := env.mgr.WriteCompressed(ctx, created.ID, leasedRow.ID, leasedRow.Text, "blocked", "", ""); err != nil || written {
		t.Fatalf("no-token leased write = %v, %v; want false, nil", written, err)
	}
	if written, err := env.mgr.WriteCompressed(ctx, created.ID, leasedRow.ID, leasedRow.Text, "blocked", "wrong", ""); err != nil || written {
		t.Fatalf("wrong-token leased write = %v, %v; want false, nil", written, err)
	}
	if after := env.chatRowInDB(created.ID, leasedRow.ID); after.CompressedText != "" {
		t.Fatalf("leased row compressed_text = %q", after.CompressedText)
	}
	if changes := drainChanges(ch); len(changes) != 0 {
		t.Fatalf("leased no-op published %+v", changes)
	}

	// No lease + no token is allowed by compress and publishes once.
	noLeaseRow := env.appendRow(created.ID, RowInput{Role: "assistant", Text: "no lease source", Meta: RowMeta{Phase: "reply"}})
	drainChanges(ch)
	if written, err := env.mgr.WriteCompressed(ctx, created.ID, noLeaseRow.ID, noLeaseRow.Text, "unleased compressed", "", ""); err != nil || !written {
		t.Fatalf("unleased write = %v, %v; want true, nil", written, err)
	}
	changes = drainChanges(ch)
	if len(changes) != 1 || changes[0].Kind != scroll.ChangeCompression || changes[0].RefID != noLeaseRow.ID {
		t.Fatalf("unleased changes = %+v", changes)
	}
	if got := env.chatRowInDB(created.ID, noLeaseRow.ID); got.CompressedModel != "" {
		t.Fatalf("empty model compressed_model = %q, want empty", got.CompressedModel)
	}

	// Unknown turn and chat errors propagate; validation errors propagate.
	if _, err := env.mgr.WriteCompressed(ctx, created.ID, "missing-turn", "src", "text", "", ""); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("unknown turn err = %v, want not_found", err)
	} else {
		ae, _ := apperr.From(err)
		if ae.Message != "turn not found" {
			t.Fatalf("unknown turn message = %q", ae.Message)
		}
	}
	if _, err := env.mgr.WriteCompressed(ctx, "missing-chat", row.ID, row.Text, "text", "", ""); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("unknown chat err = %v, want not_found", err)
	}
	if _, err := env.mgr.WriteCompressed(ctx, created.ID, noLeaseRow.ID, noLeaseRow.Text, "", "", ""); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("empty text err = %v, want validation", err)
	}
}
