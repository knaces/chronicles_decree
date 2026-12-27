package chat

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/notify"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

type testClock struct {
	mu  sync.Mutex
	now time.Time
}

func newTestClock() *testClock {
	return &testClock{now: time.UnixMilli(1700000000000)}
}

func (c *testClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *testClock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

func insertProbeRow(t *testing.T, db *storage.DB, id string) {
	t.Helper()
	ctx := context.Background()
	if err := db.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx,
			`INSERT INTO chat_row (id, position, role, created_at, updated_at) VALUES (?, 0, 'user', 1, 1)`,
			id)
		return err
	}); err != nil {
		t.Fatalf("insert chat_row %q: %v", id, err)
	}
}

func countRows(t *testing.T, db *storage.DB) int {
	t.Helper()
	ctx := context.Background()
	var count int
	if err := db.Read(ctx, func(tx storage.Tx) error {
		return tx.QueryRow(ctx, `SELECT COUNT(*) FROM chat_row`).Scan(&count)
	}); err != nil {
		t.Fatalf("count chat_row: %v", err)
	}
	return count
}

func waitEntryRefs(t *testing.T, s *Store, chatID string, want int) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for {
		s.mu.Lock()
		e := s.entries[chatID]
		got := 0
		if e != nil {
			got = e.refs
		}
		s.mu.Unlock()
		if got == want {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("entry %q refs = %d, want %d", chatID, got, want)
		}
		runtime.Gosched()
	}
}

type acquireResult struct {
	sess *Session
	err  error
}

func recvAcquire(t *testing.T, ch <-chan acquireResult) acquireResult {
	t.Helper()
	select {
	case r := <-ch:
		return r
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for Acquire result")
		return acquireResult{}
	}
}

func recvErr(t *testing.T, ch <-chan error) error {
	t.Helper()
	select {
	case err := <-ch:
		return err
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for Delete/Snapshot result")
		return nil
	}
}

func TestPathValidation(t *testing.T) {
	dir := t.TempDir()
	s := NewStore(dir, StoreOptions{})
	valid := []string{"a", "chat-1", "A_b.c", "a..b", "x"}
	for _, id := range valid {
		got, err := s.Path(id)
		if err != nil {
			t.Errorf("Path(%q) error = %v", id, err)
			continue
		}
		want := filepath.Join(dir, "Chat_"+id+".db")
		if got != want {
			t.Errorf("Path(%q) = %q, want %q", id, got, want)
		}
	}
	invalid := []string{"", ".", "..", ".hidden", "trail.", "a/b", `a\b`, "a:b", "a\x00b", "a b", "é"}
	for _, id := range invalid {
		if _, err := s.Path(id); !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("Path(%q) = %v, want validation error", id, err)
		}
		if _, err := s.Acquire(context.Background(), id); !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("Acquire(%q) = %v, want validation error", id, err)
		}
	}
}

func TestStoreLazyOpenMigratesChatSchemaAndReusesHandle(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	clock := newTestClock()
	s := NewStore(dir, StoreOptions{IdleTTL: time.Hour, Clock: clock.Now})
	t.Cleanup(func() { _ = s.Close() })

	path, err := s.Path("chat-1")
	if err != nil {
		t.Fatalf("Path: %v", err)
	}
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("chat file exists before Acquire: %v", err)
	}

	sess, err := s.Acquire(ctx, "chat-1")
	if err != nil {
		t.Fatalf("Acquire: %v", err)
	}
	if sess.ChatID != "chat-1" || sess.DB == nil {
		t.Fatalf("session = %+v", sess)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("chat file after Acquire: %v", err)
	}
	version, err := storage.SchemaVersion(ctx, path)
	if err != nil || version != 16 {
		t.Fatalf("SchemaVersion = %d, %v; want 16", version, err)
	}
	insertProbeRow(t, sess.DB, "probe")
	if got := countRows(t, sess.DB); got != 1 {
		t.Fatalf("rows = %d, want 1", got)
	}
	firstDB := sess.DB
	sess.Release()
	sess.Release() // idempotent

	sess2, err := s.Acquire(ctx, "chat-1")
	if err != nil {
		t.Fatalf("second Acquire: %v", err)
	}
	if sess2.DB != firstDB {
		t.Fatalf("handle changed while open and not idle")
	}
	if got := countRows(t, sess2.DB); got != 1 {
		t.Fatalf("rows after reacquire = %d, want 1", got)
	}
	sess2.Release()
}

