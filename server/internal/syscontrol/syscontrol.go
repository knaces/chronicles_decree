// Package syscontrol owns the single runtime status snapshot and the
// restart/relisten signal channel. It stores no configuration; status
// providers are injected by the stack and read on demand.
package syscontrol

import (
	"context"
	"net"
	"sync"
	"time"

	"chronicles-decree/server/internal/companion"
)

// CompressionEngineStatus is one engine row of the per-engine status
// (ordered server, then browser).
type CompressionEngineStatus struct {
	ID      string `json:"id"`
	Enabled bool   `json:"enabled"`
	Ready   bool   `json:"ready"`
}

// CompressionStatus is the resolved compression worker status (from its health
// and config, never a parallel health cache). Engines is the per-engine
// aggregate over open spaces (enabled = engine enabled in at least one open
// space's effective profile config; ready for browser = a session claimed
// within the readiness TTL). Enabled/Ready describe the server engine; Reason
// says why it is unavailable and is empty when ready.
type CompressionStatus struct {
	Enabled bool                      `json:"enabled"`
	Ready   bool                      `json:"ready"`
	Reason  string                    `json:"reason"`
	Engines []CompressionEngineStatus `json:"engines"`
}

// Status is the runtime status snapshot served by GET /admin/status.
type Status struct {
	Version         string            `json:"version"`
	Listen          string            `json:"listen"`
	StartedAt       int64             `json:"started_at"`
	RestartRequired bool              `json:"restart_required"`
	RestartReasons  []string          `json:"restart_reasons"`
	Companion       companion.Status  `json:"companion"`
	Compression     CompressionStatus `json:"compression"`
	PendingRestore  any               `json:"pending_restore,omitempty"`
	// RestoreError says why the last staged restore was not applied; the server
	// runs on the data it had.
	RestoreError string `json:"restore_error,omitempty"`
}

// Manager owns the runtime status snapshot and restart signals.
type Manager struct {
	mu        sync.Mutex
	version   string
	listen    string
	startedAt int64
	clock     func() time.Time
	reasons   []string
	reasonSet map[string]bool

	companionFn      func() companion.Status
	compressionFn    func() CompressionStatus
	pendingRestoreFn func() (any, bool, error)
	relistenFn       func(context.Context) error
	restoreError     string

	restartCh   chan struct{}
	restartOnce sync.Once
}

// New builds a runtime control manager capturing version, bound listen address,
// and start time at construction.
func New(version, listen string, clock func() time.Time) *Manager {
	if clock == nil {
		clock = time.Now
	}
	return &Manager{
		version:   version,
		listen:    listen,
		startedAt: clock().UnixMilli(),
		clock:     clock,
		reasonSet: map[string]bool{},
		restartCh: make(chan struct{}),
	}
}

// SetListen records the actual bound listen address after a successful bind.
func (m *Manager) SetListen(addr string) {
	if m == nil {
		return
	}
	m.mu.Lock()
	m.listen = addr
	m.mu.Unlock()
}

