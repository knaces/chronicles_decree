package companion

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"chronicles-decree/server/internal/apperr"
)

// EnvShutdownToken is the launch environment variable carrying the per-launch
// shutdown token. The token is never placed on the argv command line.
const EnvShutdownToken = "CHRONICLES_SHUTDOWN_TOKEN"

const (
	shutdownGraceDefault     = 5 * time.Second
	defaultInterval          = 5 * time.Second
	defaultHealthTimeout     = 2 * time.Second
	healthCacheTTL           = 30 * time.Second
	initialBackoff           = 2 * time.Second
	maxBackoff               = 30 * time.Second
	slowBackoff              = 5 * time.Minute
	slowBackoffAfterFailures = 5
	// pythonRecheckInterval is how often an unusable Python is looked at again,
	// so a finished setup is picked up without a restart.
	pythonRecheckInterval = time.Minute
)

// launchSpec is the resolved managed launch request. ShutdownToken is per
// launch and must never be logged.
type launchSpec struct {
	Path          string
	Args          []string
	Script        string
	Host          string
	Port          int
	ShutdownToken string
}

// managedProcess is one launched child process.
type managedProcess interface {
	Pid() int
	Done() <-chan struct{}
	Err() error
	Kill() error
}

// Manager owns companion supervision, the single health/status model, and the
// managed child process lifecycle.
type Manager struct {
	cfg        Config
	clock      func() time.Time
	logf       func(string, ...any)
	endpoint   string
	client     *Client
	httpClient *http.Client

	// Test seams; defaults are the real probe/launch/shutdown/Python seams.
	probe         func(ctx context.Context) (Health, error)
	launch        func(spec launchSpec) (managedProcess, error)
	shutdown      func(ctx context.Context, token string) error
	resolvePython func(script string, cfg PythonConfig) PythonInterpreter
	resolveScript func(dataDir string) string
	newToken      func() string

	shutdownGrace time.Duration
	healthTTL     time.Duration

	// opMu serializes controls, loop steps, and Healthy probes/status writes
	// so launches, shutdowns, and status updates never interleave.
	opMu    sync.Mutex
	closeMu sync.Mutex

	mu             sync.Mutex
	status         Status
	started        bool
	closed         bool
	paused         bool
	done           chan struct{}
	loopCancel     context.CancelFunc
	wg             sync.WaitGroup
	process        managedProcess
	currentToken   string
	everLaunched   bool
	restarts       int
	launchedAt     time.Time
	lastProbeAt    time.Time
	failures       int
	backoff        time.Duration
	backoffUntil   time.Time
	resolvedScript string
	resolvedPython PythonInterpreter
	pythonResolved bool
	pythonCheckAt  time.Time
	lastErrorLog   string

	remoteMu sync.Mutex
	remote   remoteHealth
}

// New builds a companion manager. It performs no process launches or Python
// resolution; Start begins the asynchronous supervision loop.
func New(cfg Config, clock func() time.Time, logf func(string, ...any)) *Manager {
	if clock == nil {
		clock = time.Now
	}
	if logf == nil {
		logf = func(format string, args ...any) { log.Printf(format, args...) }
	}
	cfg.Host = normalizeHost(cfg.Host)
	if cfg.Port <= 0 {
		cfg.Port = DefaultPort
	}
	if cfg.Interval <= 0 {
		cfg.Interval = defaultInterval
	}
	if cfg.HealthTimeout <= 0 {
		cfg.HealthTimeout = defaultHealthTimeout
	}
	if cfg.StartupGrace < 0 {
		cfg.StartupGrace = 0
	}
	endpoint := Endpoint(cfg.Host, cfg.Port)
	m := &Manager{
		cfg:           cfg,
		clock:         clock,
		logf:          logf,
		endpoint:      endpoint,
		client:        NewClient(endpoint, cfg.HealthTimeout),
		httpClient:    &http.Client{Timeout: cfg.HealthTimeout},
		done:          make(chan struct{}),
		shutdownGrace: shutdownGraceDefault,
		healthTTL:     healthCacheTTL,
		resolvePython: ResolvePython,
		resolveScript: ResolveScript,
		newToken:      newShutdownToken,
	}
	m.probe = m.client.Probe
	m.launch = m.launchReal
	m.shutdown = m.requestShutdown

	initialState := StateDisabled
	if cfg.Enabled {
		initialState = StateStarting
	}
	m.status = Status{
		Enabled:  cfg.Enabled,
		State:    initialState,
		Endpoint: endpoint,
		Script:   cfg.Script,
		Python:   cfg.Python,
	}
	if cfg.Enabled && !isLoopbackHost(cfg.Host) {
		logf("companion: warning: listening on non-loopback address %q; the sidecar has no authentication or TLS", cfg.Host)
	}
	return m
}

