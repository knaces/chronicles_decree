package companion

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
)

type fakeClock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(d)
	c.mu.Unlock()
}

type probeStub struct {
	mu     sync.Mutex
	health Health
	err    error
	calls  int
}

func newProbeStub() *probeStub {
	return &probeStub{err: errors.New("connection refused")}
}

func (p *probeStub) set(health Health, err error) {
	p.mu.Lock()
	p.health, p.err = health, err
	p.mu.Unlock()
}

func (p *probeStub) probe(_ context.Context) (Health, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.calls++
	return p.health, p.err
}

func (p *probeStub) callCount() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.calls
}

type fakeProcess struct {
	pid       int
	mu        sync.Mutex
	done      chan struct{}
	closed    bool
	err       error
	killCount int
}

func newFakeProcess(pid int) *fakeProcess {
	return &fakeProcess{pid: pid, done: make(chan struct{})}
}

func (p *fakeProcess) Pid() int              { return p.pid }
func (p *fakeProcess) Done() <-chan struct{} { return p.done }
func (p *fakeProcess) Err() error {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.err
}
func (p *fakeProcess) Kill() error {
	p.mu.Lock()
	p.killCount++
	p.mu.Unlock()
	p.finish(nil)
	return nil
}
func (p *fakeProcess) finish(err error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return
	}
	p.err = err
	p.closed = true
	close(p.done)
}
func (p *fakeProcess) exited(err error) { p.finish(err) }
func (p *fakeProcess) wasKilled() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.killCount > 0
}

type fakeLauncher struct {
	mu            sync.Mutex
	specs         []launchSpec
	procs         []*fakeProcess
	failRemaining int
	nextPid       int
}

func (l *fakeLauncher) launch(spec launchSpec) (managedProcess, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	copied := spec
	copied.Args = append([]string(nil), spec.Args...)
	l.specs = append(l.specs, copied)
	if l.failRemaining > 0 {
		l.failRemaining--
		return nil, errors.New("spawn boom")
	}
	l.nextPid++
	p := newFakeProcess(100 + l.nextPid)
	l.procs = append(l.procs, p)
	return p, nil
}

func (l *fakeLauncher) specCount() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.specs)
}

func (l *fakeLauncher) spec(i int) launchSpec {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.specs[i]
}

func (l *fakeLauncher) process(i int) *fakeProcess {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.procs[i]
}

type shutdownRecorder struct {
	mu     sync.Mutex
	tokens []string
	onCall func(token string)
}

func (s *shutdownRecorder) call(_ context.Context, token string) error {
	s.mu.Lock()
	s.tokens = append(s.tokens, token)
	cb := s.onCall
	s.mu.Unlock()
	if cb != nil {
		cb(token)
	}
	return nil
}

func (s *shutdownRecorder) snapshot() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.tokens...)
}

type logCapture struct {
	mu    sync.Mutex
	lines []string
}

func (l *logCapture) logf(format string, args ...any) {
	l.mu.Lock()
	l.lines = append(l.lines, fmt.Sprintf(format, args...))
	l.mu.Unlock()
}

func (l *logCapture) text() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return strings.Join(l.lines, "\n")
}

func (l *logCapture) count(substr string) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	n := 0
	for _, line := range l.lines {
		if strings.Contains(line, substr) {
			n++
		}
	}
	return n
}

type supervisorHarness struct {
	clock    *fakeClock
	mgr      *Manager
	probe    *probeStub
	launcher *fakeLauncher
	shutdown *shutdownRecorder
	logs     *logCapture
	tokenMu  sync.Mutex
	tokenN   int
}

