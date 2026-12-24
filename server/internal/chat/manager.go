package chat

import (
	"context"
	"encoding/json"
	"errors"
	"sort"
	"strings"
	"sync"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/notify"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

// UniverseScenario is the scenario projection the chat manager needs from the
// profile universe manager hook.
type UniverseScenario struct {
	Name      string
	Greetings []string
}

// UniverseCastRow is the cast projection needed to seed a new-chat party
// roster. CharacterID optionally links a library character sheet; an empty id
// seeds a name-only member.
type UniverseCastRow struct {
	Name        string
	CharacterID string
}

// UniverseInfo is the universe card projection needed for chat creation,
// greeting snapshots, and settings validation.
type UniverseInfo struct {
	DisplayName string
	Scenarios   []UniverseScenario
	Cast        []UniverseCastRow
}

// BranchHookTx describes one branch prefix copy while both chat transactions
// are live. SourceTx is a read transaction on the source chat; DestTx is the
// destination write transaction for the new chat. CopiedRowIDs lists the copied
// row ids in (position, id) copy order.
type BranchHookTx struct {
	SourceChatID    string
	DestChatID      string
	ThroughRowID    string
	ThroughPosition int64
	CopiedRowIDs    []string
	SourceTx        storage.Tx
	DestTx          storage.Tx
}

// BranchHookInfo describes one branch copy after the chat transactions and
// sessions are released (no transaction access).
type BranchHookInfo struct {
	SourceChatID    string
	DestChatID      string
	ThroughRowID    string
	ThroughPosition int64
	CopiedRowIDs    []string
}

// Hooks are the optional cross-domain closures injected by the space
// composition. Nil hooks fall back to the narrowest safe behavior documented
// on each field.
type Hooks struct {
	// NormalizeLoreSpec validates and canonicalizes a chat lorebook entry
	// spec. Nil uses lore.NormalizeSpecJSON.
	NormalizeLoreSpec func(key string, raw json.RawMessage) (json.RawMessage, error)
	// ResolveUniverse resolves a profile universe card by id. A missing card
	// returns apperr.NotFound. Nil makes every non-empty universe id invalid.
	ResolveUniverse func(ctx context.Context, id string) (UniverseInfo, error)
	// ConnectionExists reports whether a profile connection id exists. Nil
	// makes every non-empty connection id invalid.
	ConnectionExists func(ctx context.Context, id string) (bool, error)
	// ConnectionType returns the type of a profile connection id (empty when
	// unknown/missing). Nil skips chat-type validation for chat connection
	// references.
	ConnectionType func(ctx context.Context, id string) (string, error)
	// PromptbookExists reports whether a profile promptbook entry exists. Nil
	// makes every non-empty promptbook ref invalid.
	PromptbookExists func(ctx context.Context, id string) (bool, error)
	// LorebookExists reports whether a profile user lorebook exists. Nil makes
	// every non-empty lorebook ref invalid.
	LorebookExists func(ctx context.Context, id string) (bool, error)
	// PromptbookDefaults returns the effective profile prompting.promptbook
	// attachment ids materialized into new chats.
	PromptbookDefaults func(ctx context.Context) ([]string, error)
	// LorebookDefaults returns the effective profile prompting.lorebook
	// attachment ids materialized into new chats.
	LorebookDefaults func(ctx context.Context) ([]string, error)
	// ResolveProfileLoreEntry resolves one profile lorebook entry for a
	// profile-scope starred note. A missing entry returns found=false, nil.
	ResolveProfileLoreEntry func(ctx context.Context, bookID, entryID string) (title, text string, found bool, err error)
	// GreetingRoster returns the chat's party roster for expanding greeting
	// macros. Nil leaves {{user}} and roster macros literal.
	GreetingRoster func(ctx context.Context, tx storage.Tx) (scroll.PartyRoster, error)
	// InitChat hooks run inside the chat creation transaction after settings
	// and before the initial greeting row, which needs the seeded roster.
	InitChat []func(ctx context.Context, tx storage.Tx) error
	// InitChatWithInfo hooks run inside the chat creation transaction after
	// InitChat hooks and receive the resolved universe projection (empty when
	// no universe is selected).
	InitChatWithInfo []func(ctx context.Context, tx storage.Tx, info UniverseInfo) error
	// CloneChat hooks run inside the branch destination transaction with the
	// source read transaction and destination write transaction.
	CloneChat []func(ctx context.Context, srcTx, dstTx storage.Tx) error
	// BranchChat hooks run inside the branch destination transaction after the
	// prefix copy and CloneChat hooks, in registration order, with both the
	// source read transaction and destination write transaction valid.
	BranchChat []func(ctx context.Context, in BranchHookTx) error
	// AfterBranch hooks run after the branch copy transactions and chat
	// sessions are released, before the destination profile registry insert,
	// in registration order. They receive no transaction.
	AfterBranch []func(ctx context.Context, in BranchHookInfo) error
	// RollbackBranch hooks run best-effort in registration order after any
	// branch failure (copy transaction, AfterBranch, or profile registry
	// insert) with a non-canceled context, before destination files are
	// removed. They return no error so rollback cannot mask the original
	// failure.
	RollbackBranch []func(ctx context.Context, in BranchHookInfo)
	// DeleteChat hooks run inside Delete after the chat database files are
	// deleted and before the profile registry row is CAS-deleted, in
	// registration order. An error aborts the delete leaving the registry row
	// retryable (Store.Delete is idempotent, so retries re-invoke the hooks).
	DeleteChat []func(ctx context.Context, chatID string) error
	// DeleteChatTx hooks run inside Delete's profile registry write
	// transaction after the CAS DELETE row succeeds, in registration order
	// with the transaction. An error rolls back the registry deletion so the
	// delete stays retryable (Store.Delete is idempotent, so retries re-invoke
	// the hooks).
	DeleteChatTx []func(ctx context.Context, tx storage.Tx, chatID string) error
	// AfterDeleteChat hooks run after the registry transaction commits and the
	// ChangeDeleted publish, in registration order. Notification-only: they
	// receive no transaction and cannot fail the delete.
	AfterDeleteChat []func(ctx context.Context, chatID string)
}

// Options configures a chat Manager.
type Options struct {
	// SelectionDebounce coalesces pending candidate selection flushes.
	// Values <= 0 default to 150ms.
	SelectionDebounce time.Duration
	Hooks             Hooks
	// StageRunner executes generation stages for operations. Nil makes
	// operations that require stages return apperr.NotConfigured before any
	// mutation.
	StageRunner StageRunner
}

// Manager is the single writer for chat-tier tables (opened through chat
// Store sessions) and the profile-tier chat registry. It also owns the
// in-memory turn overlay (stage reservations, candidates, selection writer,
// and live-action guards).
type Manager struct {
	profileDB *storage.DB
	store     *Store
	bus       *notify.Bus
	clock     func() time.Time
	hooks     Hooks
	debounce  time.Duration
	alloc     *Allocator

	// registryMu serializes profile chat-row mutations (Update/Delete) so a
	// concurrent rename cannot change the registry revision between file
	// deletion and the CAS profile delete.
	registryMu sync.Mutex

	mu       sync.Mutex
	overlays map[string]*chatOverlay
	live     map[string]LiveAction
	held     map[string][]int64
	runner   StageRunner
	closed   bool
	// onPublish, when set (tests), runs synchronously inside publish before
	// the notify bus receives the change so lock-order tests can assert the
	// per-chat session was released first.
	onPublish func(scroll.Change)

	settingsMu        sync.RWMutex
	settingKeys       map[string]SettingParser
	connectionRefKeys map[string]bool
}

// NewManager builds the chat manager over the profile database handle and the
// chat store. profileDB owns the chat registry table; chat-tier tables are
// reached only through store sessions.
func NewManager(profileDB *storage.DB, store *Store, bus *notify.Bus, clock func() time.Time, opts Options) *Manager {
	if clock == nil {
		clock = time.Now
	}
	debounce := opts.SelectionDebounce
	if debounce <= 0 {
		debounce = 150 * time.Millisecond
	}
	m := &Manager{
		profileDB:         profileDB,
		store:             store,
		bus:               bus,
		clock:             clock,
		hooks:             opts.Hooks,
		debounce:          debounce,
		alloc:             NewAllocator(),
		overlays:          make(map[string]*chatOverlay),
		live:              make(map[string]LiveAction),
		held:              make(map[string][]int64),
		runner:            opts.StageRunner,
		settingKeys:       builtinSettingParsers(),
		connectionRefKeys: make(map[string]bool),
	}
	m.alloc.RegisterSource(chatRowPositionSource{})
	return m
}

// chatRowPositionSource is the chat_row allocator source: the maximum
// position across committed chat rows, if any, and point occupancy.
type chatRowPositionSource struct{}

func (chatRowPositionSource) SourceName() string { return chatRowSourceName }

func (chatRowPositionSource) Max(ctx context.Context, tx storage.Tx) (int64, bool, error) {
	var maxPos, count int64
	if err := tx.QueryRow(ctx,
		`SELECT COALESCE(MAX(position), 0), COUNT(*) FROM chat_row`).Scan(&maxPos, &count); err != nil {
		return 0, false, err
	}
	return maxPos, count > 0, nil
}

func (chatRowPositionSource) Occupied(ctx context.Context, tx storage.Tx, pos int64) (bool, error) {
	var one int
	err := tx.QueryRow(ctx, `SELECT 1 FROM chat_row WHERE position = ? LIMIT 1`, pos).Scan(&one)
	if err == nil {
		return true, nil
	}
	if errors.Is(err, storage.ErrNoRows) {
		return false, nil
	}
	return false, err
}

// RegisterPositionSource registers an additional position source (W5 images)
// on the single shared allocator. Sources participate in allocation maxima and
// in row/stage/move occupancy checks.
func (m *Manager) RegisterPositionSource(src PositionSource) {
	m.alloc.RegisterSource(src)
}

// SetStageRunner replaces the stage execution callback (used by W5 wiring and
// tests).
func (m *Manager) SetStageRunner(r StageRunner) {
	m.mu.Lock()
	m.runner = r
	m.mu.Unlock()
}

func (m *Manager) stageRunner() StageRunner {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.runner
}

// Close flushes pending overlay selections, stops debounce timers, and drops
// in-memory overlay/live-action state. It is idempotent.
func (m *Manager) Close() error {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return nil
	}
	m.closed = true
	chatIDs := make([]string, 0, len(m.overlays))
	for chatID, ov := range m.overlays {
		if ov.timer != nil {
			ov.timer.Stop()
			ov.timer = nil
		}
		if ov.hasDirty() {
			chatIDs = append(chatIDs, chatID)
		}
	}
	m.mu.Unlock()

	var errs []error
	for _, chatID := range chatIDs {
		if err := m.flushPendingChat(context.Background(), chatID, true); err != nil {
			errs = append(errs, err)
		}
	}

	m.mu.Lock()
	m.overlays = make(map[string]*chatOverlay)
	m.live = make(map[string]LiveAction)
	m.mu.Unlock()
	return errors.Join(errs...)
}