// Start begins the asynchronous supervision loop. It never blocks boot.
func (m *Manager) Start() {
	if m == nil {
		return
	}
	m.mu.Lock()
	if m.started || m.closed {
		m.mu.Unlock()
		return
	}
	m.started = true
	ctx, cancel := context.WithCancel(context.Background())
	m.loopCancel = cancel
	m.wg.Add(1)
	m.mu.Unlock()
	go m.loop(ctx)
}

func (m *Manager) loop(ctx context.Context) {
	defer m.wg.Done()
	m.step(ctx)
	interval := m.cfg.Interval
	if interval <= 0 {
		interval = defaultInterval
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-m.done:
			return
		case <-ctx.Done():
			return
		case <-ticker.C:
			m.step(ctx)
		}
	}
}

// Close stops the supervision loop and gracefully shuts down a managed child
// (POST /shutdown with the per-launch token, grace, then kill). External
// sidecars are never touched.
func (m *Manager) Close(ctx context.Context) error {
	if m == nil {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	m.closeMu.Lock()
	defer m.closeMu.Unlock()

	// Stop the loop from scheduling new steps, then wait for any in-flight
	// control/step/probe to finish before marking closed.
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return nil
	}
	cancel := m.loopCancel
	m.mu.Unlock()
	if cancel != nil {
		cancel()
	}

	m.opMu.Lock()
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		m.opMu.Unlock()
		return nil
	}
	m.closed = true
	m.paused = true
	proc := m.process
	token := m.currentToken
	m.process = nil
	m.currentToken = ""
	if proc != nil {
		m.status.Managed = false
		m.status.Running = false
		m.status.Liveness = false
		m.status.Ready = false
		m.status.State = StateStopped
	}
	close(m.done)
	m.mu.Unlock()
	m.opMu.Unlock()

	var err error
	if proc != nil {
		err = m.shutdownChild(ctx, proc, token, m.shutdownGrace)
	}
	m.wg.Wait()
	return err
}