func TestAcquireSerializesSameChatAndAllowsDifferentChat(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	clock := newTestClock()
	s := NewStore(dir, StoreOptions{IdleTTL: time.Hour, Clock: clock.Now})
	t.Cleanup(func() { _ = s.Close() })

	sess1, err := s.Acquire(ctx, "shared")
	if err != nil {
		t.Fatalf("first Acquire: %v", err)
	}

	started := make(chan struct{})
	result := make(chan acquireResult, 1)
	go func() {
		close(started)
		sess, err := s.Acquire(ctx, "shared")
		result <- acquireResult{sess, err}
	}()
	<-started
	waitEntryRefs(t, s, "shared", 2)

	select {
	case r := <-result:
		t.Fatalf("second Acquire returned while first session held: %+v", r)
	default:
	}

	other, err := s.Acquire(ctx, "other")
	if err != nil {
		t.Fatalf("Acquire different chat: %v", err)
	}
	if other.DB == sess1.DB {
		t.Fatal("different chats share a handle")
	}
	other.Release()

	select {
	case r := <-result:
		t.Fatalf("second Acquire returned before release: %+v", r)
	default:
	}

	sess1.Release()
	r := recvAcquire(t, result)
	if r.err != nil {
		t.Fatalf("second Acquire after release: %v", r.err)
	}
	if r.sess.DB != sess1.DB {
		t.Fatal("second Acquire opened a different handle for the same open chat")
	}
	r.sess.Release()
}

func TestAcquireCancelsWhileWaitingForChatLock(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	clock := newTestClock()
	s := NewStore(dir, StoreOptions{IdleTTL: time.Hour, Clock: clock.Now})
	t.Cleanup(func() { _ = s.Close() })

	sess, err := s.Acquire(ctx, "shared")
	if err != nil {
		t.Fatalf("Acquire: %v", err)
	}

	waitCtx, cancel := context.WithCancel(ctx)
	done := make(chan error, 1)
	go func() {
		_, err := s.Acquire(waitCtx, "shared")
		done <- err
	}()
	waitEntryRefs(t, s, "shared", 2)
	cancel()
	if err := recvErr(t, done); !errors.Is(err, context.Canceled) {
		t.Fatalf("Acquire canceled error = %v, want context.Canceled", err)
	}
	sess.Release()
}