func newSupervisorHarness(t *testing.T, enabled bool, grace time.Duration) *supervisorHarness {
	t.Helper()
	clock := &fakeClock{now: time.UnixMilli(1_700_000_000_000)}
	logs := &logCapture{}
	cfg := Config{
		Enabled:       enabled,
		Host:          "127.0.0.1",
		Port:          8099,
		Script:        "/fake/companion/compressor_server.py",
		Interval:      15 * time.Second,
		HealthTimeout: 2 * time.Second,
		StartupGrace:  grace,
	}
	mgr := New(cfg, clock.Now, logs.logf)
	h := &supervisorHarness{
		clock:    clock,
		mgr:      mgr,
		probe:    newProbeStub(),
		launcher: &fakeLauncher{},
		shutdown: &shutdownRecorder{},
		logs:     logs,
	}
	mgr.probe = h.probe.probe
	mgr.launch = h.launcher.launch
	mgr.shutdown = h.shutdown.call
	mgr.newToken = func() string {
		h.tokenMu.Lock()
		defer h.tokenMu.Unlock()
		h.tokenN++
		return fmt.Sprintf("token-%d", h.tokenN)
	}
	mgr.resolveScript = func(string) string { return "/fake/companion/compressor_server.py" }
	mgr.resolvePython = func(string, PythonConfig) PythonInterpreter {
		return PythonInterpreter{Path: "/fake/python", Args: []string{"-3.12"}}
	}
	mgr.shutdownGrace = 0
	return h
}

func (h *supervisorHarness) step() {
	h.mgr.step(context.Background())
}

func readyHealth() Health {
	return Health{Status: "ok", Ready: true, Models: []string{"m1", "m2"}, Default: "m1"}
}

func TestManagerLaunchAndReady(t *testing.T) {
	h := newSupervisorHarness(t, true, 120*time.Second)
	h.step()

	if h.launcher.specCount() != 1 {
		t.Fatalf("launch count = %d", h.launcher.specCount())
	}
	spec := h.launcher.spec(0)
	if spec.Path != "/fake/python" || spec.Script != "/fake/companion/compressor_server.py" ||
		spec.Host != "127.0.0.1" || spec.Port != 8099 || spec.ShutdownToken != "token-1" {
		t.Fatalf("launch spec = %+v", spec)
	}
	joined := strings.Join(spec.Args, "\x00")
	for _, want := range []string{"-3.12", "/fake/companion/compressor_server.py", "--host", "127.0.0.1", "--port", "8099"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("launch args missing %q: %v", want, spec.Args)
		}
	}
	for _, arg := range spec.Args {
		if strings.Contains(arg, "token") || strings.Contains(arg, "shutdown-token") {
			t.Fatalf("shutdown token must not appear in argv: %v", spec.Args)
		}
	}
	st := h.mgr.Status()
	if st.State != StateStarting || !st.Managed || !st.Running || st.Liveness || st.Ready ||
		st.Restarts != 0 || st.Endpoint != "http://127.0.0.1:8099" ||
		st.Script != "/fake/companion/compressor_server.py" || st.Python != "/fake/python" || !st.Enabled {
		t.Fatalf("starting status = %+v", st)
	}

	h.probe.set(readyHealth(), nil)
	h.clock.Advance(time.Second)
	h.step()
	st = h.mgr.Status()
	if st.State != StateRunning || !st.Managed || !st.Running || !st.Liveness || !st.Ready ||
		st.Model != "m1" || st.DefaultModel != "m1" || len(st.Models) != 2 || st.Error != "" || st.Restarts != 0 {
		t.Fatalf("running status = %+v", st)
	}
	if strings.Contains(h.logs.text(), "token-1") {
		t.Fatalf("shutdown token leaked into logs: %s", h.logs.text())
	}
	if !strings.Contains(h.logs.text(), "companion: started pid 101") || !strings.Contains(h.logs.text(), "companion: ready") {
		t.Fatalf("logs = %s", h.logs.text())
	}
}

func TestManagerUnreadyNeverKilled(t *testing.T) {
	h := newSupervisorHarness(t, true, 120*time.Second)
	h.step()
	proc := h.launcher.process(0)
	h.probe.set(Health{Status: "not_ready", Ready: false, Error: "model downloading"}, nil)

	h.clock.Advance(10 * time.Second)
	h.step()
	st := h.mgr.Status()
	if st.State != StateLoading || !st.Managed || !st.Running || !st.Liveness || st.Ready ||
		st.Error != "model downloading" {
		t.Fatalf("loading status = %+v", st)
	}
	if proc.wasKilled() || h.launcher.specCount() != 1 {
		t.Fatal("loading child must not be killed")
	}

	h.clock.Advance(200 * time.Second)
	h.step()
	st = h.mgr.Status()
	if st.State != StateUnready || !st.Managed || !st.Liveness || st.Ready || st.Error != "model downloading" {
		t.Fatalf("unready status = %+v", st)
	}
	if proc.wasKilled() || h.launcher.specCount() != 1 || len(h.shutdown.snapshot()) != 0 {
		t.Fatal("unready child must not be killed or shut down")
	}
}