// Status returns the single cached status model.
func (m *Manager) Status() Status {
	if m == nil {
		return Status{}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.statusCopyLocked()
}

func (m *Manager) statusCopyLocked() Status {
	st := m.status
	if st.Models != nil {
		st.Models = append([]string(nil), st.Models...)
	}
	return st
}

// Healthy reports whether the companion is alive and ready, refreshing the
// cached status with a short TTL (30s default).
func (m *Manager) Healthy(ctx context.Context) bool {
	if m == nil {
		return false
	}
	m.opMu.Lock()
	defer m.opMu.Unlock()
	return m.healthyLocked(ctx)
}

// healthyLocked is Healthy under opMu.
func (m *Manager) healthyLocked(ctx context.Context) bool {
	if ctx == nil {
		ctx = context.Background()
	}
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return false
	}
	now := m.clock()
	needProbe := m.lastProbeAt.IsZero() || now.Sub(m.lastProbeAt) >= m.healthTTL
	cached := m.status.Liveness && m.status.Ready
	m.mu.Unlock()
	if !needProbe {
		return cached
	}
	pctx := ctx
	var cancel context.CancelFunc
	if timeout := m.cfg.HealthTimeout; timeout > 0 {
		pctx, cancel = context.WithTimeout(ctx, timeout)
	}
	health, err := m.probe(pctx)
	if cancel != nil {
		cancel()
	}
	probeNow := m.clock()
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return false
	}
	m.lastProbeAt = probeNow
	m.status.LastProbeAt = probeNow.UnixMilli()
	if err == nil {
		m.status.Liveness = true
		m.status.Ready = health.Ready
		m.status.Model = health.Default
		m.status.DefaultModel = health.Default
		m.status.Models = append([]string(nil), health.Models...)
	} else {
		m.status.Liveness = false
		m.status.Ready = false
		m.status.Model = ""
		m.status.DefaultModel = ""
		m.status.Models = nil
	}
	ok := m.status.Liveness && m.status.Ready
	m.mu.Unlock()
	return ok
}

// Available reports whether the sidecar at endpoint can compress, with the
// reason when it cannot. The supervised endpoint answers from the status model
// and never waits for a launch or Python probe in progress, so requests can ask;
// any other endpoint (an explicit compression.server.endpoint) is probed here
// with the same TTL.
func (m *Manager) Available(ctx context.Context, endpoint string) (bool, string) {
	if m == nil {
		return false, "the companion is not configured"
	}
	base := strings.TrimSuffix(strings.TrimRight(strings.TrimSpace(endpoint), "/"), "/compress")
	if base == m.endpoint {
		if m.opMu.TryLock() {
			m.healthyLocked(ctx)
			m.opMu.Unlock()
		}
		if st := m.Status(); !st.Liveness || !st.Ready {
			return false, st.unavailableReason()
		}
		return true, ""
	}
	if ctx == nil {
		ctx = context.Background()
	}
	m.remoteMu.Lock()
	defer m.remoteMu.Unlock()
	now := m.clock()
	if m.remote.endpoint != base || now.Sub(m.remote.at) >= m.healthTTL {
		health, err := NewClient(base, m.cfg.HealthTimeout).Probe(ctx)
		reason := ""
		switch {
		case err != nil:
			reason = err.Error()
		case !health.Ready && health.Error != "":
			reason = health.Error
		case !health.Ready:
			reason = "the sidecar at " + base + " is not ready"
		}
		if ctx.Err() != nil {
			return false, reason
		}
		m.remote = remoteHealth{endpoint: base, at: now, reason: reason}
	}
	return m.remote.reason == "", m.remote.reason
}

// remoteHealth caches the last probe of a sidecar this manager does not
// supervise; an empty reason means ready.
type remoteHealth struct {
	endpoint string
	at       time.Time
	reason   string
}

// unavailableReason explains a status that is not ready.
func (s Status) unavailableReason() string {
	if s.Error != "" {
		return s.Error
	}
	switch s.State {
	case StateDisabled:
		return "companion autolaunch is off and nothing answers at " + s.Endpoint
	case StateStopped:
		return "the companion is stopped"
	case StateStarting, StateLoading:
		return "the companion is starting"
	default:
		return "the companion is not ready"
	}
}