func TestIdleSweepClosesAndReopensPreservingData(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	clock := newTestClock()
	s := NewStore(dir, StoreOptions{IdleTTL: time.Hour, Clock: clock.Now})
	t.Cleanup(func() { _ = s.Close() })

	sess, err := s.Acquire(ctx, "idle")
	if err != nil {
		t.Fatalf("Acquire idle: %v", err)
	}
	insertProbeRow(t, sess.DB, "probe-idle")
	oldDB := sess.DB
	sess.Release()

	// Just before TTL: not swept.
	clock.Advance(time.Hour - time.Millisecond)
	trigger, err := s.Acquire(ctx, "trigger1")
	if err != nil {
		t.Fatalf("Acquire trigger1: %v", err)
	}
	trigger.Release()
	s.mu.Lock()
	_, present := s.entries["idle"]
	s.mu.Unlock()
	if !present {
		t.Fatal("idle chat swept before IdleTTL elapsed")
	}

	// Pin another chat across TTL expiry; it must survive the sweep.
	busy, err := s.Acquire(ctx, "busy")
	if err != nil {
		t.Fatalf("Acquire busy: %v", err)
	}
	clock.Advance(2 * time.Millisecond)
	trigger2, err := s.Acquire(ctx, "trigger2")
	if err != nil {
		t.Fatalf("Acquire trigger2: %v", err)
	}
	s.mu.Lock()
	_, idlePresent := s.entries["idle"]
	_, busyPresent := s.entries["busy"]
	s.mu.Unlock()
	if idlePresent {
		t.Fatal("idle chat was not swept after IdleTTL")
	}
	if !busyPresent {
		t.Fatal("pinned chat was swept")
	}
	trigger2.Release()

	if err := oldDB.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx,
			`INSERT INTO chat_row (id, position, role, created_at, updated_at) VALUES ('after-close', 1, 'user', 1, 1)`)
		return err
	}); err == nil {
		t.Fatal("idle handle still usable after sweep")
	}

	sess2, err := s.Acquire(ctx, "idle")
	if err != nil {
		t.Fatalf("reopen idle: %v", err)
	}
	if sess2.DB == oldDB {
		t.Fatal("swept chat reopened with old handle")
	}
	if got := countRows(t, sess2.DB); got != 1 {
		t.Fatalf("rows after reopen = %d, want 1", got)
	}
	sess2.Release()
	busy.Release()
}

func TestIdleTTLDisabledKeepsHandle(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	clock := newTestClock()
	s := NewStore(dir, StoreOptions{IdleTTL: 0, Clock: clock.Now})
	t.Cleanup(func() { _ = s.Close() })

	sess, err := s.Acquire(ctx, "chat")
	if err != nil {
		t.Fatalf("Acquire: %v", err)
	}
	insertProbeRow(t, sess.DB, "probe")
	firstDB := sess.DB
	sess.Release()

	clock.Advance(24 * time.Hour)
	sess2, err := s.Acquire(ctx, "chat")
	if err != nil {
		t.Fatalf("reacquire: %v", err)
	}
	if sess2.DB != firstDB {
		t.Fatal("IdleTTL <= 0 must disable idle close")
	}
	sess2.Release()
}

func TestSnapshotOpenHandle(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	clock := newTestClock()
	s := NewStore(dir, StoreOptions{IdleTTL: time.Hour, Clock: clock.Now})
	t.Cleanup(func() { _ = s.Close() })

	path, _ := s.Path("open-chat")
	sess, err := s.Acquire(ctx, "open-chat")
	if err != nil {
		t.Fatalf("Acquire: %v", err)
	}
	insertProbeRow(t, sess.DB, "probe-open")
	sess.Release() // handle remains open

	dest := filepath.Join(t.TempDir(), "snapshots", "Chat_open-chat.db")
	if err := s.Snapshot(ctx, "open-chat", path, dest); err != nil {
		t.Fatalf("Snapshot open handle: %v", err)
	}
	destDB, err := storage.Open(ctx, dest, storage.Chat)
	if err != nil {
		t.Fatalf("open snapshot: %v", err)
	}
	if got := countRows(t, destDB); got != 1 {
		t.Fatalf("snapshot rows = %d, want 1", got)
	}
	if err := destDB.Close(); err != nil {
		t.Fatalf("close snapshot: %v", err)
	}
	s.mu.Lock()
	e := s.entries["open-chat"]
	open := e != nil && e.db != nil
	s.mu.Unlock()
	if !open {
		t.Fatal("Snapshot closed the live handle")
	}
}

