// Package chat owns chat-tier coordination: per-chat database handle
// lifecycle (lazy open, per-chat serialization, idle close, snapshot, delete)
// and post-commit change notifications. Chat tables themselves are written by
// chat managers that hold a Session from this store.
package chat

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// StoreOptions configures a chat store. IdleTTL <= 0 disables idle sweeps.
// Clock defaults to time.Now.
type StoreOptions struct {
	IdleTTL time.Duration
	Clock   func() time.Time
}

// Store owns the open chat database handles for one profile space. Handles
// open lazily through storage.Open, serialize per chat through an operation
// lock held across Acquire/Release, and close with a WAL checkpoint when idle
// or on Close/Delete.
type Store struct {
	dir   string
	opts  StoreOptions
	clock func() time.Time
	// onOpen, when set by the chat manager before first use, runs on every
	// newly opened handle under the per-chat operation lock, before any session
	// sees it. An error fails the open.
	onOpen func(ctx context.Context, chatID string, db *storage.DB) error

	mu       sync.Mutex
	entries  map[string]*entry
	closed   bool
	closeErr error
	// unreadable is why the last open of a chat found its file not to be read.
	unreadable map[string]string
}

type entry struct {
	chatID   string
	sem      chan struct{} // capacity 1: per-chat operation lock
	refs     int           // active sessions plus pinned waiters
	lastUsed time.Time
	db       *storage.DB
}

// Session is one acquired chat handle. DB is valid only until Release.
type Session struct {
	ChatID string
	DB     *storage.DB

	store *Store
	entry *entry
	once  sync.Once
}

var errStoreClosed = errors.New("chat: store is closed")

// NewStore builds a chat store rooted at dir. No database is opened until the
// first Acquire.
func NewStore(dir string, opts StoreOptions) *Store {
	clock := opts.Clock
	if clock == nil {
		clock = time.Now
	}
	return &Store{
		dir:        dir,
		opts:       opts,
		clock:      clock,
		entries:    make(map[string]*entry),
		unreadable: make(map[string]string),
	}
}

// Path returns dir/Chat_<chatID>.db after validating chatID as one safe path
// segment. Invalid ids return apperr.Validation.
func (s *Store) Path(chatID string) (string, error) {
	if err := validateChatID(chatID); err != nil {
		return "", err
	}
	return filepath.Join(s.dir, "Chat_"+chatID+".db"), nil
}

// Acquire pins the chat entry, waits for the per-chat operation lock (or ctx
// cancellation), lazily opens and migrates the chat database on first use, and
// returns a Session. Idle entries with no active refs are swept first.
//
// Lock order/reentrance: the per-chat operation lock is non-reentrant
// and blocking. Calling Acquire (or any session-opening chat API) for the same
// chat while holding a Session waits on the held lock and yields only the
// context error. Callbacks inside a chat transaction must use tx-scoped owner
// helpers (SettingsValuesTx, ChatLoreEntriesTx, party.PromptRoster,
// extensions.ReadSnapshot, etc.), never GetSettings, State, ReadTx, WriteTx, or
// Acquire. Profile reads are allowed inside a chat transaction (one-way chat tx
// -> profile read); profile writes are not. Provider/other domain locks are
// never held across a chat session.
func (s *Store) Acquire(ctx context.Context, chatID string) (*Session, error) {
	return s.acquire(ctx, chatID, false)
}

// AcquireExisting opens a session for chatID only when its chat database file
// already exists. It validates the chat id, serializes on the per-chat
// operation lock, and checks the data file inside the held lock so a
// concurrent lazy open, migration, snapshot, or delete cannot race the check;
// it never creates a chat database file. A missing file returns
// apperr.NotFound("chat data not found").
func (s *Store) AcquireExisting(ctx context.Context, chatID string) (*Session, error) {
	return s.acquire(ctx, chatID, true)
}

