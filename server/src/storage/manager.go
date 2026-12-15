package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	_ "modernc.org/sqlite" // pure-Go driver, no CGo (decision record: see spec Â§Design Notes)
)

// ErrChatNotFound reports a Chat_[ID].db that does not exist on disk.
var ErrChatNotFound = errors.New("storage: chat not found")

// ErrNotFound reports a missing row in the profile/system store.
var ErrNotFound = errors.New("storage: not found")

// ErrInUse reports a delete blocked by dependent rows.
var ErrInUse = errors.New("storage: in use")

const (
	// ProfileFile is the per-user profile/library database.
	ProfileFile = "profile.db"
	// SystemFile is the global auth/system database.
	SystemFile = "App_Core.db"
	// DefaultIdleTTL implements the spec's "lazy closing": idle per-chat
	// handles are closed after this long and reopened on demand.
	DefaultIdleTTL = 5 * time.Minute
)

// Options carries app-level SQLite settings. Empty Synchronous means normal.
type Options struct {
	// Synchronous is full | normal | off. NORMAL is the default and the
	// project's normal mode; OFF trades durability for speed.
	Synchronous string
	// BusyTimeoutMS waits for a competing writer (default 5000).
	BusyTimeoutMS int
	// CacheSizeKiB is the per-connection page cache (default 8000 = 8 MiB).
	CacheSizeKiB int
	// TempStore is memory | file (default memory).
	TempStore string
	// MmapSizeMB maps a prefix of the DB into memory (default 16; negative
	// disables mmap).
	MmapSizeMB int
}

// Default tuning (used when an option is left zero).
const (
	DefaultBusyTimeoutMS = 5000
	DefaultCacheSizeKiB  = 8000
	DefaultTempStore     = "memory"
	DefaultMmapSizeMB    = 16
)

type Manager struct {
	dataDir string
	core    *sql.DB
	opts    Options

	mu       sync.Mutex
	chats    map[int64]*chatHandle
	idleTTL  time.Duration
	closed   bool
	readOnly bool
}

type chatHandle struct {
	db       *sql.DB
	lastUsed time.Time
}

// Open prepares the data directory, opens profile.db in WAL mode, and applies
// its schema. It does NOT open any chat databases. (The global system DB is a
// separate SystemStore; a space manager is opened on users/<id>/profile.db.)
// The default SQLite synchronous mode is normal.
// Manager owns profile.db and the set of open per-chat databases.
// Exactly one *sql.DB handle exists per chat file; handles are opened
// lazily, swept when idle, and closed on shutdown.
func Open(dataDir string) (*Manager, error) {
	return OpenWithOptions(dataDir, Options{})
}

// OpenWithOptions is Open with explicit app-level SQLite settings.
func OpenWithOptions(dataDir string, opts Options) (*Manager, error) {
	opts, err := normalizeOptions(opts)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return nil, fmt.Errorf("storage: create data dir %q: %w", dataDir, err)
	}
	core, err := openSQLite(filepath.Join(dataDir, ProfileFile), opts)
	if err != nil {
		return nil, fmt.Errorf("storage: open %s: %w", ProfileFile, err)
	}
	if err := execSchema(core, profileStatements); err != nil {
		_ = core.Close()
		return nil, fmt.Errorf("storage: %s schema: %w", ProfileFile, err)
	}
	if err := migrateProfile(core); err != nil {
		_ = core.Close()
		return nil, fmt.Errorf("storage: %s migration: %w", ProfileFile, err)
	}
	return &Manager{
		dataDir: dataDir,
		core:    core,
		opts:    opts,
		chats:   make(map[int64]*chatHandle),
		idleTTL: DefaultIdleTTL,
	}, nil
}

// OpenProfileReadOnly opens an existing profile.db without creating it,
// applying the schema, or running migrations. The connection is opened with
// SQLite mode=ro plus query_only, and Close never checkpoints, so inspecting a
// profile cannot mutate or upgrade it. Use this for tools such as dbtool; use
// Open for a live profile.
func OpenProfileReadOnly(profileDir string) (*Manager, error) {
	opts, err := normalizeOptions(Options{})
	if err != nil {
		return nil, err
	}
	path := filepath.Join(profileDir, ProfileFile)
	if _, err := os.Stat(path); err != nil {
		return nil, fmt.Errorf("storage: open read-only %s: %w", path, err)
	}
	core, err := openSQLiteReadOnly(path, opts)
	if err != nil {
		return nil, fmt.Errorf("storage: open read-only %s: %w", path, err)
	}
	return &Manager{
		dataDir:  profileDir,
		core:     core,
		opts:     opts,
		chats:    make(map[int64]*chatHandle),
		idleTTL:  DefaultIdleTTL,
		readOnly: true,
	}, nil
}