func TestSnapshotWaitsForActiveSession(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	clock := newTestClock()
	s := NewStore(dir, StoreOptions{IdleTTL: time.Hour, Clock: clock.Now})
	t.Cleanup(func() { _ = s.Close() })

	path, _ := s.Path("held-chat")
	sess, err := s.Acquire(ctx, "held-chat")
	if err != nil {
		t.Fatalf("Acquire: %v", err)
	}
	insertProbeRow(t, sess.DB, "probe-held")

	dest := filepath.Join(t.TempDir(), "held-snap.db")
	started := make(chan struct{})
	done := make(chan error, 1)
	go func() {
		close(started)
		done <- s.Snapshot(ctx, "held-chat", path, dest)
	}()
	<-started
	waitEntryRefs(t, s, "held-chat", 2)
	select {
	case err := <-done:
		t.Fatalf("Snapshot returned while session held: %v", err)
	default:
	}
	sess.Release()

	if err := recvErr(t, done); err != nil {
		t.Fatalf("Snapshot after release: %v", err)
	}
	destDB, err := storage.Open(ctx, dest, storage.Chat)
	if err != nil {
		t.Fatalf("open snapshot: %v", err)
	}
	defer destDB.Close()
	if got := countRows(t, destDB); got != 1 {
		t.Fatalf("snapshot rows = %d, want 1", got)
	}
}

func TestSnapshotClosedHandleCopiesFileSidecarsAndRejectsNonRegular(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	clock := newTestClock()
	s := NewStore(dir, StoreOptions{IdleTTL: time.Hour, Clock: clock.Now})
	t.Cleanup(func() { _ = s.Close() })

	path, _ := s.Path("closed-chat")
	db, err := storage.Open(ctx, path, storage.Chat)
	if err != nil {
		t.Fatalf("open chat db: %v", err)
	}
	insertProbeRow(t, db, "probe-closed")
	if err := db.Close(); err != nil {
		t.Fatalf("close chat db: %v", err)
	}

	dest := filepath.Join(t.TempDir(), "out", "Chat_closed-chat.db")
	if err := s.Snapshot(ctx, "closed-chat", path, dest); err != nil {
		t.Fatalf("Snapshot closed handle: %v", err)
	}
	destDB, err := storage.Open(ctx, dest, storage.Chat)
	if err != nil {
		t.Fatalf("open snapshot: %v", err)
	}
	if got := countRows(t, destDB); got != 1 {
		t.Fatalf("snapshot rows = %d, want 1", got)
	}
	if err := destDB.Close(); err != nil {
		t.Fatalf("close snapshot: %v", err)
	}

	// A closed-handle snapshot with real WAL sidecars produces one
	// self-contained file containing committed WAL rows and no sidecars.
	walDB, err := storage.Open(ctx, path, storage.Chat)
	if err != nil {
		t.Fatalf("reopen chat db: %v", err)
	}
	insertProbeRow(t, walDB, "probe-wal")
	dest2 := filepath.Join(t.TempDir(), "out2", "Chat_closed-chat.db")
	if err := s.Snapshot(ctx, "closed-chat", path, dest2); err != nil {
		_ = walDB.Close()
		t.Fatalf("Snapshot with WAL: %v", err)
	}
	if err := walDB.Close(); err != nil {
		t.Fatalf("close WAL chat db: %v", err)
	}
	for _, suffix := range []string{"-wal", "-shm"} {
		if _, err := os.Stat(dest2 + suffix); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("snapshot sidecar %s present: %v", suffix, err)
		}
	}
	dest2DB, err := storage.Open(ctx, dest2, storage.Chat)
	if err != nil {
		t.Fatalf("open WAL snapshot: %v", err)
	}
	if got := countRows(t, dest2DB); got != 2 {
		t.Fatalf("WAL snapshot rows = %d, want 2", got)
	}
	if err := dest2DB.Close(); err != nil {
		t.Fatalf("close WAL snapshot: %v", err)
	}

	// Missing source returns nil.
	missingPath, _ := s.Path("missing-chat")
	missingDest := filepath.Join(t.TempDir(), "missing.db")
	if err := s.Snapshot(ctx, "missing-chat", missingPath, missingDest); err != nil {
		t.Fatalf("Snapshot missing source = %v, want nil", err)
	}
	if _, err := os.Stat(missingDest); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("missing snapshot created destination: %v", err)
	}

	// Non-regular source is rejected.
	badPath, _ := s.Path("bad-chat")
	if err := os.Mkdir(badPath, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := s.Snapshot(ctx, "bad-chat", badPath, filepath.Join(t.TempDir(), "bad.db")); err == nil {
		t.Fatal("Snapshot non-regular source = nil, want error")
	}
}