// AcquireExisting opens a session through store for a chat whose data file
// already exists without creating files. It is the shared acquire-existing
// helper for chat managers and party reuse.
func AcquireExisting(ctx context.Context, store *Store, chatID string) (*Session, error) {
	if store == nil {
		return nil, apperr.Internal(errors.New("chat: store is required"))
	}
	return store.AcquireExisting(ctx, chatID)
}

func (s *Store) acquire(ctx context.Context, chatID string, mustExist bool) (*Session, error) {
	path, err := s.Path(chatID)
	if err != nil {
		return nil, err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}

	for {
		now := s.clock()
		s.mu.Lock()
		if s.closed {
			s.mu.Unlock()
			return nil, errStoreClosed
		}
		if err := s.sweepLocked(now); err != nil {
			s.mu.Unlock()
			return nil, err
		}
		e := s.entries[chatID]
		if e == nil {
			e = &entry{chatID: chatID, sem: make(chan struct{}, 1), lastUsed: now}
			s.entries[chatID] = e
		}
		e.refs++
		s.mu.Unlock()

		if !waitSem(ctx, e) {
			s.releaseRef(e)
			return nil, ctx.Err()
		}

		// Holding the per-chat operation lock.
		s.mu.Lock()
		if s.closed {
			s.mu.Unlock()
			releaseSem(e)
			s.releaseRef(e)
			return nil, errStoreClosed
		}
		if s.entries[chatID] != e {
			// The entry was removed while waiting (delete); retry fresh.
			s.mu.Unlock()
			releaseSem(e)
			s.releaseRef(e)
			continue
		}
		db := e.db
		s.mu.Unlock()

		if db == nil {
			if mustExist {
				if err := ensureChatFileExists(chatID, path); err != nil {
					releaseSem(e)
					s.releaseRef(e)
					return nil, err
				}
			}
			opened, oerr := storage.Open(ctx, path, storage.Chat)
			if oerr != nil {
				releaseSem(e)
				s.releaseRef(e)
				if mustExist && errors.Is(oerr, os.ErrNotExist) {
					return nil, apperr.NotFound("chat data not found")
				}
				return nil, s.openFailed(chatID, oerr)
			}
			if s.onOpen != nil {
				if herr := s.onOpen(ctx, chatID, opened); herr != nil {
					_ = opened.Close()
					releaseSem(e)
					s.releaseRef(e)
					return nil, s.openFailed(chatID, herr)
				}
			}
			s.mu.Lock()
			if s.closed {
				s.mu.Unlock()
				_ = opened.Close()
				releaseSem(e)
				s.releaseRef(e)
				return nil, errStoreClosed
			}
			if s.entries[chatID] != e {
				s.mu.Unlock()
				_ = opened.Close()
				releaseSem(e)
				s.releaseRef(e)
				continue
			}
			delete(s.unreadable, chatID)
			if e.db == nil {
				e.db = opened
				db = opened
			} else {
				db = e.db
				s.mu.Unlock()
				_ = opened.Close()
				return &Session{ChatID: chatID, DB: db, store: s, entry: e}, nil
			}
			s.mu.Unlock()
		}
		return &Session{ChatID: chatID, DB: db, store: s, entry: e}, nil
	}
}

// ensureChatFileExists verifies path is an existing regular file while the
// caller holds the per-chat operation lock. Missing files return typed NotFound.
func ensureChatFileExists(chatID, path string) error {
	info, err := os.Lstat(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return apperr.NotFound("chat data not found")
		}
		return fmt.Errorf("chat: stat chat %q: %w", chatID, err)
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
		return fmt.Errorf("chat: chat %q is not a regular file", chatID)
	}
	return nil
}

// Release unlocks the per-chat operation lock and records activity. It is
// idempotent and safe to call after Store.Close.
func (sess *Session) Release() {
	if sess == nil || sess.store == nil || sess.entry == nil {
		return
	}
	sess.once.Do(func() {
		releaseSem(sess.entry)
		sess.store.releaseRef(sess.entry)
	})
}