// StartManaged resumes/launches the managed child. External sidecars and
// autolaunch-disabled configs are rejected.
func (m *Manager) StartManaged(ctx context.Context) (Status, error) {
	if m == nil {
		return Status{}, apperr.Internal(errors.New("companion: manager is not configured"))
	}
	if ctx == nil {
		ctx = context.Background()
	}
	m.opMu.Lock()
	defer m.opMu.Unlock()
	m.mu.Lock()
	cfg := m.cfg
	closed := m.closed
	proc := m.process
	state := m.status.State
	liveness := m.status.Liveness
	lockedStatus := m.statusCopyLocked()
	m.mu.Unlock()
	if closed {
		return lockedStatus, apperr.Internal(errors.New("companion: manager is closed"))
	}
	if !cfg.Enabled {
		return lockedStatus, apperr.Validation("companion autolaunch is disabled", "set app.companion.autolaunch to true to manage the sidecar")
	}
	if proc == nil && (state == StateExternal || liveness) {
		return lockedStatus, apperr.Conflict("companion is externally managed", lockedStatus)
	}
	if proc != nil {
		return lockedStatus, nil
	}
	m.mu.Lock()
	m.paused = false
	m.failures = 0
	m.backoff = 0
	m.backoffUntil = time.Time{}
	m.status.BackoffUntil = 0
	m.mu.Unlock()
	m.stepLocked(ctx)
	return m.Status(), nil
}

// StopManaged gracefully shuts down the managed child and pauses autolaunch
// until StartManaged.
func (m *Manager) StopManaged(ctx context.Context) (Status, error) {
	if m == nil {
		return Status{}, apperr.Internal(errors.New("companion: manager is not configured"))
	}
	if ctx == nil {
		ctx = context.Background()
	}
	m.opMu.Lock()
	defer m.opMu.Unlock()
	m.mu.Lock()
	cfg := m.cfg
	closed := m.closed
	proc := m.process
	token := m.currentToken
	state := m.status.State
	liveness := m.status.Liveness
	if closed {
		st := m.statusCopyLocked()
		m.mu.Unlock()
		return st, apperr.Internal(errors.New("companion: manager is closed"))
	}
	if !cfg.Enabled {
		st := m.statusCopyLocked()
		m.mu.Unlock()
		return st, apperr.Validation("companion autolaunch is disabled", "set app.companion.autolaunch to true to manage the sidecar")
	}
	if proc == nil && (state == StateExternal || liveness) {
		st := m.statusCopyLocked()
		m.mu.Unlock()
		return st, apperr.Conflict("companion is externally managed", st)
	}
	m.paused = true
	if proc != nil {
		m.process = nil
		m.currentToken = ""
	}
	m.status.State = StateStopped
	m.status.Managed = false
	m.status.Running = false
	m.status.Liveness = false
	m.status.Ready = false
	m.status.Error = ""
	m.mu.Unlock()
	err := m.shutdownChild(ctx, proc, token, m.shutdownGrace)
	return m.Status(), err
}

// RestartManaged gracefully restarts the managed child (or launches it when it
// is not running). External sidecars are rejected.
func (m *Manager) RestartManaged(ctx context.Context) (Status, error) {
	if m == nil {
		return Status{}, apperr.Internal(errors.New("companion: manager is not configured"))
	}
	if ctx == nil {
		ctx = context.Background()
	}
	m.opMu.Lock()
	defer m.opMu.Unlock()
	m.mu.Lock()
	cfg := m.cfg
	closed := m.closed
	proc := m.process
	token := m.currentToken
	state := m.status.State
	liveness := m.status.Liveness
	if closed {
		st := m.statusCopyLocked()
		m.mu.Unlock()
		return st, apperr.Internal(errors.New("companion: manager is closed"))
	}
	if !cfg.Enabled {
		st := m.statusCopyLocked()
		m.mu.Unlock()
		return st, apperr.Validation("companion autolaunch is disabled", "set app.companion.autolaunch to true to manage the sidecar")
	}
	if proc == nil && (state == StateExternal || liveness) {
		st := m.statusCopyLocked()
		m.mu.Unlock()
		return st, apperr.Conflict("companion is externally managed", st)
	}
	m.process = nil
	m.currentToken = ""
	m.paused = false
	m.failures = 0
	m.backoff = 0
	m.backoffUntil = time.Time{}
	m.status.BackoffUntil = 0
	m.status.State = StateStopped
	m.status.Managed = false
	m.status.Running = false
	m.status.Liveness = false
	m.status.Ready = false
	m.status.Error = ""
	m.mu.Unlock()
	if proc != nil {
		_ = m.shutdownChild(ctx, proc, token, m.shutdownGrace)
	}
	m.stepLocked(ctx)
	return m.Status(), nil
}

