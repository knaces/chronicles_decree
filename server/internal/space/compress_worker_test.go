package space

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/compress"
	"chronicles-decree/server/internal/compressor"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/seed"
	"chronicles-decree/server/internal/storage"
	vals "chronicles-decree/server/internal/values"
)

type compressionTestFixture struct {
	t         *testing.T
	defs      *defaults.Manager
	clk       *fixtureClock
	dataDir   string
	accountID string
	mgr       *Manager
	sp        *Space
	release   func()

	mu       sync.Mutex
	app      map[string]any
	healthy  bool
	appCalls int
}

func newCompressionTestFixture(t *testing.T, startWorker bool, mutateApp func(map[string]any)) *compressionTestFixture {
	t.Helper()
	ctx := context.Background()
	dataDir := t.TempDir()
	clk := newFixtureClock()
	defs, err := defaults.Load(filepath.Join("..", "..", "defaults"))
	if err != nil {
		t.Fatalf("defaults.Load: %v", err)
	}
	cat, ok := defs.Catalog("app")
	if !ok {
		t.Fatal("defaults: app catalog missing")
	}
	app := vals.CloneJSONMap(cat.Values)
	if mutateApp != nil {
		mutateApp(app)
	}
	f := &compressionTestFixture{
		t:         t,
		defs:      defs,
		clk:       clk,
		dataDir:   dataDir,
		accountID: "acct-compression",
		app:       app,
	}
	opts := Options{IdleTTL: time.Hour}
	if startWorker {
		opts.AppValues = f.resolveAppValues
		opts.SidecarAvailable = f.sidecarAvailable
	}
	f.mgr = NewManager(dataDir, defs, clk.Now, opts)
	sp, release, err := f.mgr.BeginUse(ctx, f.accountID)
	if err != nil {
		t.Fatalf("BeginUse: %v", err)
	}
	f.sp = sp
	f.release = release
	t.Cleanup(func() {
		release()
		_ = f.mgr.Close(ctx)
	})
	return f
}

func (f *compressionTestFixture) resolveAppValues(ctx context.Context) (map[string]any, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.appCalls++
	return vals.CloneJSONMap(f.app), nil
}

func (f *compressionTestFixture) sidecarAvailable(context.Context, string) (bool, string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !f.healthy {
		return false, "sidecar down"
	}
	return true, ""
}