func TestDeleteWaitsForLockRemovesFilesAndIsIdempotent(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	clock := newTestClock()
	s := NewStore(dir, StoreOptions{IdleTTL: time.Hour, Clock: clock.Now})
	t.Cleanup(func() { _ = s.Close() })

	path, _ := s.Path("del-wait")
	sess, err := s.Acquire(ctx, "del-wait")
	if err != nil {
		t.Fatalf("Acquire: %v", err)
	}
	insertProbeRow(t, sess.DB, "probe-del")
	oldDB := sess.DB

	done := make(chan error, 1)
	started := make(chan struct{})
	go func() {
		close(started)
		done <- s.Delete(ctx, "del-wait")
	}()
	<-started
	waitEntryRefs(t, s, "del-wait", 2)
	select {
	case err := <-done:
		t.Fatalf("Delete returned while session held: %v", err)
	default:
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("Delete removed files while session held: %v", err)
	}

	sess.Release()
	if err := recvErr(t, done); err != nil {
		t.Fatalf("Delete after release: %v", err)
	}
	for _, p := range []string{path, path + "-wal", path + "-shm"} {
		if _, err := os.Stat(p); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("file %q remains after Delete: %v", p, err)
		}
	}
	if err := oldDB.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx,
			`INSERT INTO chat_row (id, position, role, created_at, updated_at) VALUES ('after-del', 1, 'user', 1, 1)`)
		return err
	}); err == nil {
		t.Fatal("deleted handle still usable")
	}
	s.mu.Lock()
	_, present := s.entries["del-wait"]
	s.mu.Unlock()
	if present {
		t.Fatal("deleted chat entry still present")
	}

	if err := s.Delete(ctx, "del-wait"); err != nil {
		t.Fatalf("second Delete (idempotent) = %v", err)
	}

	sess2, err := s.Acquire(ctx, "del-wait")
	if err != nil {
		t.Fatalf("reopen after delete: %v", err)
	}
	if got := countRows(t, sess2.DB); got != 0 {
		t.Fatalf("reopened deleted chat rows = %d, want 0", got)
	}
	insertProbeRow(t, sess2.DB, "fresh")
	sess2.Release()
}

func TestStoreCloseClosesHandlesAndIsIdempotent(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	clock := newTestClock()
	s := NewStore(dir, StoreOptions{IdleTTL: time.Hour, Clock: clock.Now})

	path, _ := s.Path("close-chat")
	sess, err := s.Acquire(ctx, "close-chat")
	if err != nil {
		t.Fatalf("Acquire: %v", err)
	}
	insertProbeRow(t, sess.DB, "probe-close")

	if err := s.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if err := sess.DB.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx,
			`INSERT INTO chat_row (id, position, role, created_at, updated_at) VALUES ('after-close', 1, 'user', 1, 1)`)
		return err
	}); err == nil {
		t.Fatal("handle still usable after Close")
	}
	sess.Release() // safe after Close

	if _, err := s.Acquire(ctx, "close-chat"); err == nil {
		t.Fatal("Acquire after Close = nil, want error")
	}
	if err := s.Close(); err != nil {
		t.Fatalf("second Close = %v, want nil", err)
	}

	raw, err := storage.Open(ctx, path, storage.Chat)
	if err != nil {
		t.Fatalf("reopen closed chat file: %v", err)
	}
	if got := countRows(t, raw); got != 1 {
		t.Fatalf("checkpointed rows = %d, want 1", got)
	}
	if err := raw.Close(); err != nil {
		t.Fatal(err)
	}
}