// step performs one supervision iteration under the operation lock.
func (m *Manager) step(ctx context.Context) {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	m.stepLocked(ctx)
}

// stepLocked performs one supervision iteration: probe, update status, and
// either launch, wait, restart with backoff, or remain external/disabled.
// Caller holds opMu.
func (m *Manager) stepLocked(ctx context.Context) {
	if ctx == nil {
		ctx = context.Background()
	}
	now := m.clock()
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return
	}
	paused := m.paused
	m.mu.Unlock()
	if paused {
		m.mu.Lock()
		m.status.State = StateStopped
		m.status.Managed = false
		m.status.Running = false
		m.mu.Unlock()
		return
	}

	m.reapExited(now)

	pctx := ctx
	var cancel context.CancelFunc
	if timeout := m.cfg.HealthTimeout; timeout > 0 {
		pctx, cancel = context.WithTimeout(ctx, timeout)
	}
	health, err := m.probe(pctx)
	if cancel != nil {
		cancel()
	}
	probeNow := m.clock()
	alive := err == nil

	m.mu.Lock()
	m.lastProbeAt = probeNow
	m.status.LastProbeAt = probeNow.UnixMilli()
	m.status.Liveness = alive
	if alive {
		m.status.Ready = health.Ready
		m.status.Model = health.Default
		m.status.DefaultModel = health.Default
		m.status.Models = append([]string(nil), health.Models...)
	} else {
		m.status.Ready = false
		m.status.Model = ""
		m.status.DefaultModel = ""
		m.status.Models = nil
	}
	m.mu.Unlock()

	if alive {
		m.handleAlive(probeNow, health)
		m.relaunchUnready(ctx, probeNow, health)
		return
	}
	m.handleNotAlive(ctx, probeNow, err)
}

func (m *Manager) reapExited(now time.Time) {
	m.mu.Lock()
	proc := m.process
	if proc == nil {
		m.mu.Unlock()
		return
	}
	if !processDone(proc) {
		m.mu.Unlock()
		return
	}
	m.process = nil
	m.currentToken = ""
	m.status.Managed = false
	m.status.Running = false
	m.mu.Unlock()
	m.logf("companion: exited: %v", proc.Err())
	m.recordFailure(now)
}

func (m *Manager) handleAlive(now time.Time, health Health) {
	m.mu.Lock()
	prevState := m.status.State
	m.failures = 0
	m.backoff = 0
	m.backoffUntil = time.Time{}
	m.status.BackoffUntil = 0
	managed := m.process != nil
	if health.Ready {
		m.status.SetupCommand = ""
	}
	m.status.Liveness = true
	m.status.Ready = health.Ready
	m.status.Running = true
	m.status.Managed = managed
	if managed {
		if health.Ready {
			m.status.State = StateRunning
			m.status.Error = ""
		} else {
			withinGrace := !m.launchedAt.IsZero() && now.Sub(m.launchedAt) <= m.cfg.StartupGrace
			if withinGrace {
				m.status.State = StateLoading
			} else {
				m.status.State = StateUnready
			}
			reason := strings.TrimSpace(health.Error)
			if reason == "" {
				reason = "companion is not ready"
			}
			m.status.Error = reason
		}
	} else {
		m.status.State = StateExternal
		if !health.Ready && strings.TrimSpace(health.Error) != "" {
			m.status.Error = health.Error
		} else {
			m.status.Error = ""
		}
	}
	m.mu.Unlock()
	if managed {
		if health.Ready {
			if prevState != StateRunning {
				m.logf("companion: ready")
			}
		} else if prevState != StateLoading && prevState != StateUnready {
			reason := strings.TrimSpace(health.Error)
			if reason == "" {
				reason = "companion is not ready"
			}
			m.logf("companion: running but not ready: %s (server compression is unavailable)", reason)
		}
	}
}