// Core exposes the profile DB handle (libraries, APIs/connections, secrets,
// and profile config). The global system DB lives on a separate SystemStore.
func (m *Manager) Core() *sql.DB { return m.core }

// DataDir is the base directory for profile.db, chat DBs, and assets.
func (m *Manager) DataDir() string { return m.dataDir }

// SetIdleTTL overrides the lazy-close TTL (tests use short TTLs).
func (m *Manager) SetIdleTTL(ttl time.Duration) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.idleTTL = ttl
}

// CreateChat allocates the next chat ID (persisted in profile.db config
// as 'chat.id_counter'), creates Chat_[ID].db with the chat schema, and
// keeps its handle open.
func (m *Manager) CreateChat(ctx context.Context) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	if err := ctx.Err(); err != nil {
		return 0, err
	}
	id, err := m.nextChatIDLocked()
	if err != nil {
		return 0, err
	}
	db, err := openSQLite(m.chatPath(id), m.opts)
	if err != nil {
		return 0, fmt.Errorf("storage: create chat %d: %w", id, err)
	}
	if err := applyChatSchema(db); err != nil {
		_ = db.Close()
		return 0, fmt.Errorf("storage: chat %d schema: %w", id, err)
	}
	m.chats[id] = &chatHandle{db: db, lastUsed: time.Now()}
	return id, nil
}

// DeleteChat closes the chat handle (if open) and permanently removes
// Chat_[ID].db plus its WAL/SHM sidecars. Its chat-scoped per-UI state rows are
// removed in the profile transaction before the handle closes, so a failed
// profile write leaves the chat intact. Missing file -> ErrChatNotFound.
func (m *Manager) DeleteChat(ctx context.Context, id int64) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()

	path := m.chatPath(id)
	if _, err := os.Stat(path); err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return fmt.Errorf("storage: chat %d: %w", id, ErrChatNotFound)
		}
		return fmt.Errorf("storage: stat chat %d: %w", id, err)
	}
	if err := m.deleteChatUIState(ctx, id); err != nil {
		return err
	}
	if h, ok := m.chats[id]; ok {
		if err := h.db.Close(); err != nil {
			return fmt.Errorf("storage: close chat %d: %w", id, err)
		}
		delete(m.chats, id)
	}
	// The database goes first so a failed sidecar removal can never strip a
	// live WAL. Both sidecars are attempted, and the first error is reported:
	// leaving either behind is an orphan, not a reason to skip the other.
	if err := os.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("storage: delete chat %d: %w", id, err)
	}
	var firstErr error
	for _, suffix := range []string{"-wal", "-shm"} {
		if err := os.Remove(path + suffix); err != nil && !errors.Is(err, fs.ErrNotExist) && firstErr == nil {
			firstErr = fmt.Errorf("storage: delete chat %d%s: %w", id, suffix, err)
		}
	}
	return firstErr
}

// Chat returns the open database handle for a chat, reopening it lazily
// (with the chat schema) if it was swept or never opened this run.
// Returns ErrChatNotFound if Chat_[ID].db does not exist on disk.
func (m *Manager) Chat(ctx context.Context, id int64) (*sql.DB, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()

	now := time.Now()
	m.sweepLocked(now)

	if h, ok := m.chats[id]; ok {
		h.lastUsed = now
		return h.db, nil
	}
	path := m.chatPath(id)
	if _, err := os.Stat(path); err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, fmt.Errorf("storage: chat %d: %w", id, ErrChatNotFound)
		}
		return nil, fmt.Errorf("storage: stat chat %d: %w", id, err)
	}
	db, err := openSQLite(path, m.opts)
	if err != nil {
		return nil, fmt.Errorf("storage: open chat %d: %w", id, err)
	}
	if err := applyChatSchema(db); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("storage: chat %d schema: %w", id, err)
	}
	m.chats[id] = &chatHandle{db: db, lastUsed: now}
	return db, nil
}

// ChatExists reports whether Chat_[ID].db exists on disk.
func (m *Manager) ChatExists(ctx context.Context, id int64) (bool, error) {
	if err := ctx.Err(); err != nil {
		return false, err
	}
	_, err := os.Stat(m.chatPath(id))
	if err == nil {
		return true, nil
	}
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	return false, fmt.Errorf("storage: stat chat %d: %w", id, err)
}