func TestAcquireExistingRequiresFileAndSerializes(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	clock := newTestClock()
	s := NewStore(dir, StoreOptions{IdleTTL: time.Hour, Clock: clock.Now})
	t.Cleanup(func() { _ = s.Close() })

	if _, err := s.AcquireExisting(ctx, "bad/id"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("AcquireExisting invalid id err = %v, want validation", err)
	}
	if _, err := AcquireExisting(ctx, nil, "chat-1"); err == nil {
		t.Fatal("AcquireExisting nil store = nil, want error")
	}
	path, _ := s.Path("missing-chat")
	if sess, err := s.AcquireExisting(ctx, "missing-chat"); sess != nil || !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("AcquireExisting missing file = %+v, %v; want not_found", sess, err)
	} else if ae, _ := apperr.From(err); ae.Message != "chat data not found" {
		t.Fatalf("missing file message = %q", ae.Message)
	}
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("AcquireExisting created missing chat file: %v", err)
	}
	s.mu.Lock()
	_, lingering := s.entries["missing-chat"]
	s.mu.Unlock()
	if lingering {
		t.Fatal("AcquireExisting left placeholder entry after missing file")
	}

	// Existing file opens; illegal reentrant acquire blocks on the same
	// per-chat operation lock until release.
	base, err := s.Acquire(ctx, "existing-chat")
	if err != nil {
		t.Fatalf("Acquire base: %v", err)
	}
	insertProbeRow(t, base.DB, "probe")
	base.Release()
	existingPath, _ := s.Path("existing-chat")
	if _, err := os.Stat(existingPath); err != nil {
		t.Fatalf("base file missing: %v", err)
	}
	held, err := AcquireExisting(ctx, s, "existing-chat")
	if err != nil {
		t.Fatalf("AcquireExisting: %v", err)
	}
	waitCtx, cancel := context.WithTimeout(ctx, 40*time.Millisecond)
	blocked, blockedErr := s.AcquireExisting(waitCtx, "existing-chat")
	cancel()
	if blocked != nil {
		blocked.Release()
		t.Fatal("reentrant AcquireExisting returned session while lock held")
	}
	if !errors.Is(blockedErr, context.DeadlineExceeded) {
		t.Fatalf("reentrant AcquireExisting err = %v, want deadline", blockedErr)
	}
	held.Release()
	after, err := s.AcquireExisting(ctx, "existing-chat")
	if err != nil {
		t.Fatalf("AcquireExisting after release: %v", err)
	}
	if got := countRows(t, after.DB); got != 1 {
		t.Fatalf("acquire-existing rows = %d, want 1", got)
	}
	after.Release()
}

func TestSnapshotClosedBranchSerializesWithLazyOpen(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	clock := newTestClock()
	s := NewStore(dir, StoreOptions{IdleTTL: time.Hour, Clock: clock.Now})
	t.Cleanup(func() { _ = s.Close() })

	for i := 0; i < 20; i++ {
		id := "race-chat-" + string(rune('a'+i))
		path, err := s.Path(id)
		if err != nil {
			t.Fatalf("Path: %v", err)
		}
		db, err := storage.Open(ctx, path, storage.Chat)
		if err != nil {
			t.Fatalf("prepare chat %s: %v", id, err)
		}
		insertProbeRow(t, db, "probe-"+id)
		if err := db.Close(); err != nil {
			t.Fatalf("close prepare chat %s: %v", id, err)
		}
		dest := filepath.Join(t.TempDir(), "snap-"+id+".db")
		start := make(chan struct{})
		snapDone := make(chan error, 1)
		acqDone := make(chan acquireResult, 1)
		go func() {
			<-start
			snapDone <- s.Snapshot(ctx, id, path, dest)
		}()
		go func() {
			<-start
			sess, err := s.Acquire(ctx, id)
			acqDone <- acquireResult{sess, err}
		}()
		close(start)
		snapFinished, acqFinished := false, false
		deadline := time.After(2 * time.Second)
		for !snapFinished || !acqFinished {
			select {
			case err := <-snapDone:
				snapFinished = true
				if err != nil {
					t.Fatalf("iteration %d Snapshot: %v", i, err)
				}
			case r := <-acqDone:
				acqFinished = true
				if r.err != nil {
					t.Fatalf("iteration %d Acquire: %v", i, r.err)
				}
				if got := countRows(t, r.sess.DB); got != 1 {
					r.sess.Release()
					t.Fatalf("iteration %d acquired rows = %d, want 1", i, got)
				}
				// Release before waiting for Snapshot, which may be queued
				// behind the acquired session on the per-chat lock.
				r.sess.Release()
			case <-deadline:
				t.Fatalf("iteration %d timed out waiting for Snapshot/Acquire", i)
			}
		}
		destDB, err := storage.Open(ctx, dest, storage.Chat)
		if err != nil {
			t.Fatalf("iteration %d open snapshot: %v", i, err)
		}
		if got := countRows(t, destDB); got != 1 {
			_ = destDB.Close()
			t.Fatalf("iteration %d snapshot rows = %d, want 1", i, got)
		}
		if err := destDB.Close(); err != nil {
			t.Fatalf("iteration %d close snapshot: %v", i, err)
		}
	}
}