// relaunchUnready replaces a managed sidecar whose runtime import failed (not
// ready, with an error): that outcome is final for the process, so only a new
// process can recover. After an unusable Python it waits for a usable one;
// otherwise it retries at the slow backoff. A sidecar that is still loading
// reports no error and is left alone. Caller holds opMu.
func (m *Manager) relaunchUnready(ctx context.Context, now time.Time, health Health) {
	m.mu.Lock()
	proc, token := m.process, m.currentToken
	script, py := m.resolvedScript, m.resolvedPython
	python := PythonConfig{Python: m.cfg.Python, VEnv: m.cfg.VEnv}
	wait := slowBackoff
	if py.Note != "" {
		wait = pythonRecheckInterval
	}
	due := proc != nil && !health.Ready && strings.TrimSpace(health.Error) != "" && now.Sub(m.pythonCheckAt) >= wait
	if due {
		m.pythonCheckAt = now
	}
	m.mu.Unlock()
	if !due {
		return
	}
	if py.Note != "" {
		if py = m.resolvePython(script, python); py.Note != "" || py.Path == "" {
			return
		}
	}
	m.logf("companion: restarting a sidecar that could not load its runtime")
	m.mu.Lock()
	m.process = nil
	m.currentToken = ""
	m.resolvedPython = py
	m.mu.Unlock()
	_ = m.shutdownChild(ctx, proc, token, m.shutdownGrace)
	m.launchAttempt(ctx, m.clock())
}

func (m *Manager) handleNotAlive(ctx context.Context, now time.Time, probeErr error) {
	m.mu.Lock()
	proc := m.process
	launchedAt := m.launchedAt
	cfg := m.cfg
	m.mu.Unlock()
	errText := probeFailureText(probeErr)

	if proc != nil {
		withinGrace := !launchedAt.IsZero() && now.Sub(launchedAt) <= cfg.StartupGrace
		if withinGrace {
			m.mu.Lock()
			m.status.State = StateStarting
			m.status.Managed = true
			m.status.Running = true
			m.status.Error = ""
			m.mu.Unlock()
			return
		}
		m.mu.Lock()
		m.process = nil
		m.currentToken = ""
		m.status.Managed = false
		m.status.Running = false
		m.status.State = StateBackoff
		m.status.Error = errText
		m.mu.Unlock()
		m.logf("companion: unhealthy; restarting")
		_ = proc.Kill()
		m.recordFailure(now)
		return
	}

	m.mu.Lock()
	m.status.Managed = false
	m.status.Running = false
	if !cfg.Enabled {
		m.status.State = StateDisabled
		m.status.Error = ""
		m.status.BackoffUntil = 0
		m.mu.Unlock()
		return
	}
	if !m.backoffUntil.IsZero() && now.Before(m.backoffUntil) {
		if m.status.State == StateError {
			m.status.BackoffUntil = m.backoffUntil.UnixMilli()
			if errText != "" && m.status.Error == "" {
				m.status.Error = errText
			}
		} else {
			m.status.State = StateBackoff
			m.status.BackoffUntil = m.backoffUntil.UnixMilli()
			if errText != "" {
				m.status.Error = errText
			}
		}
		m.mu.Unlock()
		return
	}
	m.mu.Unlock()
	m.launchAttempt(ctx, now)
}

func probeFailureText(err error) string {
	if err == nil {
		return "health probe failed"
	}
	return "health probe failed: " + err.Error()
}