// Snapshot writes a consistent snapshot of one chat database to destPath while
// serializing with active sessions. An open handle snapshots through
// DB.SnapshotTo; a closed or absent handle copies the regular source file and
// present -wal/-shm sidecars while holding the per-chat operation lock (pinning
// a per-chat entry like Delete so lazy open/migration cannot race the copy). A
// missing source returns nil and a non-regular source returns an error.
func (s *Store) Snapshot(ctx context.Context, chatID, srcPath, destPath string) error {
	if _, err := s.Path(chatID); err != nil {
		return err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return err
	}

	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		s.mu.Lock()
		if s.closed {
			s.mu.Unlock()
			return errStoreClosed
		}
		e := s.entries[chatID]
		if e == nil {
			e = &entry{chatID: chatID, sem: make(chan struct{}, 1), lastUsed: s.clock()}
			s.entries[chatID] = e
		}
		e.refs++
		s.mu.Unlock()

		if !waitSem(ctx, e) {
			s.releaseRef(e)
			return ctx.Err()
		}

		s.mu.Lock()
		if s.closed {
			s.mu.Unlock()
			releaseSem(e)
			s.releaseRef(e)
			return errStoreClosed
		}
		if s.entries[chatID] != e {
			s.mu.Unlock()
			releaseSem(e)
			s.releaseRef(e)
			continue
		}
		db := e.db
		s.mu.Unlock()

		var err error
		if db != nil {
			err = db.SnapshotTo(ctx, destPath)
		} else {
			err = storage.CopyClosedDB(ctx, srcPath, destPath)
		}
		releaseSem(e)
		s.releaseRef(e)
		if err != nil {
			return fmt.Errorf("chat: snapshot chat %q: %w", chatID, err)
		}
		return nil
	}
}

// QuickCheck checks one chat database. An open handle is only pinned against
// the idle close, so the chat stays usable meanwhile; a closed file is checked
// under the per-chat operation lock so an open or delete cannot race it.
func (s *Store) QuickCheck(ctx context.Context, chatID string) ([]string, error) {
	path, err := s.Path(chatID)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil, errStoreClosed
	}
	e := s.entries[chatID]
	if e == nil {
		e = &entry{chatID: chatID, sem: make(chan struct{}, 1), lastUsed: s.clock()}
		s.entries[chatID] = e
	}
	e.refs++
	s.mu.Unlock()
	defer s.releaseRef(e)
	if !waitSem(ctx, e) {
		return nil, ctx.Err()
	}
	s.mu.Lock()
	db := e.db
	s.mu.Unlock()
	if db != nil {
		releaseSem(e)
		return db.QuickCheck(ctx)
	}
	defer releaseSem(e)
	return storage.QuickCheckFile(ctx, path)
}

// Delete waits for the per-chat operation lock, closes and removes the open
// handle, and removes Chat_<id>.db plus its -wal/-shm sidecars. It is
// idempotent when the files are absent.
func (s *Store) Delete(ctx context.Context, chatID string) error {
	path, err := s.Path(chatID)
	if err != nil {
		return err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return err
	}

	for {
		s.mu.Lock()
		if s.closed {
			s.mu.Unlock()
			if err := ctx.Err(); err != nil {
				return err
			}
			if err := removeChatFiles(path); err != nil {
				return fmt.Errorf("chat: delete chat %q: %w", chatID, err)
			}
			return nil
		}
		e := s.entries[chatID]
		if e == nil {
			e = &entry{chatID: chatID, sem: make(chan struct{}, 1), lastUsed: s.clock()}
			s.entries[chatID] = e
		}
		e.refs++
		s.mu.Unlock()

		if !waitSem(ctx, e) {
			s.releaseRef(e)
			return ctx.Err()
		}

		// Holding the per-chat operation lock.
		s.mu.Lock()
		if s.closed {
			s.mu.Unlock()
			releaseSem(e)
			s.releaseRef(e)
			continue
		}
		if s.entries[chatID] != e {
			s.mu.Unlock()
			releaseSem(e)
			s.releaseRef(e)
			continue
		}
		db := e.db
		e.db = nil
		s.mu.Unlock()

		var errs []error
		if db != nil {
			if err := db.Close(); err != nil {
				errs = append(errs, fmt.Errorf("chat: close chat %q: %w", chatID, err))
			}
		}
		if err := removeChatFiles(path); err != nil {
			errs = append(errs, fmt.Errorf("chat: delete chat %q: %w", chatID, err))
		}

		// Remove the entry only after file removal so waiters pinned on e
		// retry against a fresh handle rather than the deleted files.
		s.mu.Lock()
		if s.entries[chatID] == e {
			delete(s.entries, chatID)
		}
		delete(s.unreadable, chatID)
		s.mu.Unlock()
		releaseSem(e)
		s.releaseRef(e)
		return errors.Join(errs...)
	}
}