// A sidecar launched with a Python that lacks the runtime says how to set it up
// and is replaced once the setup is done.
func TestManagerPicksUpFinishedSetup(t *testing.T) {
	h := newSupervisorHarness(t, true, 120*time.Second)
	py := PythonInterpreter{Path: "/fake/python", Note: "cannot import llmlingua"}
	h.mgr.resolvePython = func(string, PythonConfig) PythonInterpreter { return py }
	h.step()
	h.probe.set(Health{Status: "not_ready", Error: "llmlingua is not installed"}, nil)
	h.clock.Advance(pythonRecheckInterval)
	h.step()
	if st := h.mgr.Status(); !strings.Contains(st.SetupCommand, "setup") || h.launcher.specCount() != 1 {
		t.Fatalf("status = %+v launches = %d", st, h.launcher.specCount())
	}
	if ready, reason := h.mgr.Available(context.Background(), h.mgr.endpoint); ready || reason != "llmlingua is not installed" {
		t.Fatalf("Available = %v, %q", ready, reason)
	}
	py = PythonInterpreter{Path: "/fake/venv/python"}
	h.step()
	if h.launcher.specCount() != 1 {
		t.Fatal("rechecked Python before the interval")
	}
	h.clock.Advance(pythonRecheckInterval)
	h.step()
	if h.launcher.specCount() != 2 || h.launcher.spec(1).Path != "/fake/venv/python" || !h.launcher.process(0).wasKilled() {
		t.Fatalf("finished setup was not picked up: launches = %d", h.launcher.specCount())
	}
	h.probe.set(readyHealth(), nil)
	h.step()
	if ready, _ := h.mgr.Available(context.Background(), h.mgr.endpoint+"/compress"); !ready || h.mgr.Status().SetupCommand != "" {
		t.Fatalf("status after setup = %+v", h.mgr.Status())
	}
}

func TestManagerRelaunchesFailedRuntime(t *testing.T) {
	h := newSupervisorHarness(t, true, 120*time.Second)
	h.step()
	h.probe.set(Health{Status: "not_ready"}, nil) // still loading
	h.clock.Advance(slowBackoff)
	h.step()
	if h.launcher.specCount() != 1 {
		t.Fatal("a loading sidecar was replaced")
	}
	h.probe.set(Health{Status: "not_ready", Error: "import failed"}, nil)
	h.step()
	if h.launcher.specCount() != 2 {
		t.Fatal("a sidecar whose runtime failed was never retried")
	}
}