func (m *Manager) recordFailure(now time.Time) {
	m.mu.Lock()
	m.failures++
	switch {
	case m.failures >= slowBackoffAfterFailures:
		m.backoff = slowBackoff
	case m.failures == 1 || m.backoff == 0:
		m.backoff = initialBackoff
	default:
		m.backoff *= 2
		if m.backoff > maxBackoff {
			m.backoff = maxBackoff
		}
	}
	m.backoffUntil = now.Add(m.backoff)
	m.status.BackoffUntil = m.backoffUntil.UnixMilli()
	failures := m.failures
	m.mu.Unlock()
	if failures == slowBackoffAfterFailures {
		m.logf("companion: %d failed starts in a row; retrying every %s", failures, slowBackoff)
	}
}

func (m *Manager) launchAttempt(ctx context.Context, now time.Time) {
	m.mu.Lock()
	cfg := m.cfg
	script := strings.TrimSpace(cfg.Script)
	resolver := m.resolveScript
	m.mu.Unlock()
	if script == "" && resolver != nil {
		script = resolver(cfg.DataDir)
	}
	m.mu.Lock()
	m.status.Script = script
	prevScript := m.resolvedScript
	py := m.resolvedPython
	havePy := m.pythonResolved
	m.mu.Unlock()
	if strings.TrimSpace(script) == "" {
		m.failAttempt(now, "companion: compressor_server.py was not found; pass the companion folder next to the binary or run from a checkout")
		return
	}
	if !havePy || prevScript != script || py.Note != "" {
		py = m.resolvePython(script, PythonConfig{Python: cfg.Python, VEnv: cfg.VEnv})
	}
	m.mu.Lock()
	m.resolvedScript = script
	m.resolvedPython = py
	m.pythonResolved = true
	m.status.Script = script
	m.status.Python = py.Path
	m.status.PythonNote = py.Note
	m.pythonCheckAt = now
	setup := ""
	if py.Note != "" || strings.TrimSpace(py.Path) == "" {
		setup = setupCommand(script, runtime.GOOS)
	}
	if setup != "" && setup != m.status.SetupCommand {
		m.logf("companion: %s; server compression waits until it is set up. Run: %s", py.Note, setup)
	}
	m.status.SetupCommand = setup
	m.mu.Unlock()
	if strings.TrimSpace(py.Path) == "" {
		m.failAttempt(now, "companion: no usable Python interpreter found; install Python 3.10-3.12 or run companion setup")
		return
	}

	token := ""
	if m.newToken != nil {
		token = m.newToken()
	}
	args := append([]string{}, py.Args...)
	args = append(args, script, "--host", cfg.Host, "--port", strconv.Itoa(cfg.Port))
	spec := launchSpec{
		Path:          py.Path,
		Args:          args,
		Script:        script,
		Host:          cfg.Host,
		Port:          cfg.Port,
		ShutdownToken: token,
	}
	proc, err := m.launch(spec)
	if err != nil {
		m.failAttempt(now, fmt.Sprintf("companion: start failed (%s): %v", py.Path, err))
		return
	}
	m.mu.Lock()
	if m.closed || m.paused {
		m.mu.Unlock()
		_ = proc.Kill()
		return
	}
	m.process = proc
	m.currentToken = token
	if m.everLaunched {
		m.restarts++
	} else {
		m.everLaunched = true
	}
	m.status.Restarts = m.restarts
	m.launchedAt = now
	m.backoffUntil = time.Time{}
	m.status.BackoffUntil = 0
	m.status.Managed = true
	m.status.Running = true
	m.status.Liveness = false
	m.status.Ready = false
	m.status.State = StateStarting
	m.status.Error = ""
	pid := proc.Pid()
	m.mu.Unlock()
	m.logf("companion: started pid %d on %s", pid, m.endpoint)
}

func (m *Manager) failAttempt(now time.Time, msg string) {
	m.mu.Lock()
	changed := m.lastErrorLog != msg
	m.lastErrorLog = msg
	m.status.State = StateError
	m.status.Error = msg
	m.status.Managed = false
	m.status.Running = false
	m.status.Liveness = false
	m.status.Ready = false
	m.mu.Unlock()
	if changed {
		m.logf("%s", msg)
	}
	m.recordFailure(now)
}