// useSidecar serves /compress from a fake model at the configured endpoint.
func (f *compressionTestFixture) useSidecar() {
	f.t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"text":"model text"}`))
	}))
	f.t.Cleanup(srv.Close)
	f.mu.Lock()
	mutateCompressionServer(f.app, func(server map[string]any) {
		server["endpoint"] = srv.URL
		server["model"] = "test-model"
	})
	f.healthy = true
	f.mu.Unlock()
}

func (f *compressionTestFixture) setHealthy(v bool) {
	f.mu.Lock()
	f.healthy = v
	f.mu.Unlock()
}

func (f *compressionTestFixture) appCallsCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.appCalls
}

func (f *compressionTestFixture) startWorker() {
	f.t.Helper()
	if f.sp.compression != nil {
		f.t.Fatal("compression worker already started")
	}
	f.sp.compression = startCompressionWorker(f.sp, Options{
		AppValues:        f.resolveAppValues,
		SidecarAvailable: f.sidecarAvailable,
	})
	if f.sp.compression == nil {
		f.t.Fatal("compression worker did not start")
	}
}

func mutateCompressionServer(app map[string]any, mutate func(server map[string]any)) {
	server := app["compression"].(map[string]any)["server"].(map[string]any)
	mutate(server)
}

func patchCompressionProfile(t *testing.T, sp *Space, patch map[string]any) {
	t.Helper()
	snap, err := sp.Profile.Get(context.Background())
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	if _, err := sp.Profile.Patch(context.Background(), snap.Revision, patch, nil); err != nil {
		t.Fatalf("Profile.Patch(%v): %v", patch, err)
	}
}

func waitCompressionTest(t *testing.T, timeout time.Duration, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

func compressionTestConfig() compressor.Config {
	return compressor.Config{
		Enabled:    true,
		Rate:       0.5,
		KeepTurns:  0,
		MinChars:   1,
		MaxPerScan: 10,
		Model:      "test-model",
		Timeout:    time.Second,
		Engines: []compressor.EngineConfig{
			{ID: "browser", Enabled: true},
			{ID: "server", Enabled: true},
		},
	}
}

type recordingCompressionProvider struct {
	mu    sync.Mutex
	name  string
	calls []string
	fn    func(ctx context.Context, text string, rate float64) (string, error)
}

func (p *recordingCompressionProvider) Name() string {
	if p.name != "" {
		return p.name
	}
	return "llmlingua2"
}

func (p *recordingCompressionProvider) Compress(ctx context.Context, text string, rate float64) (string, error) {
	p.mu.Lock()
	p.calls = append(p.calls, text)
	fn := p.fn
	p.mu.Unlock()
	if fn != nil {
		return fn(ctx, text, rate)
	}
	return "compressed:" + text, nil
}

func (p *recordingCompressionProvider) recordedCalls() []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]string(nil), p.calls...)
}

func newTestCompressionWorker(sp *Space, logf func(string, ...any)) *compressionWorker {
	if logf == nil {
		logf = func(string, ...any) {}
	}
	return &compressionWorker{sp: sp, logf: logf}
}

func createCompressionTestChat(t *testing.T, sp *Space, name string) chat.Chat {
	t.Helper()
	c, err := sp.Chat.Create(context.Background(), chat.CreateInput{Name: name})
	if err != nil {
		t.Fatalf("Chat.Create(%q): %v", name, err)
	}
	return c
}

func appendCompressionTestRow(t *testing.T, sp *Space, chatID, role, text string, pos int64) chat.Row {
	t.Helper()
	p := pos
	r, err := sp.Chat.AppendRow(context.Background(), chatID, chat.RowInput{
		Role:     role,
		Text:     text,
		Position: &p,
	})
	if err != nil {
		t.Fatalf("AppendRow(%s pos=%d): %v", role, pos, err)
	}
	return r
}

func compressionTestRowState(t *testing.T, sp *Space, chatID, rowID string) chat.Row {
	t.Helper()
	st, err := sp.Chat.State(context.Background(), chatID, 200)
	if err != nil {
		t.Fatalf("Chat.State(%s): %v", chatID, err)
	}
	for _, r := range st.Rows {
		if r.ID == rowID {
			return r
		}
	}
	t.Fatalf("row %s missing from chat %s", rowID, chatID)
	return chat.Row{}
}

func compressionTestRowCompressed(sp *Space, chatID, rowID string) bool {
	st, err := sp.Chat.State(context.Background(), chatID, 200)
	if err != nil {
		return false
	}
	for _, r := range st.Rows {
		if r.ID == rowID {
			return r.CompressedText != ""
		}
	}
	return false
}

func compressionTestLease(t *testing.T, sp *Space, chatID, turnID string) (compress.Lease, bool) {
	t.Helper()
	var lease compress.Lease
	found := false
	err := sp.Chat.ReadTx(context.Background(), chatID, func(tx storage.Tx) error {
		err := tx.QueryRow(context.Background(),
			`SELECT turn_id, owner, token, granted_at, expires_at
			 FROM compression_lease WHERE turn_id = ?`, turnID).
			Scan(&lease.TurnID, &lease.Owner, &lease.Token, &lease.GrantedAt, &lease.ExpiresAt)
		if errors.Is(err, storage.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		found = true
		return nil
	})
	if err != nil {
		t.Fatalf("read lease %s: %v", turnID, err)
	}
	return lease, found
}

func compressionTestLeaseExists(sp *Space, chatID, turnID string) bool {
	var count int
	err := sp.Chat.ReadTx(context.Background(), chatID, func(tx storage.Tx) error {
		return tx.QueryRow(context.Background(),
			`SELECT COUNT(*) FROM compression_lease WHERE turn_id = ?`, turnID).Scan(&count)
	})
	return err == nil && count > 0
}

func compressionTestRowDone(sp *Space, chatID, rowID string) bool {
	return compressionTestRowCompressed(sp, chatID, rowID) && !compressionTestLeaseExists(sp, chatID, rowID)
}

func drainCompressionChanges(ch <-chan Event) []scroll.Change {
	var out []scroll.Change
	for {
		select {
		case ev, ok := <-ch:
			if !ok {
				return out
			}
			if change, ok := ev.Payload.(scroll.Change); ok {
				out = append(out, change)
			}
		default:
			return out
		}
	}
}

func compressionChangesOnly(changes []scroll.Change) []scroll.Change {
	out := make([]scroll.Change, 0, len(changes))
	for _, ch := range changes {
		if ch.Kind == scroll.ChangeCompression {
			out = append(out, ch)
		}
	}
	return out
}

func TestCompressionAdapterScanWritesModelAndReleasesLeases(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	created := createCompressionTestChat(t, sp, "Adapter Scan")
	rOld := appendCompressionTestRow(t, sp, created.ID, "assistant", "oldest eligible row with enough text for compression", 10)
	rSecond := appendCompressionTestRow(t, sp, created.ID, "assistant", "second eligible row with enough text for compression", 20)
	rThird := appendCompressionTestRow(t, sp, created.ID, "assistant", "third eligible row stays beyond the scan cap", 30)
	rShort := appendCompressionTestRow(t, sp, created.ID, "assistant", "short", 40)
	rWhitespace := appendCompressionTestRow(t, sp, created.ID, "assistant", strings.Repeat(" ", 20), 50)
	rCompressed := appendCompressionTestRow(t, sp, created.ID, "assistant", "already compressed row with enough text", 60)
	rLeased := appendCompressionTestRow(t, sp, created.ID, "assistant", "browser leased row with enough text", 70)
	rKept := appendCompressionTestRow(t, sp, created.ID, "assistant", "newest kept row with enough text", 80)

	seedLease, err := sp.Chat.AcquireCompressionLease(ctx, created.ID, rCompressed.ID, "browser", 60000)
	if err != nil {
		t.Fatalf("AcquireCompressionLease compressed seed: %v", err)
	}
	if written, err := sp.Chat.WriteCompressed(ctx, created.ID, rCompressed.ID, rCompressed.Text, "precompressed", seedLease.Token, "old-model"); err != nil || !written {
		t.Fatalf("WriteCompressed seed = %v, %v; want true, nil", written, err)
	}
	if err := sp.Chat.ReleaseCompressionLease(ctx, created.ID, rCompressed.ID, seedLease.Token); err != nil {
		t.Fatalf("ReleaseCompressionLease seed: %v", err)
	}
	browserLease, err := sp.Chat.AcquireCompressionLease(ctx, created.ID, rLeased.ID, "browser", 60000)
	if err != nil {
		t.Fatalf("AcquireCompressionLease browser: %v", err)
	}

	events, unsub := sp.Notify.Subscribe(chat.TopicChanged)
	defer unsub()

	p := &recordingCompressionProvider{name: "llmlingua2"}
	cfg := compressionTestConfig()
	cfg.KeepTurns = 1
	cfg.MinChars = 10
	cfg.MaxPerScan = 2
	cfg.Model = "sidecar-model"
	w := newTestCompressionWorker(sp, nil)
	if err := w.ScanCompression(ctx, cfg, p); err != nil {
		t.Fatalf("ScanCompression: %v", err)
	}

	calls := p.recordedCalls()
	if len(calls) != 2 || calls[0] != rOld.Text || calls[1] != rSecond.Text {
		t.Fatalf("provider calls = %q, want oldest two eligible rows %q", calls, []string{rOld.Text, rSecond.Text})
	}
	for _, row := range []chat.Row{rOld, rSecond} {
		st := compressionTestRowState(t, sp, created.ID, row.ID)
		if st.CompressedText != "compressed:"+row.Text || st.CompressedModel != cfg.Model || st.CompressedAt == 0 {
			t.Fatalf("compressed row %s = %+v", row.ID, st)
		}
		if lease, ok := compressionTestLease(t, sp, created.ID, row.ID); ok {
			t.Fatalf("lease not released for %s: %+v", row.ID, lease)
		}
	}
	for _, row := range []chat.Row{rThird, rShort, rWhitespace, rKept, rLeased} {
		st := compressionTestRowState(t, sp, created.ID, row.ID)
		if st.CompressedText != "" || st.CompressedModel != "" {
			t.Fatalf("skipped row %s was compressed: %+v", row.ID, st)
		}
	}
	pre := compressionTestRowState(t, sp, created.ID, rCompressed.ID)
	if pre.CompressedText != "precompressed" || pre.CompressedModel != "old-model" {
		t.Fatalf("precompressed row changed: %+v", pre)
	}
	if _, ok := compressionTestLease(t, sp, created.ID, rCompressed.ID); ok {
		t.Fatal("precompressed lease unexpectedly present")
	}
	leased, ok := compressionTestLease(t, sp, created.ID, rLeased.ID)
	if !ok || leased.Owner != "browser" || leased.Token != browserLease.Token {
		t.Fatalf("browser lease altered: %+v ok=%v", leased, ok)
	}

	compChanges := compressionChangesOnly(drainCompressionChanges(events))
	if len(compChanges) != 2 {
		t.Fatalf("ChangeCompression events = %+v, want 2", compChanges)
	}
	wantIDs := map[string]int{rOld.ID: 1, rSecond.ID: 1}
	for _, ch := range compChanges {
		if ch.ChatID != created.ID || ch.OldestTouched != ch.RefID {
			t.Fatalf("compression change = %+v", ch)
		}
		wantIDs[ch.RefID]--
	}
	for id, left := range wantIDs {
		if left != 0 {
			t.Fatalf("missing ChangeCompression for %s (remaining %d)", id, left)
		}
	}
}

// Without a usable sidecar a row stays as it is, unleased, and is compressed
// by the model once the sidecar works.
func TestCompressionWaitsForSidecar(t *testing.T) {
	f := newCompressionTestFixture(t, true, nil)
	f.useSidecar()
	f.setHealthy(false)
	patchCompressionProfile(t, f.sp, map[string]any{"compression": map[string]any{"keep_turns": 0, "min_chars": 1}})
	created := createCompressionTestChat(t, f.sp, "Waits")
	row := appendCompressionTestRow(t, f.sp, created.ID, "assistant", "row that must wait for a real model", 10)
	before := f.appCallsCount()
	f.sp.EnqueueCompression(created.ID)
	waitCompressionTest(t, 2*time.Second, "tick without a sidecar", func() bool { return f.appCallsCount() > before })
	time.Sleep(30 * time.Millisecond)
	if st := compressionTestRowState(t, f.sp, created.ID, row.ID); st.CompressedText != "" {
		t.Fatalf("row compressed without a model: %+v", st)
	}
	if _, ok := compressionTestLease(t, f.sp, created.ID, row.ID); ok {
		t.Fatal("waiting row holds a lease")
	}
	if f.sp.ServerCompressionReady(context.Background()) {
		t.Fatal("server engine reported ready while the sidecar is down")
	}
	f.setHealthy(true)
	f.sp.EnqueueCompression(created.ID)
	waitCompressionTest(t, 3*time.Second, "row compressed after recovery", func() bool {
		return compressionTestRowDone(f.sp, created.ID, row.ID)
	})
	if st := compressionTestRowState(t, f.sp, created.ID, row.ID); st.CompressedText != "model text" || st.CompressedModel != "test-model" {
		t.Fatalf("recovered row = %+v", st)
	}
}

func TestCompressionScanStopsWhenSidecarIsUnavailable(t *testing.T) {
	sp, _, _, _ := newInternalSpace(t)
	created := createCompressionTestChat(t, sp, "Unavailable")
	first := appendCompressionTestRow(t, sp, created.ID, "assistant", "first row with enough text", 10)
	appendCompressionTestRow(t, sp, created.ID, "assistant", "second row with enough text", 20)
	p := &recordingCompressionProvider{fn: func(_ context.Context, text string, _ float64) (string, error) {
		return text, fmt.Errorf("%w: gone", compressor.ErrUnavailable)
	}}
	w := newTestCompressionWorker(sp, func(format string, args ...any) { t.Errorf("logged: "+format, args...) })
	if err := w.ScanCompression(context.Background(), compressionTestConfig(), p); err != nil {
		t.Fatalf("ScanCompression: %v", err)
	}
	if calls := p.recordedCalls(); len(calls) != 1 {
		t.Fatalf("provider calls = %d, want 1", len(calls))
	}
	if _, ok := compressionTestLease(t, sp, created.ID, first.ID); ok {
		t.Fatal("lease left after an unavailable sidecar")
	}
}

func TestCompressionAdapterEditRaceNoSessionHeldAcrossProvider(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	created := createCompressionTestChat(t, sp, "Edit Race")
	row := appendCompressionTestRow(t, sp, created.ID, "assistant", "original row text long enough for compression", 10)

	entered := make(chan struct{}, 1)
	release := make(chan struct{})
	var releaseOnce sync.Once
	releaseProvider := func() { releaseOnce.Do(func() { close(release) }) }
	defer releaseProvider()

	p := &recordingCompressionProvider{name: "llmlingua2", fn: func(ctx context.Context, text string, rate float64) (string, error) {
		select {
		case entered <- struct{}{}:
		default:
		}
		select {
		case <-release:
			return "late compressed text", nil
		case <-ctx.Done():
			return "", ctx.Err()
		}
	}}
	events, unsub := sp.Notify.Subscribe(chat.TopicChanged)
	defer unsub()

	w := newTestCompressionWorker(sp, nil)
	errCh := make(chan error, 1)
	go func() {
		errCh <- w.ScanCompression(ctx, compressionTestConfig(), p)
	}()
	select {
	case <-entered:
	case <-time.After(2 * time.Second):
		t.Fatal("provider was not called")
	}
	if lease, ok := compressionTestLease(t, sp, created.ID, row.ID); !ok || lease.Owner != compressionLeaseOwner {
		releaseProvider()
		t.Fatalf("expected compressor lease while provider blocked, got %+v ok=%v", lease, ok)
	}

	editCtx, cancel := context.WithTimeout(ctx, time.Second)
	updated, editErr := sp.Chat.EditRow(editCtx, created.ID, row.ID, row.Revision, "edited text after lease")
	cancel()
	if editErr != nil {
		releaseProvider()
		t.Fatalf("EditRow while provider blocked: %v", editErr)
	}
	if updated.Text != "edited text after lease" {
		releaseProvider()
		t.Fatalf("edited text = %q", updated.Text)
	}
	releaseProvider()
	select {
	case err := <-errCh:
		if err != nil {
			t.Fatalf("ScanCompression: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("scan did not finish after provider release")
	}

	st := compressionTestRowState(t, sp, created.ID, row.ID)
	if st.Text != "edited text after lease" || st.CompressedText != "" || st.CompressedModel != "" {
		t.Fatalf("row after edit race = %+v", st)
	}
	if lease, ok := compressionTestLease(t, sp, created.ID, row.ID); ok {
		t.Fatalf("lease leaked after edit race: %+v", lease)
	}
	if compChanges := compressionChangesOnly(drainCompressionChanges(events)); len(compChanges) != 0 {
		t.Fatalf("CAS-rejected write published %+v", compChanges)
	}
}

func TestCompressionAdapterSkipsLeasedAndConflictingCandidates(t *testing.T) {
	t.Run("preleased", func(t *testing.T) {
		ctx := context.Background()
		sp, _, _, _ := newInternalSpace(t)
		created := createCompressionTestChat(t, sp, "Preleased")
		row := appendCompressionTestRow(t, sp, created.ID, "assistant", "preleased candidate row with enough text", 10)
		lease, err := sp.Chat.AcquireCompressionLease(ctx, created.ID, row.ID, "browser", 60000)
		if err != nil {
			t.Fatalf("AcquireCompressionLease: %v", err)
		}
		p := &recordingCompressionProvider{name: "llmlingua2"}
		w := newTestCompressionWorker(sp, nil)
		if err := w.ScanCompression(ctx, compressionTestConfig(), p); err != nil {
			t.Fatalf("ScanCompression: %v", err)
		}
		if calls := p.recordedCalls(); len(calls) != 0 {
			t.Fatalf("provider called for preleased row: %q", calls)
		}
		got, ok := compressionTestLease(t, sp, created.ID, row.ID)
		if !ok || got.Owner != "browser" || got.Token != lease.Token {
			t.Fatalf("browser lease altered: %+v ok=%v", got, ok)
		}
		if st := compressionTestRowState(t, sp, created.ID, row.ID); st.CompressedText != "" {
			t.Fatalf("preleased row compressed: %+v", st)
		}
	})

	t.Run("provider callback conflict", func(t *testing.T) {
		ctx := context.Background()
		sp, _, _, _ := newInternalSpace(t)
		created := createCompressionTestChat(t, sp, "Conflict")
		rFirst := appendCompressionTestRow(t, sp, created.ID, "assistant", "first candidate row with enough text", 10)
		rSecond := appendCompressionTestRow(t, sp, created.ID, "assistant", "second candidate row with enough text", 20)
		var browserLease compress.Lease
		var acquireErr error
		p := &recordingCompressionProvider{name: "llmlingua2", fn: func(ctx context.Context, text string, rate float64) (string, error) {
			if text == rFirst.Text {
				browserLease, acquireErr = sp.Chat.AcquireCompressionLease(ctx, created.ID, rSecond.ID, "browser", 60000)
			}
			return "compressed:" + text, nil
		}}
		cfg := compressionTestConfig()
		w := newTestCompressionWorker(sp, nil)
		if err := w.ScanCompression(ctx, cfg, p); err != nil {
			t.Fatalf("ScanCompression: %v", err)
		}
		if acquireErr != nil {
			t.Fatalf("provider callback browser lease: %v", acquireErr)
		}
		calls := p.recordedCalls()
		if len(calls) != 1 || calls[0] != rFirst.Text {
			t.Fatalf("provider calls = %q, want only first candidate", calls)
		}
		stFirst := compressionTestRowState(t, sp, created.ID, rFirst.ID)
		if stFirst.CompressedText != "compressed:"+rFirst.Text || stFirst.CompressedModel != cfg.Model {
			t.Fatalf("first candidate row = %+v", stFirst)
		}
		if _, ok := compressionTestLease(t, sp, created.ID, rFirst.ID); ok {
			t.Fatal("first candidate lease not released")
		}
		stSecond := compressionTestRowState(t, sp, created.ID, rSecond.ID)
		if stSecond.CompressedText != "" || stSecond.CompressedModel != "" {
			t.Fatalf("second candidate row compressed despite conflict: %+v", stSecond)
		}
		got, ok := compressionTestLease(t, sp, created.ID, rSecond.ID)
		if !ok || got.Owner != "browser" || got.Token != browserLease.Token {
			t.Fatalf("browser lease on second candidate altered: %+v ok=%v", got, ok)
		}
	})
}

func TestCompressionAdapterNoEnabledEnginesSkipsCandidates(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	created := createCompressionTestChat(t, sp, "No Engines")
	row := appendCompressionTestRow(t, sp, created.ID, "assistant", "candidate row with no enabled engine", 10)
	p := &recordingCompressionProvider{name: "llmlingua2"}
	cfg := compressionTestConfig()
	cfg.Engines = []compressor.EngineConfig{
		{ID: "browser", Enabled: false},
		{ID: "server", Enabled: false},
	}
	w := newTestCompressionWorker(sp, nil)
	if err := w.ScanCompression(ctx, cfg, p); err != nil {
		t.Fatalf("ScanCompression: %v", err)
	}
	if calls := p.recordedCalls(); len(calls) != 0 {
		t.Fatalf("provider called with no enabled engines: %q", calls)
	}
	if st := compressionTestRowState(t, sp, created.ID, row.ID); st.CompressedText != "" {
		t.Fatalf("row compressed with no enabled engines: %+v", st)
	}
	if _, ok := compressionTestLease(t, sp, created.ID, row.ID); ok {
		t.Fatal("lease left with no enabled engines")
	}
}

func TestBrowserClaimsWhenServerEngineSwitchedOff(t *testing.T) {
	ctx := context.Background()
	engines := []any{
		map[string]any{"id": "server", "enabled": true},
		map[string]any{"id": "browser", "enabled": true},
	}
	for name, tc := range map[string]struct {
		mutateApp func(map[string]any)
		patch     map[string]any
	}{
		"app_enabled_false": {mutateApp: func(app map[string]any) {
			mutateCompressionServer(app, func(server map[string]any) { server["enabled"] = false })
		}},
		"use_server_false":   {patch: map[string]any{"use_server": false}},
		"server_profile_off": {patch: map[string]any{"server_profile": "off"}},
	} {
		t.Run(name, func(t *testing.T) {
			f := newCompressionTestFixture(t, true, tc.mutateApp)
			section := map[string]any{"keep_turns": 0, "min_chars": 1, "engines": engines}
			for key, value := range tc.patch {
				section[key] = value
			}
			patchCompressionProfile(t, f.sp, map[string]any{"compression": section})
			created := createCompressionTestChat(t, f.sp, name)
			row := appendCompressionTestRow(t, f.sp, created.ID, "assistant", "row only the browser may compress", 10)
			res, err := f.sp.ClaimCompression(ctx, "sess")
			if err != nil {
				t.Fatal(err)
			}
			if !res.Enabled || len(res.Claims) != 1 || res.Claims[0].TurnID != row.ID {
				t.Fatalf("claim = %+v, want the row", res)
			}
		})
	}
}

func TestCompressionRunnerDisabledConfigsDoNotCompress(t *testing.T) {
	cases := []struct {
		name      string
		mutateApp func(map[string]any)
		patch     map[string]any
	}{
		{
			name: "app_enabled_false",
			mutateApp: func(app map[string]any) {
				mutateCompressionServer(app, func(server map[string]any) {
					server["enabled"] = false
				})
			},
		},
		{
			name:  "profile_use_server_false",
			patch: map[string]any{"compression": map[string]any{"use_server": false}},
		},
		{
			name:  "profile_server_profile_off",
			patch: map[string]any{"compression": map[string]any{"server_profile": "off"}},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := newCompressionTestFixture(t, false, tc.mutateApp)
			if tc.patch != nil {
				patchCompressionProfile(t, f.sp, tc.patch)
			}
			f.startWorker()
			waitCompressionTest(t, 2*time.Second, "initial config tick", func() bool {
				return f.appCallsCount() >= 1
			})
			before := f.appCallsCount()
			created := createCompressionTestChat(t, f.sp, "Disabled "+tc.name)
			row := appendCompressionTestRow(t, f.sp, created.ID, "assistant",
				"eligible row text that must not be compressed when disabled", 10)
			f.sp.EnqueueCompression(created.ID)
			waitCompressionTest(t, 2*time.Second, "config tick after enqueue", func() bool {
				return f.appCallsCount() > before
			})
			time.Sleep(30 * time.Millisecond)
			st := compressionTestRowState(t, f.sp, created.ID, row.ID)
			if st.CompressedText != "" || st.CompressedModel != "" {
				t.Fatalf("disabled compression wrote row: %+v", st)
			}
			if lease, ok := compressionTestLease(t, f.sp, created.ID, row.ID); ok {
				t.Fatalf("disabled compression left lease: %+v", lease)
			}
		})
	}
}

func TestCompressionRunnerProfileDisableAfterStartStopsFutureScans(t *testing.T) {
	f := newCompressionTestFixture(t, true, nil)
	f.useSidecar()
	patchCompressionProfile(t, f.sp, map[string]any{"compression": map[string]any{"keep_turns": 0, "min_chars": 1}})
	created := createCompressionTestChat(t, f.sp, "Dynamic Disable")
	first := appendCompressionTestRow(t, f.sp, created.ID, "assistant",
		"first row that should be compressed by the enabled compression worker", 10)
	waitCompressionTest(t, 3*time.Second, "first row compressed", func() bool {
		return compressionTestRowDone(f.sp, created.ID, first.ID)
	})
	stFirst := compressionTestRowState(t, f.sp, created.ID, first.ID)
	if stFirst.CompressedText == "" || stFirst.CompressedModel != "test-model" {
		t.Fatalf("first compressed row = %+v", stFirst)
	}

	beforePatch := f.appCallsCount()
	patchCompressionProfile(t, f.sp, map[string]any{"compression": map[string]any{"use_server": false}})
	waitCompressionTest(t, 2*time.Second, "profile disable config tick", func() bool {
		return f.appCallsCount() > beforePatch
	})
	second := appendCompressionTestRow(t, f.sp, created.ID, "assistant",
		"second row must stay uncompressed after the profile disables server compression", 20)
	beforeWake := f.appCallsCount()
	f.sp.EnqueueCompression(created.ID)
	waitCompressionTest(t, 2*time.Second, "config tick after disable enqueue", func() bool {
		return f.appCallsCount() > beforeWake
	})
	time.Sleep(50 * time.Millisecond)
	stSecond := compressionTestRowState(t, f.sp, created.ID, second.ID)
	if stSecond.CompressedText != "" || stSecond.CompressedModel != "" {
		t.Fatalf("second row compressed after profile disable: %+v", stSecond)
	}
	if lease, ok := compressionTestLease(t, f.sp, created.ID, second.ID); ok {
		t.Fatalf("second row lease left after profile disable: %+v", lease)
	}
	if still := compressionTestRowState(t, f.sp, created.ID, first.ID); still.CompressedText == "" {
		t.Fatalf("first compressed row lost compression after profile disable: %+v", still)
	}
}

func TestCompressionAdapterContinuesAfterProviderErrors(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	chatA := createCompressionTestChat(t, sp, "Error A")
	chatB := createCompressionTestChat(t, sp, "Error B")
	failA := appendCompressionTestRow(t, sp, chatA.ID, "assistant", "FAIL candidate one from chat a", 10)
	okA := appendCompressionTestRow(t, sp, chatA.ID, "assistant", "ok candidate two from chat a", 20)
	failB := appendCompressionTestRow(t, sp, chatB.ID, "assistant", "FAIL candidate from chat b", 10)
	p := &recordingCompressionProvider{name: "llmlingua2", fn: func(_ context.Context, text string, _ float64) (string, error) {
		if strings.Contains(text, "FAIL") {
			return "", errors.New("synthetic provider failure")
		}
		return "compressed:" + text, nil
	}}
	cfg := compressionTestConfig()
	cfg.MaxPerScan = 5
	w := newTestCompressionWorker(sp, nil)
	if err := w.ScanCompression(ctx, cfg, p); err != nil {
		t.Fatalf("ScanCompression: %v", err)
	}
	if calls := p.recordedCalls(); len(calls) != 3 {
		t.Fatalf("provider calls = %q, want 3 candidates attempted", calls)
	}
	stOk := compressionTestRowState(t, sp, chatA.ID, okA.ID)
	if stOk.CompressedText != "compressed:"+okA.Text || stOk.CompressedModel != cfg.Model {
		t.Fatalf("successful candidate row = %+v", stOk)
	}
	if _, ok := compressionTestLease(t, sp, chatA.ID, okA.ID); ok {
		t.Fatal("successful candidate lease not released")
	}
	for _, item := range []struct {
		chatID string
		row    chat.Row
	}{{chatA.ID, failA}, {chatB.ID, failB}} {
		st := compressionTestRowState(t, sp, item.chatID, item.row.ID)
		if st.CompressedText != "" || st.CompressedModel != "" {
			t.Fatalf("failed candidate row %s compressed: %+v", item.row.ID, st)
		}
		if lease, ok := compressionTestLease(t, sp, item.chatID, item.row.ID); ok {
			t.Fatalf("failed candidate lease leaked: %+v", lease)
		}
	}
}

func TestCompressionAdapterCancellationReturnsCtxErrorAndReleasesLease(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	created := createCompressionTestChat(t, sp, "Cancel")
	row := appendCompressionTestRow(t, sp, created.ID, "assistant", "candidate row for cancellation during provider call", 10)
	entered := make(chan struct{}, 1)
	scanCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	p := &recordingCompressionProvider{name: "llmlingua2", fn: func(ctx context.Context, _ string, _ float64) (string, error) {
		select {
		case entered <- struct{}{}:
		default:
		}
		<-ctx.Done()
		return "", ctx.Err()
	}}
	w := newTestCompressionWorker(sp, nil)
	errCh := make(chan error, 1)
	go func() {
		errCh <- w.ScanCompression(scanCtx, compressionTestConfig(), p)
	}()
	select {
	case <-entered:
	case <-time.After(2 * time.Second):
		t.Fatal("provider was not called")
	}
	if lease, ok := compressionTestLease(t, sp, created.ID, row.ID); !ok || lease.Owner != compressionLeaseOwner {
		cancel()
		t.Fatalf("expected compressor lease before cancel, got %+v ok=%v", lease, ok)
	}
	cancel()
	var err error
	select {
	case err = <-errCh:
	case <-time.After(2 * time.Second):
		t.Fatal("scan did not return after cancel")
	}
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("scan error = %v, want context.Canceled", err)
	}
	if lease, ok := compressionTestLease(t, sp, created.ID, row.ID); ok {
		t.Fatalf("lease leaked after canceled scan: %+v", lease)
	}
	if st := compressionTestRowState(t, sp, created.ID, row.ID); st.CompressedText != "" {
		t.Fatalf("canceled scan wrote row: %+v", st)
	}
}

func TestCompressionAdapterSkipsMissingLockedAndClosedChats(t *testing.T) {
	t.Run("missing file ghost skipped", func(t *testing.T) {
		ctx := context.Background()
		sp, _, _, _ := newInternalSpace(t)
		ghost := createCompressionTestChat(t, sp, "Ghost")
		ghostPath, err := sp.Chats.Path(ghost.ID)
		if err != nil {
			t.Fatalf("Chats.Path: %v", err)
		}
		if err := sp.Chats.Delete(ctx, ghost.ID); err != nil {
			t.Fatalf("Chats.Delete ghost: %v", err)
		}
		if _, err := os.Stat(ghostPath); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("ghost chat file exists before scan: %v", err)
		}
		live := createCompressionTestChat(t, sp, "Live")
		row := appendCompressionTestRow(t, sp, live.ID, "assistant", "live row compressed while ghost chat file is missing", 10)
		cfg := compressionTestConfig()
		p := &recordingCompressionProvider{name: "llmlingua2"}
		w := newTestCompressionWorker(sp, nil)
		if err := w.ScanCompression(ctx, cfg, p); err != nil {
			t.Fatalf("ScanCompression: %v", err)
		}
		if calls := p.recordedCalls(); len(calls) != 1 || calls[0] != row.Text {
			t.Fatalf("provider calls = %q, want live row only", calls)
		}
		st := compressionTestRowState(t, sp, live.ID, row.ID)
		if st.CompressedText != "compressed:"+row.Text || st.CompressedModel != cfg.Model {
			t.Fatalf("live row = %+v", st)
		}
		if _, err := os.Stat(ghostPath); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("ghost chat file recreated by scan: %v", err)
		}
		chats, err := sp.Chat.List(ctx)
		if err != nil || len(chats) != 2 {
			t.Fatalf("Chat.List = %v, %v; want 2 registered chats", chats, err)
		}
	})

	t.Run("held session deadline returns ctx error without lease", func(t *testing.T) {
		ctx := context.Background()
		sp, _, _, _ := newInternalSpace(t)
		created := createCompressionTestChat(t, sp, "Locked")
		row := appendCompressionTestRow(t, sp, created.ID, "assistant", "locked chat row that cannot be scanned in time", 10)
		held, err := sp.Chats.Acquire(ctx, created.ID)
		if err != nil {
			t.Fatalf("Chats.Acquire: %v", err)
		}
		scanCtx, cancel := context.WithTimeout(ctx, 80*time.Millisecond)
		p := &recordingCompressionProvider{name: "llmlingua2"}
		w := newTestCompressionWorker(sp, nil)
		scanErr := w.ScanCompression(scanCtx, compressionTestConfig(), p)
		cancel()
		held.Release()
		if !errors.Is(scanErr, context.DeadlineExceeded) {
			t.Fatalf("locked scan error = %v, want deadline exceeded", scanErr)
		}
		if calls := p.recordedCalls(); len(calls) != 0 {
			t.Fatalf("provider called for locked chat: %q", calls)
		}
		if lease, ok := compressionTestLease(t, sp, created.ID, row.ID); ok {
			t.Fatalf("locked scan leaked lease: %+v", lease)
		}
		if st := compressionTestRowState(t, sp, created.ID, row.ID); st.CompressedText != "" {
			t.Fatalf("locked scan wrote row: %+v", st)
		}
	})

	t.Run("closed store error logged and skipped", func(t *testing.T) {
		ctx := context.Background()
		sp, _, _, _ := newInternalSpace(t)
		created := createCompressionTestChat(t, sp, "Closed Store")
		appendCompressionTestRow(t, sp, created.ID, "assistant", "row whose store is closed before scanning", 10)
		if err := sp.Chats.Close(); err != nil {
			t.Fatalf("Chats.Close: %v", err)
		}
		var logMu sync.Mutex
		var logs []string
		logf := func(format string, args ...any) {
			logMu.Lock()
			logs = append(logs, fmt.Sprintf(format, args...))
			logMu.Unlock()
		}
		p := &recordingCompressionProvider{name: "llmlingua2"}
		w := newTestCompressionWorker(sp, logf)
		if err := w.ScanCompression(ctx, compressionTestConfig(), p); err != nil {
			t.Fatalf("ScanCompression with closed store = %v, want nil", err)
		}
		if calls := p.recordedCalls(); len(calls) != 0 {
			t.Fatalf("provider called with closed store: %q", calls)
		}
		logMu.Lock()
		joined := strings.Join(logs, "\n")
		logMu.Unlock()
		if !strings.Contains(joined, "store is closed") {
			t.Fatalf("closed store skip not logged: %q", joined)
		}
	})
}

func TestCompressionClearChatCountsClearsAndPublishes(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	created := createCompressionTestChat(t, sp, "Clear Chat")
	rCompressed := appendCompressionTestRow(t, sp, created.ID, "assistant", "compressed row for clear path", 10)
	rLeaseOnly := appendCompressionTestRow(t, sp, created.ID, "assistant", "lease-only row for clear path", 20)
	rBoth := appendCompressionTestRow(t, sp, created.ID, "assistant", "compressed and leased row for clear path", 30)
	appendCompressionTestRow(t, sp, created.ID, "assistant", "clean row with no compression state", 40)

	lease, err := sp.Chat.AcquireCompressionLease(ctx, created.ID, rCompressed.ID, "browser", 60000)
	if err != nil {
		t.Fatalf("AcquireCompressionLease compressed: %v", err)
	}
	if written, err := sp.Chat.WriteCompressed(ctx, created.ID, rCompressed.ID, rCompressed.Text, "compressed one", lease.Token, "model-a"); err != nil || !written {
		t.Fatalf("WriteCompressed compressed = %v, %v; want true, nil", written, err)
	}
	if err := sp.Chat.ReleaseCompressionLease(ctx, created.ID, rCompressed.ID, lease.Token); err != nil {
		t.Fatalf("ReleaseCompressionLease compressed: %v", err)
	}
	if _, err := sp.Chat.AcquireCompressionLease(ctx, created.ID, rLeaseOnly.ID, "browser", 60000); err != nil {
		t.Fatalf("AcquireCompressionLease lease-only: %v", err)
	}
	bothLease, err := sp.Chat.AcquireCompressionLease(ctx, created.ID, rBoth.ID, "browser", 60000)
	if err != nil {
		t.Fatalf("AcquireCompressionLease both: %v", err)
	}
	if written, err := sp.Chat.WriteCompressed(ctx, created.ID, rBoth.ID, rBoth.Text, "compressed both", bothLease.Token, "model-b"); err != nil || !written {
		t.Fatalf("WriteCompressed both = %v, %v; want true, nil", written, err)
	}

	events, unsub := sp.Notify.Subscribe(chat.TopicChanged)
	defer unsub()

	count, err := sp.ClearChatCompression(ctx, created.ID)
	if err != nil || count != 3 {
		t.Fatalf("ClearChatCompression = %d, %v; want 3, nil", count, err)
	}
	for _, row := range []chat.Row{rCompressed, rLeaseOnly, rBoth} {
		st := compressionTestRowState(t, sp, created.ID, row.ID)
		if st.CompressedText != "" || st.CompressedAt != 0 || st.CompressedModel != "" {
			t.Fatalf("clear left compressed state on %s: %+v", row.ID, st)
		}
		if lease, ok := compressionTestLease(t, sp, created.ID, row.ID); ok {
			t.Fatalf("clear left lease on %s: %+v", row.ID, lease)
		}
	}
	if turns, err := sp.Chat.StoredCompressionTurns(ctx, created.ID); err != nil || len(turns) != 0 {
		t.Fatalf("StoredCompressionTurns after clear = %v, %v; want empty", turns, err)
	}
	changes := drainCompressionChanges(events)
	expectedIDs := []string{rCompressed.ID, rLeaseOnly.ID, rBoth.ID}
	sort.Strings(expectedIDs)
	if len(changes) != len(expectedIDs) {
		t.Fatalf("clear changes = %+v, want %d ChangeCompression events", changes, len(expectedIDs))
	}
	for i, ch := range changes {
		if ch.Kind != scroll.ChangeCompression || ch.ChatID != created.ID ||
			ch.OldestTouched != expectedIDs[i] || ch.RefID != expectedIDs[i] {
			t.Fatalf("clear change[%d] = %+v, want turn %s", i, ch, expectedIDs[i])
		}
	}

	count, err = sp.ClearChatCompression(ctx, created.ID)
	if err != nil || count != 0 {
		t.Fatalf("ClearChatCompression repeat = %d, %v; want 0, nil", count, err)
	}
	if repeatChanges := drainCompressionChanges(events); len(repeatChanges) != 0 {
		t.Fatalf("repeat clear published %+v", repeatChanges)
	}

	clearRow := appendCompressionTestRow(t, sp, created.ID, "assistant", "single turn clear delegation row", 50)
	turnLease, err := sp.Chat.AcquireCompressionLease(ctx, created.ID, clearRow.ID, "browser", 60000)
	if err != nil {
		t.Fatalf("AcquireCompressionLease single: %v", err)
	}
	if written, err := sp.Chat.WriteCompressed(ctx, created.ID, clearRow.ID, clearRow.Text, "compressed turn", turnLease.Token, "model-c"); err != nil || !written {
		t.Fatalf("WriteCompressed single = %v, %v; want true, nil", written, err)
	}
	drainCompressionChanges(events)

	changed, err := sp.ClearCompressionTurn(ctx, created.ID, clearRow.ID)
	if err != nil || !changed {
		t.Fatalf("ClearCompressionTurn = %v, %v; want true, nil", changed, err)
	}
	stClear := compressionTestRowState(t, sp, created.ID, clearRow.ID)
	if stClear.CompressedText != "" || stClear.CompressedAt != 0 || stClear.CompressedModel != "" {
		t.Fatalf("ClearCompressionTurn left state: %+v", stClear)
	}
	if lease, ok := compressionTestLease(t, sp, created.ID, clearRow.ID); ok {
		t.Fatalf("ClearCompressionTurn left lease: %+v", lease)
	}
	turnChanges := drainCompressionChanges(events)
	if len(turnChanges) != 1 || turnChanges[0].Kind != scroll.ChangeCompression || turnChanges[0].RefID != clearRow.ID {
		t.Fatalf("ClearCompressionTurn changes = %+v", turnChanges)
	}
	if changed, err := sp.ClearCompressionTurn(ctx, created.ID, clearRow.ID); err != nil || changed {
		t.Fatalf("ClearCompressionTurn repeat = %v, %v; want false, nil", changed, err)
	}

	if _, err := sp.ClearChatCompression(ctx, "missing-chat"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("ClearChatCompression missing chat err = %v, want not_found", err)
	}
	if _, err := sp.ClearCompressionTurn(ctx, "missing-chat", "turn"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("ClearCompressionTurn missing chat err = %v, want not_found", err)
	}
	var nilSpace *Space
	if _, err := nilSpace.ClearChatCompression(ctx, created.ID); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("nil space ClearChatCompression err = %v, want not_configured", err)
	}
	if _, err := nilSpace.ClearCompressionTurn(ctx, created.ID, clearRow.ID); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("nil space ClearCompressionTurn err = %v, want not_configured", err)
	}
	nilSpace.EnqueueCompression(created.ID)
}

func TestCompressionProfileResetKeepsStoredTextUntilExplicitClear(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	if sp.compression != nil {
		t.Fatal("compression worker started without AppValues")
	}
	created := createCompressionTestChat(t, sp, "Reset Chat")
	row := appendCompressionTestRow(t, sp, created.ID, "assistant", "stored compressed text should survive profile reset", 10)
	lease, err := sp.Chat.AcquireCompressionLease(ctx, created.ID, row.ID, "browser", 60000)
	if err != nil {
		t.Fatalf("AcquireCompressionLease: %v", err)
	}
	if written, err := sp.Chat.WriteCompressed(ctx, created.ID, row.ID, row.Text, "stored compressed body", lease.Token, "test-model"); err != nil || !written {
		t.Fatalf("WriteCompressed = %v, %v; want true, nil", written, err)
	}
	if err := sp.Chat.ReleaseCompressionLease(ctx, created.ID, row.ID, lease.Token); err != nil {
		t.Fatalf("ReleaseCompressionLease: %v", err)
	}

	if err := sp.Seeds.ResetProfile(ctx, seed.ResetOptions{}); err != nil {
		t.Fatalf("ResetProfile: %v", err)
	}
	st := compressionTestRowState(t, sp, created.ID, row.ID)
	if st.CompressedText != "stored compressed body" || st.CompressedModel != "test-model" {
		t.Fatalf("profile reset cleared stored compression: %+v", st)
	}
	turns, err := sp.Chat.StoredCompressionTurns(ctx, created.ID)
	if err != nil || len(turns) != 1 || turns[0] != row.ID {
		t.Fatalf("StoredCompressionTurns after reset = %v, %v; want [%s]", turns, err, row.ID)
	}

	// No worker is configured, so the explicit clear path cannot call a provider.
	count, err := sp.ClearChatCompression(ctx, created.ID)
	if err != nil || count != 1 {
		t.Fatalf("ClearChatCompression after reset = %d, %v; want 1, nil", count, err)
	}
	st = compressionTestRowState(t, sp, created.ID, row.ID)
	if st.CompressedText != "" || st.CompressedAt != 0 || st.CompressedModel != "" {
		t.Fatalf("explicit clear left state after reset: %+v", st)
	}
	turns, err = sp.Chat.StoredCompressionTurns(ctx, created.ID)
	if err != nil || len(turns) != 0 {
		t.Fatalf("StoredCompressionTurns after explicit clear = %v, %v; want empty", turns, err)
	}
}

func TestCompressionRunnerStartsAndCompressesOnWake(t *testing.T) {
	f := newCompressionTestFixture(t, true, nil)
	f.useSidecar()
	if f.sp.compression == nil {
		t.Fatal("compression worker not started when AppValues is configured")
	}
	patchCompressionProfile(t, f.sp, map[string]any{"compression": map[string]any{"keep_turns": 0, "min_chars": 1}})
	created := createCompressionTestChat(t, f.sp, "Woken")
	first := appendCompressionTestRow(t, f.sp, created.ID, "assistant",
		"mutation wake should compress this row without an explicit enqueue call", 10)
	waitCompressionTest(t, 3*time.Second, "first row compressed by mutation wake", func() bool {
		return compressionTestRowDone(f.sp, created.ID, first.ID)
	})
	stFirst := compressionTestRowState(t, f.sp, created.ID, first.ID)
	if stFirst.CompressedText == "" || stFirst.CompressedModel != "test-model" {
		t.Fatalf("first compressed row = %+v", stFirst)
	}
	second := appendCompressionTestRow(t, f.sp, created.ID, "assistant",
		"explicit enqueue wake should compress the second eligible row", 20)
	f.sp.EnqueueCompression(created.ID)
	waitCompressionTest(t, 3*time.Second, "second row compressed by enqueue wake", func() bool {
		return compressionTestRowDone(f.sp, created.ID, second.ID)
	})
	stSecond := compressionTestRowState(t, f.sp, created.ID, second.ID)
	if stSecond.CompressedText == "" || stSecond.CompressedModel != "test-model" {
		t.Fatalf("second compressed row = %+v", stSecond)
	}

	start := time.Now()
	if err := f.sp.Close(); err != nil {
		t.Fatalf("Space.Close: %v", err)
	}
	if elapsed := time.Since(start); elapsed > 2*time.Second {
		t.Fatalf("Space.Close took %s, want prompt close", elapsed)
	}
	if err := f.sp.Close(); err != nil {
		t.Fatalf("Space.Close second call: %v", err)
	}
}

func TestCompressionWorkerCloseWithBlockedProviderCleansLease(t *testing.T) {
	ctx := context.Background()
	entered := make(chan struct{}, 1)
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case entered <- struct{}{}:
		default:
		}
		select {
		case <-r.Context().Done():
		case <-release:
		}
	}))
	defer func() {
		close(release)
		srv.Close()
	}()

	f := newCompressionTestFixture(t, true, func(app map[string]any) {
		mutateCompressionServer(app, func(server map[string]any) {
			server["endpoint"] = srv.URL
			server["timeout_secs"] = 30
			server["enabled"] = true
		})
	})
	f.setHealthy(true)
	patchCompressionProfile(t, f.sp, map[string]any{"compression": map[string]any{"keep_turns": 0, "min_chars": 1}})
	created := createCompressionTestChat(t, f.sp, "Blocked")
	row := appendCompressionTestRow(t, f.sp, created.ID, "assistant",
		"blocked provider row with enough text to be selected for compression", 10)
	select {
	case <-entered:
	case <-time.After(3 * time.Second):
		t.Fatal("sidecar provider was not called")
	}
	if lease, ok := compressionTestLease(t, f.sp, created.ID, row.ID); !ok || lease.Owner != compressionLeaseOwner {
		t.Fatalf("expected compressor lease while provider blocked, got %+v ok=%v", lease, ok)
	}

	start := time.Now()
	if err := f.sp.Close(); err != nil {
		t.Fatalf("Space.Close: %v", err)
	}
	if elapsed := time.Since(start); elapsed > 3*time.Second {
		t.Fatalf("Space.Close took %s with blocked provider, want prompt ctx cancellation", elapsed)
	}
	if err := f.sp.Close(); err != nil {
		t.Fatalf("Space.Close second call: %v", err)
	}

	f.release()
	if err := f.mgr.Close(ctx); err != nil {
		t.Fatalf("Manager.Close: %v", err)
	}
	m2 := NewManager(f.dataDir, f.defs, f.clk.Now, Options{IdleTTL: time.Hour})
	sp2, release2, err := m2.BeginUse(ctx, f.accountID)
	if err != nil {
		t.Fatalf("reopen BeginUse: %v", err)
	}
	defer func() {
		release2()
		_ = m2.Close(ctx)
	}()
	turns, err := sp2.Chat.StoredCompressionTurns(ctx, created.ID)
	if err != nil {
		t.Fatalf("StoredCompressionTurns after close: %v", err)
	}
	if len(turns) != 0 {
		t.Fatalf("lease leaked after Space.Close: %v", turns)
	}
	st := compressionTestRowState(t, sp2, created.ID, row.ID)
	if st.CompressedText != "" || st.CompressedModel != "" {
		t.Fatalf("row compressed after canceled close: %+v", st)
	}
}

func TestCompressionWorkerDisabledWithoutAppValues(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	if sp.compression != nil {
		t.Fatal("compression worker started without AppValues")
	}
	created := createCompressionTestChat(t, sp, "No Worker")
	row := appendCompressionTestRow(t, sp, created.ID, "assistant", "row must not be compressed without a compression worker", 10)
	sp.EnqueueCompression(created.ID)
	time.Sleep(60 * time.Millisecond)
	st := compressionTestRowState(t, sp, created.ID, row.ID)
	if st.CompressedText != "" || st.CompressedModel != "" {
		t.Fatalf("background compression ran without worker: %+v", st)
	}
	if lease, ok := compressionTestLease(t, sp, created.ID, row.ID); ok {
		t.Fatalf("background lease created without worker: %+v", lease)
	}
	if count, err := sp.ClearChatCompression(ctx, created.ID); err != nil || count != 0 {
		t.Fatalf("ClearChatCompression without worker = %d, %v; want 0, nil", count, err)
	}
}

func browserOnlyCompressionProfile() map[string]any {
	return map[string]any{"compression": map[string]any{
		"keep_turns": 0,
		"min_chars":  1,
		"engines": []any{
			map[string]any{"id": "browser", "enabled": true},
			map[string]any{"id": "server", "enabled": false},
		},
	}}
}

func TestClaimCompressionLeasesCandidatesAndWritesThroughCAS(t *testing.T) {
	ctx := context.Background()
	f := newCompressionTestFixture(t, true, nil)
	patchCompressionProfile(t, f.sp, browserOnlyCompressionProfile())
	created := createCompressionTestChat(t, f.sp, "Browser Claim")
	rFirst := appendCompressionTestRow(t, f.sp, created.ID, "assistant", "first claimable row with enough text for browser compression", 10)
	rSecond := appendCompressionTestRow(t, f.sp, created.ID, "assistant", "second claimable row with enough text for browser compression", 20)

	res, err := f.sp.ClaimCompression(ctx, "sess-1")
	if err != nil {
		t.Fatalf("ClaimCompression: %v", err)
	}
	if !res.Enabled {
		t.Fatalf("claim result = %+v, want enabled", res)
	}
	if res.Settings.Rate != 0.65 || res.Settings.Model != "auto" || res.Settings.Quantize != "auto" ||
		!res.Settings.DropConsecutive || len(res.Settings.ForceTokens) != 31 {
		t.Fatalf("claim settings = %+v", res.Settings)
	}
	if len(res.Claims) != 2 || res.Claims[0].TurnID != rFirst.ID || res.Claims[1].TurnID != rSecond.ID {
		t.Fatalf("claims = %+v, want first two rows oldest-first", res.Claims)
	}
	for _, claim := range res.Claims {
		if claim.ChatID != created.ID || claim.LeaseToken == "" || claim.ExpiresAt == 0 {
			t.Fatalf("claim = %+v", claim)
		}
		lease, ok := compressionTestLease(t, f.sp, created.ID, claim.TurnID)
		if !ok || lease.Owner != "browser:sess-1" || lease.Token != claim.LeaseToken {
			t.Fatalf("claim lease = %+v ok=%v, want browser:sess-1 with claim token", lease, ok)
		}
	}
	if !f.sp.browserReadyNow(f.clk.Now()) {
		t.Fatal("claim did not mark the browser session ready")
	}

	first := res.Claims[0]
	written, err := f.sp.Chat.WriteCompressed(ctx, created.ID, first.TurnID, first.Text, "browser compressed", first.LeaseToken, "browser-model")
	if err != nil || !written {
		t.Fatalf("WriteCompressed via claim lease = %v, %v; want true, nil", written, err)
	}
	if err := f.sp.Chat.ReleaseCompressionLease(ctx, created.ID, first.TurnID, first.LeaseToken); err != nil {
		t.Fatalf("ReleaseCompressionLease: %v", err)
	}
	st := compressionTestRowState(t, f.sp, created.ID, rFirst.ID)
	if st.CompressedText != "browser compressed" || st.CompressedModel != "browser-model" {
		t.Fatalf("browser-written row = %+v", st)
	}

	// Re-claim skips the now-compressed row; the still-leased row is already
	// held by this session, so release it (abandon) and re-claim to get it back.
	second := res.Claims[1]
	if err := f.sp.Chat.ReleaseCompressionLease(ctx, created.ID, second.TurnID, second.LeaseToken); err != nil {
		t.Fatalf("ReleaseCompressionLease second: %v", err)
	}
	res2, err := f.sp.ClaimCompression(ctx, "sess-1")
	if err != nil {
		t.Fatalf("second ClaimCompression: %v", err)
	}
	if len(res2.Claims) != 1 || res2.Claims[0].TurnID != rSecond.ID {
		t.Fatalf("second claims = %+v, want only the uncompressed row", res2.Claims)
	}

	if _, err := f.sp.ClaimCompression(ctx, "  "); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("blank session claim err = %v, want validation", err)
	}
}

func TestClaimCompressionDisabledAndConflictSkip(t *testing.T) {
	ctx := context.Background()
	f := newCompressionTestFixture(t, true, nil)
	patchCompressionProfile(t, f.sp, map[string]any{"compression": map[string]any{
		"keep_turns": 0,
		"min_chars":  1,
		"engines": []any{
			map[string]any{"id": "browser", "enabled": false},
			map[string]any{"id": "server", "enabled": true},
		},
	}})
	res, err := f.sp.ClaimCompression(ctx, "sess-off")
	if err != nil {
		t.Fatalf("disabled ClaimCompression: %v", err)
	}
	if res.Enabled || len(res.Claims) != 0 {
		t.Fatalf("disabled claim = %+v, want enabled=false with no claims", res)
	}

	patchCompressionProfile(t, f.sp, browserOnlyCompressionProfile())
	created := createCompressionTestChat(t, f.sp, "Claim Conflict")
	rLeased := appendCompressionTestRow(t, f.sp, created.ID, "assistant", "server leased row that must be skipped by browser claim", 10)
	rFree := appendCompressionTestRow(t, f.sp, created.ID, "assistant", "free row the browser claim should lease", 20)
	lease, err := f.sp.Chat.AcquireCompressionLease(ctx, created.ID, rLeased.ID, "server", 60000)
	if err != nil {
		t.Fatalf("AcquireCompressionLease seed: %v", err)
	}
	res, err = f.sp.ClaimCompression(ctx, "sess-2")
	if err != nil {
		t.Fatalf("ClaimCompression: %v", err)
	}
	if len(res.Claims) != 1 || res.Claims[0].TurnID != rFree.ID {
		t.Fatalf("conflict claims = %+v, want only the free row", res.Claims)
	}
	got, ok := compressionTestLease(t, f.sp, created.ID, rLeased.ID)
	if !ok || got.Owner != "server" || got.Token != lease.Token {
		t.Fatalf("server lease altered by claim: %+v ok=%v", got, ok)
	}
}

func TestClaimCompressionHonorsServerFirstPriority(t *testing.T) {
	ctx := context.Background()
	f := newCompressionTestFixture(t, true, nil)
	patchCompressionProfile(t, f.sp, map[string]any{"compression": map[string]any{
		"keep_turns": 0,
		"min_chars":  1,
		"engines": []any{
			map[string]any{"id": "server", "enabled": true},
			map[string]any{"id": "browser", "enabled": true},
		},
	}})
	created := createCompressionTestChat(t, f.sp, "Server First")
	row := appendCompressionTestRow(t, f.sp, created.ID, "assistant", "browser must not claim ahead of server", 10)

	f.useSidecar()
	res, err := f.sp.ClaimCompression(ctx, "sess-priority")
	if err != nil {
		t.Fatalf("ClaimCompression: %v", err)
	}
	if !res.Enabled || len(res.Claims) != 0 {
		t.Fatalf("server-first claim = %+v, want polling to continue with no claims", res)
	}
	if lease, ok := compressionTestLease(t, f.sp, created.ID, row.ID); ok && lease.Owner != compressionLeaseOwner {
		t.Fatal("browser claim acquired a lease ahead of the higher-priority server engine")
	}

	// The sidecar goes down: the browser takes over.
	f.setHealthy(false)
	row = appendCompressionTestRow(t, f.sp, created.ID, "assistant", "row added while the sidecar is down", 20)
	res, err = f.sp.ClaimCompression(ctx, "sess-priority")
	if err != nil {
		t.Fatalf("ClaimCompression with the sidecar down: %v", err)
	}
	if !res.Enabled || len(res.Claims) == 0 || res.Claims[len(res.Claims)-1].TurnID != row.ID {
		t.Fatalf("claim with the sidecar down = %+v, want the row", res)
	}
}

// A paid model the user put first is not overtaken while the server cannot work.
func TestClaimCompressionLeavesAnEarlierModelItsRows(t *testing.T) {
	f := newCompressionTestFixture(t, true, nil)
	cheap := createConnectionInternal(t, f.sp, seedProviderAPIInternal(t, f.sp), "cheap", 8192)
	patchCompressionProfile(t, f.sp, map[string]any{
		"compression.keep_turns":        0,
		"compression.min_chars":         1,
		"compression.llm.connection_id": cheap.ID,
		"compression.engines": []any{
			map[string]any{"id": "llm", "enabled": true},
			map[string]any{"id": "browser", "enabled": true},
		},
	})
	created := createCompressionTestChat(t, f.sp, "Model First")
	appendCompressionTestRow(t, f.sp, created.ID, "assistant", "the model comes first", 10)
	res, err := f.sp.ClaimCompression(t.Context(), "sess-llm")
	if err != nil || !res.Enabled || len(res.Claims) != 0 {
		t.Fatalf("claim = %+v, %v, want none", res, err)
	}
}

func TestBrowserReadinessMapIsBounded(t *testing.T) {
	f := newCompressionTestFixture(t, true, nil)
	now := f.clk.Now()
	for i := 0; i < browserSessionCap+10; i++ {
		f.sp.markBrowserClaim(fmt.Sprintf("session-%03d", i), now.Add(time.Duration(i)*250*time.Millisecond))
	}
	f.sp.browserMu.Lock()
	got := len(f.sp.browserSessions)
	_, oldestRetained := f.sp.browserSessions["session-000"]
	_, newestRetained := f.sp.browserSessions[fmt.Sprintf("session-%03d", browserSessionCap+9)]
	f.sp.browserMu.Unlock()
	if got != browserSessionCap || oldestRetained || !newestRetained {
		t.Fatalf("readiness sessions = %d, oldest retained=%v newest retained=%v", got, oldestRetained, newestRetained)
	}
}

func TestBrowserReadinessTTLPrunes(t *testing.T) {
	f := newCompressionTestFixture(t, true, nil)
	patchCompressionProfile(t, f.sp, browserOnlyCompressionProfile())
	if _, err := f.sp.ClaimCompression(context.Background(), "sess-ttl"); err != nil {
		t.Fatalf("ClaimCompression: %v", err)
	}
	if !f.sp.browserReadyNow(f.clk.Now()) {
		t.Fatal("session should be ready right after claim")
	}
	f.clk.Advance(browserReadinessTTL + time.Second)
	if f.sp.browserReadyNow(f.clk.Now()) {
		t.Fatal("session should expire after the readiness TTL")
	}
}

func TestScanCompressionDefersToReadyBrowser(t *testing.T) {
	ctx := context.Background()
	sp, clk, _, _ := newInternalSpace(t)
	created := createCompressionTestChat(t, sp, "Defer Browser")
	row := appendCompressionTestRow(t, sp, created.ID, "assistant", "deferred row with enough text for compression", 10)
	p := &recordingCompressionProvider{name: "llmlingua2"}
	w := newTestCompressionWorker(sp, nil)
	sp.markBrowserClaim("sess-defer", w.now())
	if err := w.ScanCompression(ctx, compressionTestConfig(), p); err != nil {
		t.Fatalf("ScanCompression deferred: %v", err)
	}
	if calls := p.recordedCalls(); len(calls) != 0 {
		t.Fatalf("provider called for browser-deferred row: %q", calls)
	}
	if st := compressionTestRowState(t, sp, created.ID, row.ID); st.CompressedText != "" {
		t.Fatalf("deferred row compressed by server: %+v", st)
	}
	if _, ok := compressionTestLease(t, sp, created.ID, row.ID); ok {
		t.Fatal("deferred scan left a lease on the row")
	}

	clk.Advance(browserReadinessTTL + time.Second)
	if err := w.ScanCompression(ctx, compressionTestConfig(), p); err != nil {
		t.Fatalf("ScanCompression after readiness expiry: %v", err)
	}
	if calls := p.recordedCalls(); len(calls) != 1 || calls[0] != row.Text {
		t.Fatalf("provider calls after expiry = %q, want the deferred row", calls)
	}
	if st := compressionTestRowState(t, sp, created.ID, row.ID); st.CompressedText != "compressed:"+row.Text {
		t.Fatalf("row after expiry = %+v", st)
	}
}

func TestPreviewCompressionReturnsTextAndStoresNothing(t *testing.T) {
	f := newCompressionTestFixture(t, false, nil)
	f.useSidecar()
	f.startWorker()
	ctx := context.Background()

	out, err := f.sp.PreviewCompression(ctx, "a long description of the old gate")
	if err != nil || out.Text != "model text" || out.Model != "test-model" {
		t.Fatalf("PreviewCompression = %+v, %v", out, err)
	}
	f.setHealthy(false)
	if _, err := f.sp.PreviewCompression(ctx, "another text"); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("PreviewCompression without a sidecar err = %v, want not_configured", err)
	}
}

func TestLLMCompressionWritesOnlyRowsAPromptCanUse(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	apiID := seedProviderAPIInternal(t, sp)
	scene := createConnectionInternal(t, sp, apiID, "scene", 4096)
	cheap := createConnectionInternal(t, sp, apiID, "cheap", 8192)
	c, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Long", ConnectionID: scene.ID})
	if err != nil {
		t.Fatal(err)
	}
	reply := strings.Repeat("Mira walks along the rainy road and says very little about it. ", 12)
	var rows []chat.Row
	for i := range 40 {
		rows = append(rows,
			appendCompressionTestRow(t, sp, c.ID, "user", "I walk on.", int64(2*i+1)),
			appendCompressionTestRow(t, sp, c.ID, "assistant", reply, int64(2*i+2)))
	}
	cfg := compressionTestConfig()
	cfg.KeepTurns, cfg.MaxPerScan = 8, 2
	cfg.Engines = []compressor.EngineConfig{{ID: "llm", Enabled: true}}
	cfg.LLM = compressor.LLMConfig{ConnectionID: cheap.ID, Mode: "trim", MinChars: 400, TrimPrompt: "Shorten."}

	var calls []generation.AuxChatRequest
	w := newTestCompressionWorker(sp, nil)
	w.callLLM = func(_ context.Context, req generation.AuxChatRequest) (generation.AuxChatResult, error) {
		calls = append(calls, req)
		return generation.AuxChatResult{Text: reply[:300], FinishReason: "stop"}, nil
	}
	if err := w.ScanCompression(ctx, cfg, nil); err != nil || len(calls) != 0 {
		t.Fatalf("a chat without a prompt cost %d calls, err %v", len(calls), err)
	}
	if _, err := sp.Scroll.Pull(ctx, sp.promptSource, scroll.PullRequest{
		Window:     scroll.Window{ChatID: c.ID},
		Connection: mustScrollConnection(t, sp, scene.ID),
	}); err != nil {
		t.Fatal(err)
	}
	if err := w.ScanCompression(ctx, cfg, nil); err != nil || len(calls) != 2 {
		t.Fatalf("calls = %d, err %v", len(calls), err)
	}
	if got := calls[0]; got.ChatID != c.ID || got.Purpose != "compression" || got.Target.ConnectionID != cheap.ID {
		t.Fatalf("call = %+v", got)
	}
	usable, written := sp.Scroll.CompressibleRows(c.ID), 0
	for _, row := range rows {
		state := compressionTestRowState(t, sp, c.ID, row.ID)
		if state.CompressedText == "" {
			continue
		}
		written++
		if !usable[row.ID] || state.CompressedModel != cheap.Model || state.Text != reply {
			t.Fatalf("row %s: usable %v, model %q", row.ID, usable[row.ID], state.CompressedModel)
		}
	}
	if written != 2 {
		t.Fatalf("written = %d", written)
	}
}

func mustScrollConnection(t *testing.T, sp *Space, id string) scroll.ConnectionSnapshot {
	t.Helper()
	conn, err := sp.ScrollConnection(context.Background(), id)
	if err != nil {
		t.Fatal(err)
	}
	return conn
}

// A profile that set up only the LLM method can still compress a text by hand.
func TestPreviewCompressionUsesTheMethodThatIsSetUp(t *testing.T) {
	f := newCompressionTestFixture(t, false, nil)
	ctx := context.Background()
	apiID := seedProviderAPIInternal(t, f.sp)
	cheap := createConnectionInternal(t, f.sp, apiID, "cheap", 8192)
	f.useSidecar()
	f.setHealthy(false)
	f.startWorker()
	engines := func(ids ...string) {
		t.Helper()
		list := []any{}
		for _, id := range ids {
			list = append(list, map[string]any{"id": id, "enabled": true})
		}
		patchCompressionProfile(t, f.sp, map[string]any{
			"compression.engines":           list,
			"compression.llm.connection_id": cheap.ID,
			"compression.llm.mode":          "summary",
		})
	}
	text := "The old gate of Hollowmere, which is really very old indeed, opens only for the silver key."
	answer, failure := "The gate of Hollowmere opens only for the silver key.", error(nil)
	var calls []generation.AuxChatRequest
	f.sp.compression.callLLM = func(_ context.Context, req generation.AuxChatRequest) (generation.AuxChatResult, error) {
		calls = append(calls, req)
		return generation.AuxChatResult{Text: answer, FinishReason: "stop"}, failure
	}

	engines("llm")
	out, err := f.sp.PreviewCompression(ctx, text)
	if err != nil || out.Text != answer || out.Model != cheap.Model {
		t.Fatalf("llm only = %+v, %v", out, err)
	}
	if got := calls[0]; got.ChatID != "" || got.Purpose != "compression" || got.Target.ConnectionID != cheap.ID ||
		!strings.HasPrefix(got.Messages[0].Content, "Shorten the text") {
		t.Fatalf("call = %+v, want the instruction that only drops filler", got)
	}

	// The list's order decides, and a sidecar that is down is passed over.
	engines("server", "llm")
	if out, err := f.sp.PreviewCompression(ctx, text); err != nil || out.Model != cheap.Model {
		t.Fatalf("sidecar down = %+v, %v", out, err)
	}
	f.setHealthy(true)
	if out, err := f.sp.PreviewCompression(ctx, text); err != nil || out.Model != "test-model" {
		t.Fatalf("sidecar first = %+v, %v", out, err)
	}

	engines("llm")
	answer = text
	if _, err := f.sp.PreviewCompression(ctx, text); !apperr.Is(err, apperr.CodeUpstream) {
		t.Fatalf("nothing shortened: err = %v", err)
	}
	failure = apperr.Busy("full")
	if _, err := f.sp.PreviewCompression(ctx, text); !apperr.Is(err, apperr.CodeBusy) {
		t.Fatalf("no room: err = %v", err)
	}
	failure = &api.UpstreamError{Status: 200, Type: "parse", Message: "provider response could not be decoded"}
	_, err = f.sp.PreviewCompression(ctx, text)
	if !apperr.Is(err, apperr.CodeUpstream) || !strings.Contains(err.Error(), "compression connection failed") ||
		strings.Contains(err.Error(), "not usable") {
		t.Fatalf("unreadable provider answer: err = %v", err)
	}
	engines("browser")
	if _, err := f.sp.PreviewCompression(ctx, text); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("no server method: err = %v", err)
	}
}

func TestClaimCompressionNamesThePersonaToKeep(t *testing.T) {
	ctx := context.Background()
	f := newCompressionTestFixture(t, true, nil)
	patchCompressionProfile(t, f.sp, browserOnlyCompressionProfile())
	created := createCompressionTestChat(t, f.sp, "Kept Names")
	appendCompressionTestRow(t, f.sp, created.ID, "assistant", "a claimable row with enough text for browser compression", 10)
	current, err := f.sp.Party.Get(ctx, created.ID)
	if err != nil {
		t.Fatalf("party Get: %v", err)
	}
	if _, err := f.sp.Party.Put(ctx, created.ID, party.PutInput{
		User:             party.UserInput{Name: "The Traveller"},
		Members:          []party.MemberInput{{Name: "Ada Lovelace"}},
		Fallback:         current.Fallback,
		Order:            current.Order,
		ResponseMode:     current.ResponseMode,
		UniverseReaction: current.UniverseReaction,
		ExpectedRevision: current.Revision,
	}); err != nil {
		t.Fatalf("party Put: %v", err)
	}
	res, err := f.sp.ClaimCompression(ctx, "sess-1")
	if err != nil || len(res.Claims) != 1 {
		t.Fatalf("ClaimCompression = %+v, %v", res, err)
	}
	if want := []string{"Traveller", "Ada", "Lovelace"}; !slices.Equal(res.Claims[0].KeepWords, want) {
		t.Fatalf("keep words = %q, want %q", res.Claims[0].KeepWords, want)
	}
}