func TestManagerLivenessFailureBackoffSequence(t *testing.T) {
	h := newSupervisorHarness(t, true, 120*time.Second)
	h.step()
	if h.launcher.specCount() != 1 || h.launcher.spec(0).ShutdownToken != "token-1" {
		t.Fatalf("initial launch = %d", h.launcher.specCount())
	}
	proc := h.launcher.process(0)

	// Inside startup grace a liveness failure is not yet restartable.
	h.clock.Advance(10 * time.Second)
	h.step()
	if st := h.mgr.Status(); st.State != StateStarting || proc.wasKilled() {
		t.Fatalf("grace state = %+v killed=%v", st, proc.wasKilled())
	}

	// Past grace: kill and begin 2s backoff.
	h.clock.Advance(200 * time.Second)
	h.step()
	if !proc.wasKilled() {
		t.Fatal("unhealthy child was not killed")
	}
	st := h.mgr.Status()
	if st.State != StateBackoff || st.Managed || st.Running || st.BackoffUntil != h.clock.Now().Add(2*time.Second).UnixMilli() {
		t.Fatalf("backoff#1 status = %+v", st)
	}
	if strings.Contains(h.logs.text(), "token-1") {
		t.Fatal("token leaked into logs")
	}

	h.clock.Advance(time.Second)
	h.step()
	if h.launcher.specCount() != 1 || h.mgr.Status().State != StateBackoff {
		t.Fatal("relaunched before backoff expiry")
	}
	h.clock.Advance(time.Second)
	h.step()
	if h.launcher.specCount() != 2 {
		t.Fatalf("relaunch count = %d", h.launcher.specCount())
	}
	st = h.mgr.Status()
	if st.State != StateStarting || st.Restarts != 1 || st.BackoffUntil != 0 {
		t.Fatalf("relaunch status = %+v", st)
	}
	if h.launcher.spec(1).ShutdownToken == h.launcher.spec(0).ShutdownToken || h.launcher.spec(1).ShutdownToken == "" {
		t.Fatalf("tokens not per-launch: %q / %q", h.launcher.spec(0).ShutdownToken, h.launcher.spec(1).ShutdownToken)
	}

	for i, wantBackoff := range []time.Duration{4 * time.Second, 8 * time.Second, 16 * time.Second, 5 * time.Minute} {
		h.clock.Advance(200 * time.Second)
		h.step()
		st = h.mgr.Status()
		wantUntil := h.clock.Now().Add(wantBackoff).UnixMilli()
		if st.State != StateBackoff || st.BackoffUntil != wantUntil {
			t.Fatalf("failure %d status = %+v want backoff %s", i+2, st, wantBackoff)
		}
		h.clock.Advance(wantBackoff)
		h.step()
		if h.launcher.specCount() != 3+i {
			t.Fatalf("failure %d relaunch count = %d", i+2, h.launcher.specCount())
		}
	}
	if !strings.Contains(h.logs.text(), "failed starts in a row; retrying every 5m0s") {
		t.Fatalf("missing slow retry log: %s", h.logs.text())
	}
	seen := map[string]bool{}
	for i := 0; i < h.launcher.specCount(); i++ {
		tok := h.launcher.spec(i).ShutdownToken
		if tok == "" || seen[tok] {
			t.Fatalf("token %d not unique: %q", i, tok)
		}
		seen[tok] = true
	}
	if st := h.mgr.Status(); st.Restarts != h.launcher.specCount()-1 {
		t.Fatalf("restarts = %d launches=%d", st.Restarts, h.launcher.specCount())
	}
}

func TestManagerExternalSidecarNeverTouched(t *testing.T) {
	h := newSupervisorHarness(t, true, 120*time.Second)
	h.probe.set(readyHealth(), nil)
	h.step()
	st := h.mgr.Status()
	if st.State != StateExternal || st.Managed || !st.Running || !st.Liveness || !st.Ready {
		t.Fatalf("external status = %+v", st)
	}
	if h.launcher.specCount() != 0 {
		t.Fatal("external sidecar must not be launched")
	}

	if _, err := h.mgr.StartManaged(context.Background()); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("StartManaged err = %v", err)
	}
	if _, err := h.mgr.StopManaged(context.Background()); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("StopManaged err = %v", err)
	}
	if _, err := h.mgr.RestartManaged(context.Background()); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("RestartManaged err = %v", err)
	}
	if len(h.shutdown.snapshot()) != 0 || h.launcher.specCount() != 0 {
		t.Fatal("external sidecar was controlled")
	}
	if err := h.mgr.Close(context.Background()); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if len(h.shutdown.snapshot()) != 0 || h.launcher.specCount() != 0 {
		t.Fatal("external sidecar was shut down or launched on Close")
	}

	// autolaunch:false probes external sidecars but never manages them.
	h2 := newSupervisorHarness(t, false, 0)
	h2.probe.set(readyHealth(), nil)
	h2.step()
	if st := h2.mgr.Status(); st.State != StateExternal || st.Managed || st.Enabled || !st.Ready {
		t.Fatalf("disabled+external status = %+v", st)
	}
	h2.probe.set(Health{}, errors.New("connection refused"))
	h2.step()
	if st := h2.mgr.Status(); st.State != StateDisabled || st.Running || st.Enabled {
		t.Fatalf("disabled status = %+v", st)
	}
	h2.probe.set(readyHealth(), nil)
	h2.step()
	if st := h2.mgr.Status(); st.State != StateExternal {
		t.Fatalf("re-detected external status = %+v", st)
	}
	if _, err := h2.mgr.StartManaged(context.Background()); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("StartManaged disabled err = %v", err)
	}
	if _, err := h2.mgr.StopManaged(context.Background()); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("StopManaged disabled err = %v", err)
	}
	if h2.launcher.specCount() != 0 || len(h2.shutdown.snapshot()) != 0 {
		t.Fatal("disabled manager touched external sidecar")
	}
	if err := h2.mgr.Close(context.Background()); err != nil {
		t.Fatalf("Close disabled: %v", err)
	}
}