func (m *Manager) shutdownChild(ctx context.Context, proc managedProcess, token string, grace time.Duration) error {
	if proc == nil {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if token != "" && m.shutdown != nil {
		sctx := ctx
		var cancel context.CancelFunc
		if timeout := m.cfg.HealthTimeout; timeout > 0 {
			sctx, cancel = context.WithTimeout(ctx, timeout)
		}
		_ = m.shutdown(sctx, token)
		if cancel != nil {
			cancel()
		}
	}
	if !processDone(proc) && grace > 0 {
		timer := time.NewTimer(grace)
		select {
		case <-proc.Done():
		case <-timer.C:
		case <-ctx.Done():
		}
		if !timer.Stop() {
			select {
			case <-timer.C:
			default:
			}
		}
	}
	if !processDone(proc) {
		_ = proc.Kill()
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return nil
}

func processDone(p managedProcess) bool {
	if p == nil || p.Done() == nil {
		return true
	}
	select {
	case <-p.Done():
		return true
	default:
		return false
	}
}

func (m *Manager) requestShutdown(ctx context.Context, token string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, m.endpoint+"/shutdown", nil)
	if err != nil {
		return err
	}
	if token != "" {
		req.Header.Set("X-Shutdown-Token", token)
	}
	res, err := m.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = res.Body.Close() }()
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 4<<10))
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return fmt.Errorf("companion: shutdown status %d", res.StatusCode)
	}
	return nil
}

func newShutdownToken() string {
	var buf [16]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return strconv.FormatInt(time.Now().UnixNano(), 16)
	}
	return hex.EncodeToString(buf[:])
}

type realProcess struct {
	cmd  *exec.Cmd
	job  *processJob
	done chan struct{}
	err  error
}

func (p *realProcess) Pid() int {
	if p.cmd != nil && p.cmd.Process != nil {
		return p.cmd.Process.Pid
	}
	return 0
}

func (p *realProcess) Done() <-chan struct{} { return p.done }

func (p *realProcess) Err() error { return p.err }

func (p *realProcess) Kill() error {
	if p.cmd != nil && p.cmd.Process != nil {
		return p.cmd.Process.Kill()
	}
	return nil
}

func companionLaunchEnv(spec launchSpec, base []string) []string {
	env := append([]string{}, base...)
	env = append(env, "PYTHONUNBUFFERED=1")
	if spec.ShutdownToken != "" {
		env = append(env, EnvShutdownToken+"="+spec.ShutdownToken)
	}
	return env
}

func (m *Manager) launchReal(spec launchSpec) (managedProcess, error) {
	cmd := exec.Command(spec.Path, spec.Args...)
	cmd.Env = companionLaunchEnv(spec, os.Environ())
	cmd.Stdout = logWriter{logf: m.logf, prefix: "companion: "}
	cmd.Stderr = logWriter{logf: m.logf, prefix: "companion: "}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	job, err := newProcessJob()
	if err != nil {
		m.logf("companion: process job unavailable: %v", err)
		job = nil
	} else if err := job.Assign(cmd.Process.Pid); err != nil {
		m.logf("companion: process job assign failed: %v", err)
		job.Close()
		job = nil
	}
	proc := &realProcess{cmd: cmd, job: job, done: make(chan struct{})}
	go func() {
		proc.err = cmd.Wait()
		if proc.job != nil {
			proc.job.Close()
		}
		close(proc.done)
	}()
	return proc, nil
}

type logWriter struct {
	logf   func(string, ...any)
	prefix string
}

func (w logWriter) Write(p []byte) (int, error) {
	scanner := bufio.NewScanner(strings.NewReader(string(p)))
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line != "" {
			w.logf("%s%s", w.prefix, line)
		}
	}
	return len(p), nil
}