// Listen returns the bound listen address.
func (m *Manager) Listen() string {
	if m == nil {
		return ""
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.listen
}

// MarkRestartRequired records a reason the process needs a clean restart;
// idempotent per reason.
func (m *Manager) MarkRestartRequired(reason string) {
	if m == nil || reason == "" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.reasonSet == nil {
		m.reasonSet = map[string]bool{}
	}
	if m.reasonSet[reason] {
		return
	}
	m.reasonSet[reason] = true
	m.reasons = append(m.reasons, reason)
}

// ClearRestartRequired removes a restart-required reason.
func (m *Manager) ClearRestartRequired(reason string) {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.reasonSet == nil || !m.reasonSet[reason] {
		return
	}
	delete(m.reasonSet, reason)
	for i, r := range m.reasons {
		if r == reason {
			m.reasons = append(m.reasons[:i], m.reasons[i+1:]...)
			break
		}
	}
}

// SetCompanionStatus wires the companion status provider (companion.Manager).
func (m *Manager) SetCompanionStatus(fn func() companion.Status) {
	if m == nil {
		return
	}
	m.mu.Lock()
	m.companionFn = fn
	m.mu.Unlock()
}

// SetCompressionStatus wires the compression worker status provider.
func (m *Manager) SetCompressionStatus(fn func() CompressionStatus) {
	if m == nil {
		return
	}
	m.mu.Lock()
	m.compressionFn = fn
	m.mu.Unlock()
}

// SetPendingRestore wires the staged-restore provider. It reports the value
// (passed through as any to avoid importing backup), whether one is pending,
// and an error.
func (m *Manager) SetPendingRestore(fn func() (any, bool, error)) {
	if m == nil {
		return
	}
	m.mu.Lock()
	m.pendingRestoreFn = fn
	m.mu.Unlock()
}

// SetRestoreError records why a staged restore was not applied by a reload.
func (m *Manager) SetRestoreError(msg string) {
	if m == nil {
		return
	}
	m.mu.Lock()
	m.restoreError = msg
	m.mu.Unlock()
}

// Status assembles the current runtime status snapshot.
func (m *Manager) Status(ctx context.Context) Status {
	_ = ctx
	if m == nil {
		return Status{}
	}
	m.mu.Lock()
	st := Status{
		Version:         m.version,
		Listen:          m.listen,
		StartedAt:       m.startedAt,
		RestartReasons:  append([]string{}, m.reasons...),
		RestartRequired: len(m.reasons) > 0,
		RestoreError:    m.restoreError,
	}
	companionFn := m.companionFn
	compressionFn := m.compressionFn
	pendingFn := m.pendingRestoreFn
	m.mu.Unlock()

	if companionFn != nil {
		st.Companion = companionFn()
	}
	if compressionFn != nil {
		st.Compression = compressionFn()
	}
	if pendingFn != nil {
		pending, ok, err := pendingFn()
		if err == nil && ok {
			st.PendingRestore = pending
		}
	}
	return st
}

// RequestRestart signals the clean soft-restart loop. The signal is idempotent
// and coalesced: repeated calls close the same channel once.
func (m *Manager) RequestRestart() {
	if m == nil {
		return
	}
	m.mu.Lock()
	ch := m.restartCh
	if ch == nil {
		ch = make(chan struct{})
		m.restartCh = ch
	}
	m.mu.Unlock()
	m.restartOnce.Do(func() { close(ch) })
}

// SetRelisten wires the way to answer on the configured address without a
// restart.
func (m *Manager) SetRelisten(fn func(context.Context) error) {
	if m == nil {
		return
	}
	m.mu.Lock()
	m.relistenFn = fn
	m.mu.Unlock()
}

// Relisten answers on the configured address from now on. Open connections and
// running work stay. Without a listener to move it asks for a restart.
func (m *Manager) Relisten(ctx context.Context) error {
	if m == nil {
		return nil
	}
	m.mu.Lock()
	fn := m.relistenFn
	m.mu.Unlock()
	if fn == nil {
		m.RequestRestart()
		return nil
	}
	if err := fn(ctx); err != nil {
		return err
	}
	m.ClearRestartRequired("listen")
	return nil
}

// SameAddress reports whether two listen addresses mean the same: every address
// of the machine has several spellings.
func SameAddress(a, b string) bool {
	hostA, portA, errA := net.SplitHostPort(a)
	hostB, portB, errB := net.SplitHostPort(b)
	if errA != nil || errB != nil {
		return a == b
	}
	return portA == portB && (hostA == hostB || everyAddress(hostA) && everyAddress(hostB))
}

func everyAddress(host string) bool {
	ip := net.ParseIP(host)
	return host == "" || ip != nil && ip.IsUnspecified()
}

// RestartRequested returns the channel closed when a restart/relisten is
// requested.
func (m *Manager) RestartRequested() <-chan struct{} {
	if m == nil {
		return nil
	}
	m.mu.Lock()
	if m.restartCh == nil {
		m.restartCh = make(chan struct{})
	}
	ch := m.restartCh
	m.mu.Unlock()
	return ch
}