func TestManagerMissingScriptStaysErrorWithBackoff(t *testing.T) {
	h := newSupervisorHarness(t, true, 120*time.Second)
	h.mgr.cfg.Script = ""
	h.mgr.resolveScript = func(string) string { return "" }
	h.step()
	st := h.mgr.Status()
	if st.State != StateError || st.Managed || !strings.Contains(st.Error, "compressor_server.py") ||
		st.BackoffUntil != h.clock.Now().Add(2*time.Second).UnixMilli() {
		t.Fatalf("missing script status = %+v", st)
	}
	if h.launcher.specCount() != 0 {
		t.Fatal("missing script must not launch")
	}
	if got := h.logs.count("compressor_server.py"); got != 1 {
		t.Fatalf("missing script log lines = %d: %s", got, h.logs.text())
	}
	h.clock.Advance(time.Second)
	h.step()
	if st := h.mgr.Status(); st.State != StateError || h.launcher.specCount() != 0 {
		t.Fatalf("waiting error status = %+v", st)
	}
	if got := h.logs.count("compressor_server.py"); got != 1 {
		t.Fatalf("duplicate error log lines = %d", got)
	}
	h.clock.Advance(time.Second)
	h.step()
	if st := h.mgr.Status(); st.State != StateError {
		t.Fatalf("retry error status = %+v", st)
	}
	if st := h.mgr.Status(); st.BackoffUntil != h.clock.Now().Add(4*time.Second).UnixMilli() {
		t.Fatalf("retry backoff = %d want %d", st.BackoffUntil, h.clock.Now().Add(4*time.Second).UnixMilli())
	}
	if h.launcher.specCount() != 0 {
		t.Fatal("missing script retried launch")
	}
}

func TestManagerLaunchFailureAndPythonSeams(t *testing.T) {
	h := newSupervisorHarness(t, true, 120*time.Second)
	h.launcher.failRemaining = 1
	h.step()
	st := h.mgr.Status()
	if st.State != StateError || !strings.Contains(st.Error, "start failed") || st.Managed || st.Running ||
		st.BackoffUntil != h.clock.Now().Add(2*time.Second).UnixMilli() {
		t.Fatalf("start failure status = %+v", st)
	}
	if h.launcher.specCount() != 1 {
		t.Fatalf("attempts = %d", h.launcher.specCount())
	}
	h.clock.Advance(2 * time.Second)
	h.step()
	st = h.mgr.Status()
	if st.State != StateStarting || st.Restarts != 0 || h.launcher.specCount() != 2 {
		t.Fatalf("after retry status = %+v attempts=%d", st, h.launcher.specCount())
	}

	h2 := newSupervisorHarness(t, true, 120*time.Second)
	h2.mgr.resolvePython = func(string, PythonConfig) PythonInterpreter { return PythonInterpreter{} }
	h2.step()
	st = h2.mgr.Status()
	if st.State != StateError || !strings.Contains(st.Error, "no usable Python") || h2.launcher.specCount() != 0 {
		t.Fatalf("no python status = %+v", st)
	}

	h3 := newSupervisorHarness(t, true, 120*time.Second)
	h3.mgr.resolvePython = func(string, PythonConfig) PythonInterpreter {
		return PythonInterpreter{Path: "/fake/python", Note: "python 3.13 unsupported"}
	}
	h3.step()
	st = h3.mgr.Status()
	if st.State != StateStarting || st.Python != "/fake/python" || st.PythonNote != "python 3.13 unsupported" {
		t.Fatalf("python note status = %+v", st)
	}
}

