// Package uistate owns the generic UI-state datastore: address grammar,
// revisioned writes with RFC 7396 patches, per-UI/profile caps, scope cleanup,
// and the durable per-profile change feed over the storage ui_state tables.
package uistate

import (
	"encoding/json"
	"regexp"
	"sync"
	"time"

	"chronicles-decree/server/internal/notify"
	"chronicles-decree/server/internal/storage"
)

// TopicChanged is the notify bus topic published after UI-state commits.
const TopicChanged = "uistate.changed"

// DefaultScope is the default (non-entity) scope for every address operation.
const DefaultScope = "ui"

// Limits caps rows and bytes for one UI id and the whole profile. Every row is
// also capped by RowBytes.
type Limits struct {
	RowsPerUI       int64 `json:"rows_per_ui"`
	BytesPerUI      int64 `json:"bytes_per_ui"`
	BytesPerProfile int64 `json:"bytes_per_profile"`
	RowBytes        int64 `json:"row_bytes"`
}

// DefaultLimits is the shipped budget: 64k rows, 8 MiB per UI, 64 MiB per
// profile, 1 MiB per row.
var DefaultLimits = Limits{
	RowsPerUI:       65536,
	BytesPerUI:      8 << 20,
	BytesPerProfile: 64 << 20,
	RowBytes:        1 << 20,
}

// FeedRetention is the number of retained feed events per profile.
const FeedRetention = 2048

// MaxScopesPerRead bounds one batch read fan-out.
const MaxScopesPerRead = 8

// defaultPollInterval is the periodic re-query fallback for Feed when no
// notify wakeup arrives (for example changes made through another manager).
const defaultPollInterval = time.Second

// Row is one state document. The caller already knows the UI id.
type Row struct {
	Namespace     string          `json:"namespace"`
	Key           string          `json:"key"`
	Scope         string          `json:"scope"`
	Revision      int64           `json:"revision"`
	SchemaVersion int64           `json:"schema_version"`
	UpdatedAt     int64           `json:"updated_at"`
	Bytes         int64           `json:"bytes"`
	Value         json.RawMessage `json:"value"`
}

// ReadRequest selects rows for one UI id. Scopes empty defaults to ["ui"];
// Select maps namespace to keys (an empty key list selects every key in that
// namespace).
type ReadRequest struct {
	Scopes []string            `json:"scopes"`
	Select map[string][]string `json:"select"`
}

// ReadResult carries the profile limits once plus the selected rows.
type ReadResult struct {
	UI     string `json:"ui"`
	Limits Limits `json:"limits"`
	Rows   []Row  `json:"rows"`
}

// PutRequest writes one row with exactly one of Value or Patch present.
// Revision 0 creates (expects absent); a positive revision must match the
// current revision. Overwrite bypasses the revision compare.
type PutRequest struct {
	Scope         string
	Revision      int64
	SchemaVersion int64
	Overwrite     bool
	Value         *json.RawMessage
	Patch         *json.RawMessage
}

// Event is one persisted change-feed entry. Synthetic reset events emitted to
// stale cursors carry only Seq, Op "reset", and CreatedAt.
type Event struct {
	Seq       int64
	Op        string
	UI        string
	Namespace string
	Key       string
	Scope     string
	Revision  int64
	CreatedAt int64
}

// Options tunes limits, feed retention, and feed poll fallback for a manager.
// Zero fields fall back to DefaultLimits / FeedRetention / the default poll
// interval; a negative PollInterval disables the periodic fallback.
type Options struct {
	Limits        Limits
	FeedRetention int
	PollInterval  time.Duration
}

// Manager owns all UI-state reads/writes and the change feed for one profile.
type Manager struct {
	db           *storage.DB
	notify       *notify.Bus
	clock        func() time.Time
	limits       Limits
	retention    int
	pollInterval time.Duration

	changeMu sync.Mutex
	changed  chan struct{}
}

// New builds a manager over a profile database and optional notify bus. A nil
// bus is tolerated; local commits still wake Feed through an in-process signal.
func New(db *storage.DB, bus *notify.Bus, clock func() time.Time, opts Options) *Manager {
	if clock == nil {
		clock = time.Now
	}
	limits := Limits{
		RowsPerUI:       pickLimit(opts.Limits.RowsPerUI, DefaultLimits.RowsPerUI),
		BytesPerUI:      pickLimit(opts.Limits.BytesPerUI, DefaultLimits.BytesPerUI),
		BytesPerProfile: pickLimit(opts.Limits.BytesPerProfile, DefaultLimits.BytesPerProfile),
		RowBytes:        pickLimit(opts.Limits.RowBytes, DefaultLimits.RowBytes),
	}
	retention := opts.FeedRetention
	if retention <= 0 {
		retention = FeedRetention
	}
	poll := opts.PollInterval
	if poll == 0 {
		poll = defaultPollInterval
	}
	return &Manager{
		db:           db,
		notify:       bus,
		clock:        clock,
		limits:       limits,
		retention:    retention,
		pollInterval: poll,
		changed:      make(chan struct{}),
	}
}

// Limits reports the enforced caps.
func (m *Manager) Limits() Limits { return m.limits }

func pickLimit(v, def int64) int64 {
	if v > 0 {
		return v
	}
	return def
}

func (m *Manager) nowMilli() int64 { return m.clock().UTC().UnixMilli() }

// Address grammar: one compiled pattern per element, no other rules.
var (
	uiPattern        = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)
	namespacePattern = regexp.MustCompile(`^[a-z][a-z0-9._-]{0,47}$`)
	keyPattern       = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)
	scopePattern     = regexp.MustCompile(`^[a-z][a-z0-9]{0,15}:[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)
)

// ValidateUI reports a well-formed UI owner id.
func ValidateUI(ui string) bool { return uiPattern.MatchString(ui) }

// ValidateNamespace reports a well-formed state namespace.
func ValidateNamespace(namespace string) bool { return namespacePattern.MatchString(namespace) }

// ValidateKey reports a well-formed state key.
func ValidateKey(key string) bool { return keyPattern.MatchString(key) }

// ValidateScope reports "ui" or a "<kind>:<id>" entity scope such as "chat:7".
func ValidateScope(scope string) bool {
	return scope == DefaultScope || scopePattern.MatchString(scope)
}

func normalizeScope(scope string) string {
	if scope == "" {
		return DefaultScope
	}
	return scope
}

// changeSignal returns the current broadcast channel closed on the next local
// change notification.
func (m *Manager) changeSignal() <-chan struct{} {
	m.changeMu.Lock()
	defer m.changeMu.Unlock()
	if m.changed == nil {
		m.changed = make(chan struct{})
	}
	return m.changed
}

// signalChanged wakes every Feed waiter through a channel broadcast.
func (m *Manager) signalChanged() {
	m.changeMu.Lock()
	defer m.changeMu.Unlock()
	if m.changed != nil {
		close(m.changed)
	}
	m.changed = make(chan struct{})
}

// publish signals local Feed waiters and publishes on the notify bus after a
// commit. A nil notify bus is a no-op.
func (m *Manager) publish(seq int64) {
	m.signalChanged()
	if m.notify != nil {
		m.notify.Publish(TopicChanged, seq)
	}
}

// PublishChanged signals chain subscribers after a change committed outside
// the manager's own write methods (for example after a profile reset that ran
// ResetTx inside another transaction). Integration calls it after commit.
func (m *Manager) PublishChanged() { m.publish(0) }

// PublishReset is an alias for PublishChanged kept for the reset-hook
// integration seam; it wakes feed subscribers after a reset transaction
// commits.
func (m *Manager) PublishReset() { m.publish(0) }
