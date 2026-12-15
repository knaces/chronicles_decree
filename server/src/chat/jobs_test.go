package chat_test

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/user"
)

// denialTransport returns one 429 (before any delta), then succeeds.
type denialTransport struct {
	mu    sync.Mutex
	calls int
	deny  bool
}

func (d *denialTransport) Stream(_ context.Context, _ api.ResolvedConnection, _ string,
	_ []api.Message, _ api.ChatOptions, onDelta func(api.Delta) error) (string, error) {
	d.mu.Lock()
	d.calls++
	n := d.calls
	deny := d.deny
	d.mu.Unlock()
	if deny && n == 1 {
		return "", &api.HTTPError{StatusCode: 429, RetryAfter: 40 * time.Millisecond, Body: "rate limit"}
	}
	if err := onDelta(api.Delta{Text: "ok"}); err != nil {
		return "", err
	}
	return "ok", nil
}

func waitJob(t *testing.T, m *chat.Manager, chatID int64, id string) chat.JobView {
	t.Helper()
	// Generous budget: the package runs every case with t.Parallel(), so a
	// 5 s wall-clock cap fails under a loaded full-suite run even when the job
	// is healthy. A real hang still fails, just later.
	deadline := time.Now().Add(30 * time.Second)
	for {
		view, ok := m.GetJob(chatID, id)
		if ok && (view.State == chat.JobDone || view.State == chat.JobError || view.State == chat.JobCancelled) {
			return view
		}
		if time.Now().After(deadline) {
			t.Fatalf("job did not finish: %+v", view)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestJobLifecycleAndReplay(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&fakeTransport{chunks: []string{"hello"}}, fakeSecrets{})

	job, err := m.StartReply(ctx, chatID, "hi", "req-1")
	if err != nil {
		t.Fatalf("StartReply: %v", err)
	}
	if job.State != chat.JobQueued {
		t.Fatalf("initial state = %s", job.State)
	}
	// Idempotent request id returns the same job.
	same, err := m.StartReply(ctx, chatID, "hi", "req-1")
	if err != nil || same.ID != job.ID {
		t.Fatalf("dedupe = %+v, %v", same, err)
	}

	view := waitJob(t, m, chatID, job.ID)
	if view.State != chat.JobDone {
		t.Fatalf("job = %+v", view)
	}
	commitDrafts(t, m, chatID)
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil || len(turns) != 2 || turns[1].Text != "hello" {
		t.Fatalf("turns = %+v, err=%v", turns, err)
	}
	history, _, _, cancel := m.SubscribeJob(chatID, job.ID, 0)
	cancel()
	if len(history) == 0 || history[len(history)-1].Name != "job_done" {
		t.Fatalf("replay missing job_done: %+v", history)
	}
}

func TestJobSurvivesDetachedSubscriber(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	tr := &blockingTransport{started: make(chan struct{}), release: make(chan struct{})}
	m.SetReplyDeps(tr, fakeSecrets{})

	job, err := m.StartReply(ctx, chatID, "hi", "")
	if err != nil {
		t.Fatalf("StartReply: %v", err)
	}
	<-tr.started
	_, _, _, cancel := m.SubscribeJob(chatID, job.ID, 0)
	cancel() // simulate the client closing the tab
	close(tr.release)

	view := waitJob(t, m, chatID, job.ID)
	if view.State != chat.JobDone {
		t.Fatalf("job = %+v", view)
	}
	commitDrafts(t, m, chatID)
	turns, _ := store.ListChatTurns(ctx, chatID)
	if len(turns) != 2 || turns[1].Text != "blocked reply" {
		t.Fatalf("turns = %+v", turns)
	}
}

func TestJobCancelKeepsUserTurn(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	tr := &blockingTransport{started: make(chan struct{}), release: make(chan struct{})}
	m.SetReplyDeps(tr, fakeSecrets{})

	job, err := m.StartReply(ctx, chatID, "hi", "")
	if err != nil {
		t.Fatalf("StartReply: %v", err)
	}
	<-tr.started
	if !m.CancelJob(chatID, job.ID) {
		t.Fatal("cancel returned false")
	}
	view := waitJob(t, m, chatID, job.ID)
	if view.State != chat.JobCancelled {
		t.Fatalf("state = %s", view.State)
	}
	turns, _ := store.ListChatTurns(ctx, chatID)
	if len(turns) != 1 || turns[0].Role != "user" {
		t.Fatalf("turns = %+v", turns)
	}
}

func TestJobAdaptivePoolFailureAndRecovery(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()

	// Give the connection a cap of 4 so the pool has room to recover.
	apis := api.New(store)
	conns, err := apis.ListConnections(ctx, "chat")
	if err != nil || len(conns) == 0 {
		t.Fatalf("connections: %v %v", conns, err)
	}
	conn := conns[0]
	conn.Config.MaxConcurrency = 4
	if _, err := apis.UpdateConnection(ctx, conn.ID, conn); err != nil {
		t.Fatalf("update connection: %v", err)
	}

	users := user.New(store)
	if _, err := users.Update(ctx, user.Profile{Name: "Tester", Config: map[string]any{
		"generation": map[string]any{
			"adaptive": map[string]any{
				"enabled":               true,
				"increment_timer_secs":  1,
				"initial_cooldown_secs": 1,
				"max_attempts":          3,
				"pool_max":              8,
			},
		},
	}}); err != nil {
		t.Fatalf("user: %v", err)
	}
	m.SetCharacterDeps(nil, users)

	tr := &denialTransport{deny: true}
	m.SetReplyDeps(tr, fakeSecrets{})
	job, err := m.StartReply(ctx, chatID, "hi", "")
	if err != nil {
		t.Fatalf("StartReply: %v", err)
	}
	view := waitJob(t, m, chatID, job.ID)
	if view.State != chat.JobDone {
		t.Fatalf("job = %+v", view)
	}

	limits := m.GenerationLimits()
	if len(limits) != 1 {
		t.Fatalf("limits = %+v", limits)
	}
	pool := limits[0]
	if pool.Max != 4 {
		t.Fatalf("pool max = %d, want 4", pool.Max)
	}
	if pool.Memory >= pool.Max {
		t.Fatalf("memory cap did not drop: %+v", pool)
	}
	before := pool.Memory

	// A second successful request provides the success for the next
	// increment; the ticker raises the cap after the timer.
	tr.deny = false
	job2, err := m.StartReply(ctx, chatID, "again", "")
	if err != nil {
		t.Fatalf("StartReply 2: %v", err)
	}
	if v := waitJob(t, m, chatID, job2.ID); v.State != chat.JobDone {
		t.Fatalf("job2 = %+v", v)
	}
	deadline := time.Now().Add(4 * time.Second)
	for {
		limits = m.GenerationLimits()
		if len(limits) == 1 && limits[0].Memory > before {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("cap did not recover: %+v", limits)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func TestQueueFull(t *testing.T) {
	t.Parallel()
	m, _, store, chatA := newReplyStack(t)
	ctx := context.Background()
	users := user.New(store)
	if _, err := users.Update(ctx, user.Profile{Name: "Tester", Config: map[string]any{
		"generation": map[string]any{"global_queue_max": 1, "per_chat_queue_max": 1},
	}}); err != nil {
		t.Fatalf("user: %v", err)
	}
	m.SetCharacterDeps(nil, users)

	// A second text job in one chat is refused by the S2 admission guard, so
	// the queue cap is exercised across chats: the first job holds the shared
	// connection, the second stays queued, and the third hits the global cap.
	apis := api.New(store)
	conns, err := apis.ListConnections(ctx, "chat")
	if err != nil || len(conns) == 0 {
		t.Fatalf("connections: %v %v", conns, err)
	}
	chatB, err := m.CreateSession(ctx, chat.CreateSessionOpts{UniverseName: "CYOA", ConnectionID: conns[0].ID})
	if err != nil {
		t.Fatalf("CreateSession B: %v", err)
	}
	chatC, err := m.CreateSession(ctx, chat.CreateSessionOpts{UniverseName: "CYOA", ConnectionID: conns[0].ID})
	if err != nil {
		t.Fatalf("CreateSession C: %v", err)
	}

	tr := &blockingTransport{started: make(chan struct{}), release: make(chan struct{})}
	m.SetReplyDeps(tr, fakeSecrets{})
	if _, err := m.StartReply(ctx, chatA, "one", ""); err != nil {
		t.Fatalf("first: %v", err)
	}
	<-tr.started
	if _, err := m.StartReply(ctx, chatB.ID, "two", ""); err != nil {
		t.Fatalf("second should queue: %v", err)
	}
	_, err = m.StartReply(ctx, chatC.ID, "three", "")
	var qf *chat.QueueFullError
	if !errors.As(err, &qf) {
		t.Fatalf("third = %v, want QueueFullError", err)
	}
	close(tr.release)
	m.CancelChat(context.Background(), chatA)
	m.CancelChat(context.Background(), chatB.ID)
	m.CancelChat(context.Background(), chatC.ID)
}