// Close closes every open chat handle. It is idempotent; future Acquire calls
// fail with the store-closed error.
func (s *Store) Close() error {
	s.mu.Lock()
	if s.closed {
		err := s.closeErr
		s.mu.Unlock()
		return err
	}
	s.closed = true
	entries := s.entries
	s.entries = make(map[string]*entry)
	s.mu.Unlock()

	var errs []error
	for id, e := range entries {
		s.mu.Lock()
		db := e.db
		e.db = nil
		s.mu.Unlock()
		if db != nil {
			if err := db.Close(); err != nil {
				errs = append(errs, fmt.Errorf("chat: close chat %q: %w", id, err))
			}
		}
	}
	err := errors.Join(errs...)
	s.mu.Lock()
	s.closeErr = err
	s.mu.Unlock()
	return err
}

// sweepLocked closes entries with no active refs idle for at least IdleTTL and
// removes them from the map. The caller holds s.mu.
func (s *Store) sweepLocked(now time.Time) error {
	if s.opts.IdleTTL <= 0 {
		return nil
	}
	var errs []error
	for id, e := range s.entries {
		if e.refs > 0 {
			continue
		}
		if now.Sub(e.lastUsed) < s.opts.IdleTTL {
			continue
		}
		delete(s.entries, id)
		if e.db != nil {
			db := e.db
			e.db = nil
			if err := db.Close(); err != nil {
				errs = append(errs, fmt.Errorf("chat: close idle chat %q: %w", id, err))
			}
		}
	}
	return errors.Join(errs...)
}

// releaseRef drops one pin and records activity. Empty placeholder entries are
// removed so failed opens and cancelled deletes do not linger.
func (s *Store) releaseRef(e *entry) {
	s.mu.Lock()
	if e.refs > 0 {
		e.refs--
	}
	e.lastUsed = s.clock()
	if e.refs == 0 && e.db == nil && s.entries[e.chatID] == e {
		delete(s.entries, e.chatID)
	}
	s.mu.Unlock()
}

func waitSem(ctx context.Context, e *entry) bool {
	select {
	case e.sem <- struct{}{}:
		return true
	case <-ctx.Done():
		return false
	}
}

func releaseSem(e *entry) {
	<-e.sem
}

func validateChatID(id string) error {
	const detail = "chat id must be a safe path segment"
	if id == "" || id == "." || id == ".." {
		return apperr.Validation("invalid chat id", detail)
	}
	if strings.HasPrefix(id, ".") || strings.HasSuffix(id, ".") {
		return apperr.Validation("invalid chat id", detail)
	}
	for _, r := range id {
		switch {
		case r >= 'a' && r <= 'z':
		case r >= 'A' && r <= 'Z':
		case r >= '0' && r <= '9':
		case r == '-' || r == '_' || r == '.':
		default:
			return apperr.Validation("invalid chat id", detail)
		}
	}
	return nil
}

func removeChatFiles(path string) error {
	var errs []error
	for _, p := range []string{path, path + "-wal", path + "-shm"} {
		if err := os.Remove(p); err != nil && !errors.Is(err, os.ErrNotExist) {
			errs = append(errs, fmt.Errorf("chat: remove %q: %w", p, err))
		}
	}
	return errors.Join(errs...)
}