// ChatIDs lists chat IDs by scanning the data dir for Chat_[ID].db files.
// Foreign files that don't parse are ignored.
func (m *Manager) ChatIDs(ctx context.Context) ([]int64, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(m.dataDir)
	if err != nil {
		return nil, fmt.Errorf("storage: list %q: %w", m.dataDir, err)
	}
	ids := make([]int64, 0, len(entries))
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		if !strings.HasPrefix(name, "Chat_") || !strings.HasSuffix(name, ".db") {
			continue
		}
		num := strings.TrimSuffix(strings.TrimPrefix(name, "Chat_"), ".db")
		id, err := strconv.ParseInt(num, 10, 64)
		if err != nil {
			continue
		}
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	return ids, nil
}

// Close closes every open chat handle and profile.db. Idempotent.
// Checkpoint truncates the WAL of the profile DB and every open chat DB. It
// is safe to call while idle; a busy database reports an error from SQLite.
func (m *Manager) Checkpoint(ctx context.Context) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed || m.readOnly {
		return nil
	}
	var firstErr error
	for _, h := range m.chats {
		if _, err := h.db.ExecContext(ctx, `PRAGMA wal_checkpoint(TRUNCATE)`); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	if _, err := m.core.ExecContext(ctx, `PRAGMA wal_checkpoint(TRUNCATE)`); err != nil && firstErr == nil {
		firstErr = err
	}
	return firstErr
}

func (m *Manager) Close() error {
	m.mu.Lock()
	defer m.mu.Unlock()

	if m.closed {
		return nil
	}
	m.closed = true
	var firstErr error
	for id, h := range m.chats {
		// Best-effort: shrink the WAL before closing an inactive handle.
		_, _ = h.db.Exec(`PRAGMA wal_checkpoint(TRUNCATE)`)
		if err := h.db.Close(); err != nil && firstErr == nil {
			firstErr = err
		}
		delete(m.chats, id)
	}
	if !m.readOnly {
		_, _ = m.core.Exec(`PRAGMA wal_checkpoint(TRUNCATE)`)
	}
	if err := m.core.Close(); err != nil && firstErr == nil {
		firstErr = err
	}
	// Keep m.core non-nil: late callers get "database is closed" errors
	// from database/sql instead of a nil-pointer panic.
	return firstErr
}

// sweepLocked closes handles idle longer than idleTTL. Call with mu held.
func (m *Manager) sweepLocked(now time.Time) {
	for id, h := range m.chats {
		if now.Sub(h.lastUsed) >= m.idleTTL {
			_, _ = h.db.Exec(`PRAGMA wal_checkpoint(TRUNCATE)`)
			_ = h.db.Close()
			delete(m.chats, id)
		}
	}
}

func (m *Manager) chatPath(id int64) string {
	return filepath.Join(m.dataDir, fmt.Sprintf("Chat_%d.db", id))
}

func (m *Manager) nextChatIDLocked() (int64, error) {
	var current sql.NullString
	err := m.core.QueryRow(
		`SELECT value FROM config WHERE type='app' AND key='chat.id_counter'`,
	).Scan(&current)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return 0, fmt.Errorf("storage: read chat id counter: %w", err)
	}
	var next int64 = 1
	if current.Valid {
		v, err := strconv.ParseInt(current.String, 10, 64)
		if err != nil {
			return 0, fmt.Errorf("storage: bad chat id counter %q: %w", current.String, err)
		}
		next = v + 1
	}
	if _, err := m.core.Exec(
		`INSERT INTO config (type, key, value) VALUES ('app', 'chat.id_counter', ?)
		 ON CONFLICT (type, key) DO UPDATE SET value = excluded.value`,
		strconv.FormatInt(next, 10),
	); err != nil {
		return 0, fmt.Errorf("storage: write chat id counter: %w", err)
	}
	return next, nil
}

// openSQLite opens one SQLite file with the project's standard settings:
// WAL mode, single connection (avoids SQLITE_BUSY between our own
// writers â€” see AGENTS.md), busy timeout, NORMAL sync.
// normalizeSynchronous resolves the app-level synchronous mode. Empty means
// normal (the project default).
func normalizeSynchronous(raw string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "normal":
		return "NORMAL", nil
	case "full":
		return "FULL", nil
	case "off":
		return "OFF", nil
	default:
		return "", fmt.Errorf("storage: sqlite synchronous %q must be full|normal|off", raw)
	}
}