func (m *Manager) nowMs() int64 { return m.clock().UnixMilli() }

func (m *Manager) normalizeLoreSpec(key string, raw json.RawMessage) (json.RawMessage, error) {
	if m.hooks.NormalizeLoreSpec != nil {
		return m.hooks.NormalizeLoreSpec(key, raw)
	}
	return lore.NormalizeSpecJSON(key, raw)
}

func (m *Manager) resolveUniverse(ctx context.Context, id string) (UniverseInfo, bool, error) {
	if m.hooks.ResolveUniverse == nil {
		return UniverseInfo{}, false, nil
	}
	info, err := m.hooks.ResolveUniverse(ctx, id)
	if err != nil {
		if apperr.Is(err, apperr.CodeNotFound) {
			return UniverseInfo{}, false, nil
		}
		return UniverseInfo{}, false, err
	}
	return info, true, nil
}

func (m *Manager) connectionExists(ctx context.Context, id string) (bool, error) {
	if m.hooks.ConnectionExists == nil {
		return false, nil
	}
	return m.hooks.ConnectionExists(ctx, id)
}

// chatConnectionTypeError returns a validation error when the connection type
// hook reports a non-chat connection. Nil hooks and empty types skip.
func (m *Manager) chatConnectionTypeError(ctx context.Context, id, settingKey, message string) error {
	if m.hooks.ConnectionType == nil || strings.TrimSpace(id) == "" {
		return nil
	}
	connType, err := m.hooks.ConnectionType(ctx, id)
	if err != nil {
		return err
	}
	if connType != "" && connType != "chat" {
		if message == "invalid chat creation" {
			return apperr.Validation(message, settingKey+": must reference a chat connection")
		}
		return invalidSetting(settingKey, "must reference a chat connection")
	}
	return nil
}

