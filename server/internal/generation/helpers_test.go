package generation

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/notify"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/storage"
)

type fakeClock struct {
	mu sync.Mutex
	t  time.Time
}

func newFakeClock() *fakeClock {
	return &fakeClock{t: time.Unix(1700000000, 0).UTC()}
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}

func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

type envConfig struct {
	settings           *ProfileSettings
	textRun            func(context.Context, *JobHandle) (map[string]any, error)
	useStubReply       bool
	deltaFlush         time.Duration
	eventLogCap        int
	retention          time.Duration
	resolver           func(context.Context, ConnectionQuery) (ResolvedConnection, error)
	admissionHint      func(context.Context, AdmissionHintRequest) (AdmissionHint, error)
	ownerExists        func(context.Context, Owner) error
	validateAction     func(context.Context, Owner, string, map[string]any) error
	targetLockResolver func(context.Context, storage.Tx, Owner, string, map[string]any) (TargetLock, bool, error)
	jobHold            func() (func(), bool)
	auxCall            func(context.Context, provider.OpenChatRequest) (provider.ChatResult, error)
}

type testEnv struct {
	t     *testing.T
	dir   string
	db    *storage.DB
	store *chat.Store
	bus   *notify.Bus
	chats *chat.Manager
	clock *fakeClock
	cfg   envConfig
	mgr   *Manager

	settingsMu sync.Mutex
	settings   ProfileSettings

	textMu  sync.Mutex
	textRun func(context.Context, *JobHandle) (map[string]any, error)
}

func newTestEnv(t *testing.T, cfg envConfig) *testEnv {
	t.Helper()
	ctx := context.Background()
	dir := t.TempDir()
	db, err := storage.Open(ctx, filepath.Join(dir, "profile.db"), storage.Profile)
	if err != nil {
		t.Fatalf("open profile db: %v", err)
	}
	clock := newFakeClock()
	store := chat.NewStore(filepath.Join(dir, "chats"), chat.StoreOptions{IdleTTL: time.Hour, Clock: clock.Now})
	bus := notify.New()
	chats := chat.NewManager(db, store, bus, clock.Now, chat.Options{})
	env := &testEnv{
		t:        t,
		dir:      dir,
		db:       db,
		store:    store,
		bus:      bus,
		chats:    chats,
		clock:    clock,
		cfg:      cfg,
		settings: defaultProfileSettings(),
	}
	if cfg.settings != nil {
		env.settings = *cfg.settings
	}
	if cfg.textRun != nil {
		env.textRun = cfg.textRun
	}
	env.mgr = env.buildManager()
	t.Cleanup(func() {
		_ = env.mgr.Close()
		_ = chats.Close()
		_ = store.Close()
		_ = db.Close()
		bus.Close()
	})
	return env
}

func (e *testEnv) buildManager() *Manager {
	e.t.Helper()
	var textRun func(context.Context, *JobHandle) (map[string]any, error)
	switch {
	case e.cfg.useStubReply:
		textRun = nil
	case e.cfg.textRun != nil:
		textRun = e.cfg.textRun
	default:
		textRun = func(ctx context.Context, job *JobHandle) (map[string]any, error) {
			e.textMu.Lock()
			fn := e.textRun
			e.textMu.Unlock()
			if fn != nil {
				return fn(ctx, job)
			}
			return map[string]any{}, nil
		}
	}
	opts := Options{
		Clock:              e.clock.Now,
		DB:                 e.db,
		Chats:              e.store,
		Chat:               e.chats,
		DeltaFlushInterval: e.cfg.deltaFlush,
		EventLogCap:        e.cfg.eventLogCap,
		ActionRetention:    e.cfg.retention,
		ProfileSettings: func(ctx context.Context) (ProfileSettings, error) {
			e.settingsMu.Lock()
			defer e.settingsMu.Unlock()
			return e.settings, nil
		},
		ConnectionResolver: e.cfg.resolver,
		AdmissionHint:      e.cfg.admissionHint,
		OwnerExists:        e.cfg.ownerExists,
		ValidateAction:     e.cfg.validateAction,
		TargetLockResolver: e.cfg.targetLockResolver,
		TextRun:            textRun,
		JobHold:            e.cfg.jobHold,
		AuxCall:            e.cfg.auxCall,
	}
	mgr, err := New(opts)
	if err != nil {
		e.t.Fatalf("generation.New: %v", err)
	}
	return mgr
}

func (e *testEnv) setSettings(s ProfileSettings) {
	e.settingsMu.Lock()
	e.settings = s
	e.settingsMu.Unlock()
}

func (e *testEnv) setTextRun(fn func(context.Context, *JobHandle) (map[string]any, error)) {
	e.textMu.Lock()
	e.textRun = fn
	e.textMu.Unlock()
}