func TestManagerProcessExitReaped(t *testing.T) {
	h := newSupervisorHarness(t, true, 120*time.Second)
	h.step()
	proc := h.launcher.process(0)
	proc.exited(errors.New("exit status 1"))
	h.clock.Advance(time.Second)
	h.step()
	st := h.mgr.Status()
	if st.State != StateBackoff || st.Managed || st.Running ||
		st.BackoffUntil != h.clock.Now().Add(2*time.Second).UnixMilli() {
		t.Fatalf("exited status = %+v", st)
	}
	if !strings.Contains(h.logs.text(), "companion: exited: exit status 1") {
		t.Fatalf("missing exit log: %s", h.logs.text())
	}
	if h.launcher.specCount() != 1 {
		t.Fatal("exited child relaunched immediately")
	}
	h.clock.Advance(2 * time.Second)
	h.step()
	if h.launcher.specCount() != 2 {
		t.Fatalf("relaunch after exit = %d", h.launcher.specCount())
	}
	if st := h.mgr.Status(); st.Restarts != 1 || st.State != StateStarting {
		t.Fatalf("status after exit relaunch = %+v", st)
	}
	if h.launcher.spec(1).ShutdownToken == h.launcher.spec(0).ShutdownToken {
		t.Fatal("token reused after exit")
	}
}

func TestManagerControls(t *testing.T) {
	h := newSupervisorHarness(t, true, 120*time.Second)
	h.step()
	proc1 := h.launcher.process(0)
	h.probe.set(readyHealth(), nil)
	h.step()
	if st := h.mgr.Status(); st.State != StateRunning {
		t.Fatalf("pre-control status = %+v", st)
	}

	h.shutdown.onCall = func(token string) {
		if token == "token-1" {
			proc1.exited(nil)
		}
	}
	st, err := h.mgr.StopManaged(context.Background())
	if err != nil {
		t.Fatalf("StopManaged: %v", err)
	}
	if st.State != StateStopped || st.Managed || st.Running || st.Liveness || st.Ready || st.Error != "" {
		t.Fatalf("stopped status = %+v", st)
	}
	if got := h.shutdown.snapshot(); len(got) != 1 || got[0] != "token-1" {
		t.Fatalf("stop shutdown tokens = %v", got)
	}
	if proc1.wasKilled() {
		t.Fatal("graceful stop killed child")
	}
	probeCalls := h.probe.callCount()
	h.step()
	if h.launcher.specCount() != 1 || h.probe.callCount() != probeCalls {
		t.Fatal("paused manager probed or relaunched")
	}

	h.probe.set(Health{}, errors.New("connection refused"))
	st, err = h.mgr.StartManaged(context.Background())
	if err != nil {
		t.Fatalf("StartManaged: %v", err)
	}
	if st.State != StateStarting || !st.Managed || h.launcher.specCount() != 2 || st.Restarts != 1 {
		t.Fatalf("after StartManaged = %+v specs=%d", st, h.launcher.specCount())
	}
	if h.launcher.spec(1).ShutdownToken != "token-2" {
		t.Fatalf("second token = %q", h.launcher.spec(1).ShutdownToken)
	}
	st, err = h.mgr.StartManaged(context.Background())
	if err != nil || h.launcher.specCount() != 2 || st.State != StateStarting {
		t.Fatalf("idempotent StartManaged = %+v err=%v specs=%d", st, err, h.launcher.specCount())
	}

	proc2 := h.launcher.process(1)
	h.shutdown.onCall = func(token string) {
		if token == "token-2" {
			proc2.exited(nil)
		}
	}
	st, err = h.mgr.RestartManaged(context.Background())
	if err != nil {
		t.Fatalf("RestartManaged: %v", err)
	}
	if st.State != StateStarting || h.launcher.specCount() != 3 || st.Restarts != 2 {
		t.Fatalf("after RestartManaged = %+v specs=%d", st, h.launcher.specCount())
	}
	if h.launcher.spec(2).ShutdownToken != "token-3" {
		t.Fatalf("restart token = %q", h.launcher.spec(2).ShutdownToken)
	}
	if got := h.shutdown.snapshot(); len(got) != 2 || got[1] != "token-2" {
		t.Fatalf("restart shutdown tokens = %v", got)
	}

	proc3 := h.launcher.process(2)
	h.shutdown.onCall = func(string) { proc3.exited(nil) }
	if st, err := h.mgr.StopManaged(context.Background()); err != nil || st.State != StateStopped {
		t.Fatalf("StopManaged#2 = %+v err=%v", st, err)
	}
	if got := h.shutdown.snapshot(); len(got) != 3 {
		t.Fatalf("second stop tokens = %v", got)
	}
	if st, err := h.mgr.StopManaged(context.Background()); err != nil || st.State != StateStopped {
		t.Fatalf("idempotent StopManaged = %+v err=%v", st, err)
	}
	if len(h.shutdown.snapshot()) != 3 {
		t.Fatal("idempotent StopManaged called shutdown again")
	}
}