func (m *Manager) promptbookExists(ctx context.Context, id string) (bool, error) {
	if m.hooks.PromptbookExists == nil {
		return false, nil
	}
	return m.hooks.PromptbookExists(ctx, id)
}

func (m *Manager) lorebookExists(ctx context.Context, id string) (bool, error) {
	if m.hooks.LorebookExists == nil {
		return false, nil
	}
	return m.hooks.LorebookExists(ctx, id)
}

func (m *Manager) promptbookDefaults(ctx context.Context) ([]string, error) {
	if m.hooks.PromptbookDefaults == nil {
		return nil, nil
	}
	return m.hooks.PromptbookDefaults(ctx)
}

func (m *Manager) lorebookDefaults(ctx context.Context) ([]string, error) {
	if m.hooks.LorebookDefaults == nil {
		return nil, nil
	}
	return m.hooks.LorebookDefaults(ctx)
}

func (m *Manager) resolveProfileLoreEntry(ctx context.Context, bookID, entryID string) (string, string, bool, error) {
	if m.hooks.ResolveProfileLoreEntry == nil {
		return "", "", false, nil
	}
	return m.hooks.ResolveProfileLoreEntry(ctx, bookID, entryID)
}

func (m *Manager) publish(change scroll.Change) {
	if m.onPublish != nil {
		m.onPublish(change)
	}
	PublishChange(m.bus, change)
}