func normalizeOptions(opts Options) (Options, error) {
	syncMode, err := normalizeSynchronous(opts.Synchronous)
	if err != nil {
		return Options{}, err
	}
	opts.Synchronous = syncMode
	if opts.BusyTimeoutMS <= 0 {
		opts.BusyTimeoutMS = DefaultBusyTimeoutMS
	}
	if opts.CacheSizeKiB <= 0 {
		opts.CacheSizeKiB = DefaultCacheSizeKiB
	}
	switch strings.ToLower(strings.TrimSpace(opts.TempStore)) {
	case "", "memory":
		opts.TempStore = "MEMORY"
	case "file":
		opts.TempStore = "FILE"
	default:
		return Options{}, fmt.Errorf("storage: sqlite temp_store %q must be memory|file", opts.TempStore)
	}
	if opts.MmapSizeMB == 0 {
		opts.MmapSizeMB = DefaultMmapSizeMB
	}
	return opts, nil
}

// sqliteDSN attaches the project pragmas to every pooled connection. The
// driver applies them on connect, so a replacement connection (after a
// driver-level discard) still has foreign_keys and the busy timeout. Executing
// them once on the first connection is not enough: database/sql can drop and
// reopen connections at any time.
func sqliteDSN(path string, opts Options) string {
	mmap := int64(opts.MmapSizeMB) << 20
	if opts.MmapSizeMB < 0 {
		mmap = 0
	}
	pragmas := []string{
		fmt.Sprintf("busy_timeout(%d)", opts.BusyTimeoutMS),
		`synchronous(` + opts.Synchronous + `)`,
		`foreign_keys(1)`,
		fmt.Sprintf("cache_size(-%d)", opts.CacheSizeKiB),
		`temp_store(` + opts.TempStore + `)`,
		fmt.Sprintf("mmap_size(%d)", mmap),
		`journal_mode(WAL)`,
	}
	q := url.Values{}
	for _, pragma := range pragmas {
		q.Add("_pragma", pragma)
	}
	sep := "?"
	if strings.Contains(path, "?") {
		sep = "&"
	}
	return path + sep + q.Encode()
}

func openSQLite(path string, opts Options) (*sql.DB, error) {
	db, err := sql.Open("sqlite", sqliteDSN(path, opts))
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	db.SetConnMaxLifetime(0) // keep the one connection alive so per-connection state stays warm

	var mode string
	if err := db.QueryRow(`PRAGMA journal_mode=WAL`).Scan(&mode); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("storage: set WAL on %s: %w", path, err)
	}
	if !strings.EqualFold(mode, "wal") {
		_ = db.Close()
		return nil, fmt.Errorf("storage: %s journal_mode is %q, want WAL", path, mode)
	}
	return db, nil
}

// sqliteReadOnlyDSN opens an existing file with SQLite's mode=ro URI parameter
// and query_only. Journal mode and synchronous are omitted: both would write
// the file. The path is a file: URI so SQLite parses mode=ro itself.
func sqliteReadOnlyDSN(path string, opts Options) string {
	pragmas := []string{
		fmt.Sprintf("busy_timeout(%d)", opts.BusyTimeoutMS),
		`foreign_keys(1)`,
		fmt.Sprintf("cache_size(-%d)", opts.CacheSizeKiB),
		`temp_store(` + opts.TempStore + `)`,
		`query_only(ON)`,
	}
	q := url.Values{}
	q.Set("mode", "ro")
	for _, pragma := range pragmas {
		q.Add("_pragma", pragma)
	}
	slash := filepath.ToSlash(path)
	if !strings.HasPrefix(slash, "/") {
		slash = "/" + slash
	}
	u := url.URL{Scheme: "file", Path: slash, RawQuery: q.Encode()}
	return u.String()
}

func openSQLiteReadOnly(path string, opts Options) (*sql.DB, error) {
	// A relative path would become a root-relative file: URI ("file:///...");
	// resolve first so `dbtool -data relative/dir` works on Windows.
	abs, err := filepath.Abs(path)
	if err != nil {
		return nil, fmt.Errorf("storage: resolve %s: %w", path, err)
	}
	db, err := sql.Open("sqlite", sqliteReadOnlyDSN(abs, opts))
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	db.SetConnMaxLifetime(0)
	return db, nil
}