func (e *testEnv) newChat(name string) string {
	e.t.Helper()
	c, err := e.chats.Create(context.Background(), chat.CreateInput{Name: name})
	if err != nil {
		e.t.Fatalf("create chat: %v", err)
	}
	return c.ID
}

func payloadOf(t *testing.T, v any) json.RawMessage {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatalf("marshal payload: %v", err)
	}
	return raw
}

func chatOwner(chatID string) Owner { return Owner{Kind: OwnerChat, ID: chatID} }

func (e *testEnv) mustSubmit(req SubmitRequest) SubmitResult {
	e.t.Helper()
	res, err := e.mgr.Submit(context.Background(), req)
	if err != nil {
		e.t.Fatalf("Submit(%s): %v", req.Type, err)
	}
	return res
}

func (e *testEnv) submitErr(req SubmitRequest) error {
	e.t.Helper()
	_, err := e.mgr.Submit(context.Background(), req)
	if err == nil {
		e.t.Fatalf("Submit(%s) unexpectedly succeeded", req.Type)
	}
	return err
}

func (e *testEnv) waitFor(desc string, cond func() bool) {
	e.t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(2 * time.Millisecond)
	}
	e.t.Fatalf("timed out waiting for %s", desc)
}

func (e *testEnv) jobLog(jobID string) []logEvent {
	e.mgr.mu.Lock()
	defer e.mgr.mu.Unlock()
	j := e.mgr.jobs[jobID]
	if j == nil {
		return nil
	}
	return append([]logEvent(nil), j.events...)
}

func (e *testEnv) jobPointer(jobID string) *job {
	e.mgr.mu.Lock()
	defer e.mgr.mu.Unlock()
	return e.mgr.jobs[jobID]
}

func (e *testEnv) nextEvent(s *EventStream, timeout time.Duration) (int64, string, []byte, bool, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	seq, event, data, err := s.Next(ctx)
	if errors.Is(err, io.EOF) {
		return 0, "", nil, true, nil
	}
	if err != nil {
		return 0, "", nil, false, err
	}
	return seq, event, data, false, nil
}

func mustRead(t *testing.T, env *testEnv, s *EventStream) (int64, string, []byte) {
	t.Helper()
	seq, event, data, eof, err := env.nextEvent(s, 2*time.Second)
	if err != nil {
		t.Fatalf("stream Next: %v", err)
	}
	if eof {
		t.Fatalf("stream unexpectedly EOF")
	}
	return seq, event, data
}

func expectEOF(t *testing.T, env *testEnv, s *EventStream) {
	t.Helper()
	seq, event, data, eof, err := env.nextEvent(s, time.Second)
	if err != nil {
		t.Fatalf("stream Next on EOF: %v", err)
	}
	if !eof {
		t.Fatalf("expected EOF, got seq=%d event=%s data=%s", seq, event, data)
	}
}

func decodeEvent(t *testing.T, event string, data []byte) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(data, &out); err != nil {
		t.Fatalf("decode %s data %s: %v", event, data, err)
	}
	return out
}

func decodeInto(t *testing.T, data []byte, out any) {
	t.Helper()
	if err := json.Unmarshal(data, out); err != nil {
		t.Fatalf("decode %s: %v", data, err)
	}
}

type funcExecutor func(ctx context.Context, job *JobHandle) (map[string]any, error)

func (f funcExecutor) Run(ctx context.Context, job *JobHandle) (map[string]any, error) {
	return f(ctx, job)
}

// gateRunner blocks every TextRun call until its release channel is closed.
type gateRunner struct {
	mu           sync.Mutex
	calls        []chan struct{}
	released     []bool
	started      chan string
	ignoreCancel bool
}

func newGateRunner(ignoreCancel bool) *gateRunner {
	return &gateRunner{started: make(chan string, 32), ignoreCancel: ignoreCancel}
}

func (g *gateRunner) run(ctx context.Context, job *JobHandle) (map[string]any, error) {
	ch := make(chan struct{})
	g.mu.Lock()
	g.calls = append(g.calls, ch)
	g.released = append(g.released, false)
	g.mu.Unlock()
	select {
	case g.started <- job.ActionID():
	default:
	}
	if g.ignoreCancel {
		<-ch
		return map[string]any{"action_id": job.ActionID()}, nil
	}
	select {
	case <-ch:
		return map[string]any{"action_id": job.ActionID()}, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (g *gateRunner) count() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return len(g.calls)
}

func (g *gateRunner) release(i int) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if i < 0 || i >= len(g.calls) || g.released[i] {
		return
	}
	g.released[i] = true
	close(g.calls[i])
}

func (g *gateRunner) releaseAll() {
	g.mu.Lock()
	defer g.mu.Unlock()
	for i := range g.calls {
		if !g.released[i] {
			g.released[i] = true
			close(g.calls[i])
		}
	}
}