func TestManagerCloseGracefulAndKillTimeout(t *testing.T) {
	h := newSupervisorHarness(t, true, 120*time.Second)
	h.step()
	proc := h.launcher.process(0)
	h.shutdown.onCall = func(string) { proc.exited(nil) }
	if err := h.mgr.Close(context.Background()); err != nil {
		t.Fatalf("Close graceful: %v", err)
	}
	if got := h.shutdown.snapshot(); len(got) != 1 || got[0] != "token-1" {
		t.Fatalf("close shutdown tokens = %v", got)
	}
	if proc.wasKilled() {
		t.Fatal("graceful Close killed child")
	}
	if st := h.mgr.Status(); st.State != StateStopped || st.Running || st.Managed {
		t.Fatalf("closed status = %+v", st)
	}
	if err := h.mgr.Close(context.Background()); err != nil || len(h.shutdown.snapshot()) != 1 {
		t.Fatalf("second Close = %v tokens=%v", err, h.shutdown.snapshot())
	}

	h2 := newSupervisorHarness(t, true, 120*time.Second)
	h2.step()
	proc2 := h2.launcher.process(0)
	h2.shutdown.onCall = nil
	h2.mgr.shutdownGrace = 0
	if err := h2.mgr.Close(context.Background()); err != nil {
		t.Fatalf("Close kill fallback: %v", err)
	}
	if !proc2.wasKilled() {
		t.Fatal("Close kill fallback did not kill child")
	}
	if got := h2.shutdown.snapshot(); len(got) != 1 || got[0] != "token-1" {
		t.Fatalf("close kill tokens = %v", got)
	}
}