func TestAcquireExistingVsDeleteNoOrphanCreation(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	clock := newTestClock()
	s := NewStore(dir, StoreOptions{IdleTTL: time.Hour, Clock: clock.Now})
	t.Cleanup(func() { _ = s.Close() })

	for i := 0; i < 20; i++ {
		id := "del-race-" + string(rune('a'+i))
		path, err := s.Path(id)
		if err != nil {
			t.Fatalf("Path: %v", err)
		}
		base, err := s.Acquire(ctx, id)
		if err != nil {
			t.Fatalf("prepare Acquire %s: %v", id, err)
		}
		insertProbeRow(t, base.DB, "probe-"+id)
		base.Release()

		start := make(chan struct{})
		delDone := make(chan error, 1)
		acqDone := make(chan acquireResult, 1)
		go func() {
			<-start
			delDone <- s.Delete(ctx, id)
		}()
		go func() {
			<-start
			sess, err := s.AcquireExisting(ctx, id)
			acqDone <- acquireResult{sess, err}
		}()
		close(start)
		delFinished, acqFinished := false, false
		deadline := time.After(2 * time.Second)
		for !delFinished || !acqFinished {
			select {
			case err := <-delDone:
				delFinished = true
				if err != nil {
					t.Fatalf("iteration %d Delete: %v", i, err)
				}
			case r := <-acqDone:
				acqFinished = true
				if r.err != nil && !apperr.Is(r.err, apperr.CodeNotFound) {
					t.Fatalf("iteration %d AcquireExisting err = %v, want nil or not_found", i, r.err)
				}
				// Release before waiting for Delete, which may be queued behind
				// the acquired session on the per-chat lock.
				if r.sess != nil {
					r.sess.Release()
				}
			case <-deadline:
				t.Fatalf("iteration %d timed out waiting for Delete/AcquireExisting", i)
			}
		}
		if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("iteration %d chat file recreated after delete race: %v", i, err)
		}
	}
}

func TestPublishChangeDeliversScrollChange(t *testing.T) {
	bus := notify.New()
	defer bus.Close()
	ch, unsub := bus.Subscribe(TopicChanged)
	defer unsub()

	want := scroll.Change{ChatID: "chat-1", Kind: scroll.ChangeAppended, RefID: "row-1"}
	PublishChange(bus, want)
	select {
	case ev, ok := <-ch:
		if !ok {
			t.Fatal("notify channel closed")
		}
		if ev.Topic != TopicChanged {
			t.Fatalf("topic = %q, want %q", ev.Topic, TopicChanged)
		}
		got, ok := ev.Payload.(scroll.Change)
		if !ok || got != want {
			t.Fatalf("payload = %#v, want %+v", ev.Payload, want)
		}
	default:
		t.Fatal("no change event delivered")
	}

	PublishChange(nil, want) // nil bus is a no-op
}