// acquireExisting opens a session for a registered chat whose database file
// exists on disk. It never creates an empty chat database for a missing file
// and returns typed NotFound for an unregistered chat or missing data file.
func (m *Manager) acquireExisting(ctx context.Context, chatID string) (*Session, error) {
	if _, err := m.getChat(ctx, chatID); err != nil {
		return nil, err
	}
	return AcquireExisting(ctx, m.store, chatID)
}

// ReadTx runs fn inside a read transaction on an existing registered chat.
//
// Lock order/reentrance (X-6): the per-chat session lock is non-reentrant and
// blocking. Callbacks inside ReadTx/WriteTx must use tx-scoped owner helpers
// (SettingsValuesTx, ChatLoreEntriesTx, party.PromptRoster,
// extensions.ReadSnapshot, etc.) and must never call session-opening chat APIs
// (GetSettings, State, ReadTx, WriteTx, Store.Acquire) or they will wait on
// the held lock until the context ends. Profile reads are allowed inside a chat
// transaction (one-way chat tx -> profile read); profile writes are not.
// Provider/other domain locks are never held across chat sessions.
func (m *Manager) ReadTx(ctx context.Context, chatID string, fn func(tx storage.Tx) error) error {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	defer sess.Release()
	return sess.DB.Read(ctx, fn)
}

// AcquireExistingSessions acquires existing chat sessions in sorted id order
// (deadlock-free across concurrent owners) and returns them keyed by chat id.
// Missing chat data files (NotFound) are skipped.
func (m *Manager) AcquireExistingSessions(ctx context.Context, chatIDs []string) (map[string]*Session, error) {
	ids := make([]string, 0, len(chatIDs))
	seen := make(map[string]bool, len(chatIDs))
	for _, raw := range chatIDs {
		id := strings.TrimSpace(raw)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		ids = append(ids, id)
	}
	sort.Strings(ids)
	out := make(map[string]*Session, len(ids))
	releaseAll := func() {
		for _, sess := range out {
			sess.Release()
		}
	}
	for _, id := range ids {
		sess, err := AcquireExisting(ctx, m.store, id)
		if err != nil {
			if apperr.Is(err, apperr.CodeNotFound) {
				continue
			}
			releaseAll()
			return nil, err
		}
		out[id] = sess
	}
	return out, nil
}

// ReadExistingTx runs fn inside a read transaction on an existing chat data
// database without re-reading the profile chat registry. It exists for
// transaction-aware cross-owner guards that already hold the registry
// transaction on the profile DB (for example the provider connection delete
// guard). The chat session lock is acquired per chat as usual.
func (m *Manager) ReadExistingTx(ctx context.Context, chatID string, fn func(tx storage.Tx) error) error {
	sess, err := AcquireExisting(ctx, m.store, chatID)
	if err != nil {
		return err
	}
	defer sess.Release()
	return sess.DB.Read(ctx, fn)
}

// WriteTx runs fn inside a write transaction on an existing registered chat.
//
// Lock order/reentrance (X-6): the per-chat session lock is non-reentrant and
// blocking; callbacks must use tx-scoped owner helpers (SettingsValuesTx,
// ChatLoreEntriesTx, party.PromptRoster, extensions.ReadSnapshot, etc.) and
// never session-opening chat APIs (GetSettings, State, ReadTx, WriteTx,
// Store.Acquire). Profile reads are allowed inside a chat transaction (one-way
// chat tx -> profile read); profile writes are not. Provider/other domain locks
// are never held across chat sessions.
func (m *Manager) WriteTx(ctx context.Context, chatID string, fn func(tx storage.Tx) error) error {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	defer sess.Release()
	return sess.DB.Write(ctx, fn)
}

// newOpaqueChatID returns a fresh chat id that is a safe path segment.
func newOpaqueChatID() string {
	id := library.NewID()
	if err := validateChatID(id); err != nil {
		// library.NewID is 32 lowercase hex chars; this is unreachable, but
		// keep the owner explicit rather than returning an invalid id.
		return library.NewID()
	}
	return id
}