func TestManagerStartLoopAndClose(t *testing.T) {
	h := newSupervisorHarness(t, true, 120*time.Second)
	called := make(chan struct{})
	var once sync.Once
	h.mgr.probe = func(context.Context) (Health, error) {
		once.Do(func() { close(called) })
		return Health{}, errors.New("connection refused")
	}
	h.mgr.Start()
	select {
	case <-called:
	case <-time.After(2 * time.Second):
		t.Fatal("Start loop did not begin probing")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := h.mgr.Close(ctx); err != nil {
		t.Fatalf("Close loop: %v", err)
	}
}

func TestManagerHealthyTTL(t *testing.T) {
	h := newSupervisorHarness(t, true, 120*time.Second)
	h.probe.set(readyHealth(), nil)
	ctx := context.Background()
	if !h.mgr.Healthy(ctx) {
		t.Fatal("Healthy should be true")
	}
	if h.probe.callCount() != 1 {
		t.Fatalf("probe calls = %d", h.probe.callCount())
	}
	if !h.mgr.Healthy(ctx) || h.probe.callCount() != 1 {
		t.Fatal("Healthy should use cached status within TTL")
	}
	h.clock.Advance(29 * time.Second)
	if !h.mgr.Healthy(ctx) || h.probe.callCount() != 1 {
		t.Fatal("Healthy should still be cached at 29s")
	}
	h.clock.Advance(time.Second)
	if !h.mgr.Healthy(ctx) || h.probe.callCount() != 2 {
		t.Fatalf("Healthy should refresh at TTL: calls=%d", h.probe.callCount())
	}
	h.probe.set(Health{Status: "not_ready", Ready: false, Error: "loading"}, nil)
	h.clock.Advance(30 * time.Second)
	if h.mgr.Healthy(ctx) || h.probe.callCount() != 3 {
		t.Fatalf("Healthy unready = calls=%d", h.probe.callCount())
	}
	if st := h.mgr.Status(); !st.Liveness || st.Ready || st.LastProbeAt != h.clock.Now().UnixMilli() {
		t.Fatalf("status after unready refresh = %+v", st)
	}
	h.probe.set(Health{}, errors.New("down"))
	h.clock.Advance(30 * time.Second)
	if h.mgr.Healthy(ctx) || h.probe.callCount() != 4 {
		t.Fatalf("Healthy down calls=%d", h.probe.callCount())
	}

	// Step-probed status is reused within the TTL.
	h2 := newSupervisorHarness(t, true, 120*time.Second)
	h2.probe.set(readyHealth(), nil)
	h2.step()
	calls := h2.probe.callCount()
	if !h2.mgr.Healthy(ctx) || h2.probe.callCount() != calls {
		t.Fatal("Healthy re-probed after step update")
	}
	if err := h2.mgr.Close(ctx); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if h2.mgr.Healthy(ctx) {
		t.Fatal("Healthy should be false after Close")
	}
}

func TestManagerDefaultShutdownTokenTransport(t *testing.T) {
	type captured struct {
		method, path, token string
	}
	got := make(chan captured, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got <- captured{method: r.Method, path: r.URL.Path, token: r.Header.Get("X-Shutdown-Token")}
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()
	u, err := url.Parse(srv.URL)
	if err != nil {
		t.Fatalf("parse url: %v", err)
	}
	host, portStr, err := net.SplitHostPort(u.Host)
	if err != nil {
		t.Fatalf("split host: %v", err)
	}
	port, err := strconv.Atoi(portStr)
	if err != nil {
		t.Fatalf("port: %v", err)
	}
	logs := &logCapture{}
	clock := &fakeClock{now: time.UnixMilli(1_700_000_000_000)}
	mgr := New(Config{
		Enabled: true, Host: host, Port: port, Script: "/fake/script.py",
		Interval: 15 * time.Second, HealthTimeout: time.Second, StartupGrace: 120 * time.Second,
	}, clock.Now, logs.logf)
	mgr.probe = func(context.Context) (Health, error) { return Health{}, errors.New("no") }
	launcher := &fakeLauncher{}
	mgr.launch = launcher.launch
	mgr.resolveScript = func(string) string { return "/fake/script.py" }
	mgr.resolvePython = func(string, PythonConfig) PythonInterpreter {
		return PythonInterpreter{Path: "/fake/python"}
	}
	mgr.newToken = func() string { return "secret-token" }
	mgr.shutdownGrace = 0
	mgr.step(context.Background())
	if _, err := mgr.StopManaged(context.Background()); err != nil {
		t.Fatalf("StopManaged: %v", err)
	}
	select {
	case c := <-got:
		if c.method != http.MethodPost || c.path != "/shutdown" || c.token != "secret-token" {
			t.Fatalf("shutdown request = %+v", c)
		}
	default:
		t.Fatal("expected /shutdown request")
	}
	if proc := launcher.process(0); !proc.wasKilled() {
		t.Fatal("child should be killed after grace timeout")
	}
}

func TestManagerNonLoopbackWarning(t *testing.T) {
	logs := &logCapture{}
	clock := &fakeClock{now: time.UnixMilli(1_700_000_000_000)}
	mgr := New(Config{Enabled: true, Host: "192.168.1.50", Port: 9000}, clock.Now, logs.logf)
	if !strings.Contains(logs.text(), "non-loopback") {
		t.Fatalf("missing non-loopback warning: %q", logs.text())
	}
	if st := mgr.Status(); st.Endpoint != "http://192.168.1.50:9000" || st.State != StateStarting {
		t.Fatalf("status = %+v", st)
	}
	logs2 := &logCapture{}
	New(Config{Enabled: true, Host: "127.0.0.1", Port: 8099}, clock.Now, logs2.logf)
	if logs2.text() != "" {
		t.Fatalf("unexpected loopback warning: %q", logs2.text())
	}
}

func TestShutdownTokenRandom(t *testing.T) {
	a := newShutdownToken()
	b := newShutdownToken()
	if len(a) != 32 || a == b || a == "" || b == "" {
		t.Fatalf("tokens = %q / %q", a, b)
	}
}
