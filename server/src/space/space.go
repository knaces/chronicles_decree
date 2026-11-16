// Package space owns one user's isolated data space: profile.db, chats,
// libraries, connections, secrets, and private universes.
package space

import (
	"context"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sort"
	"sync"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/lorebookmgr"
	"chronicles-decree/server/src/promptbook"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/secrets"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/universe"
	"chronicles-decree/server/src/user"
)

// Space is the full manager stack for one account.
type Space struct {
	ID    int64
	Dir   string
	Store *storage.Manager

	Universes   *universe.Manager
	APIs        *api.Manager
	Secrets     *secrets.Manager
	Promptbooks *promptbook.Manager
	Characters  *character.Manager
	Lorebooks   *lorebookmgr.Manager
	Chats       *chat.Manager
	Profile     *user.Manager

	Defaults  defaults.Defaults
	Client    *api.Client
	SharedDir string
}

// Manager lazily opens and caches user spaces.
type Manager struct {
	dataDir      string
	templateRoot string
	sharedDir    string
	defaults     defaults.Defaults
	client       *api.Client

	mu     sync.Mutex
	spaces map[int64]*Space
	closed bool
}

// NewManager creates a space manager.
func NewManager(dataDir, templateUniverseRoot string, appDefaults defaults.Defaults, client *api.Client) *Manager {
	return &Manager{
		dataDir: dataDir, templateRoot: templateUniverseRoot,
		sharedDir: filepath.Join(dataDir, "shared"),
		defaults:  appDefaults, client: client,
		spaces: map[int64]*Space{},
	}
}

// UserDir is the per-user data directory.
func (m *Manager) UserDir(userID int64) string {
	return filepath.Join(m.dataDir, "users", fmt.Sprintf("%d", userID))
}

// Get returns the user's space, opening it on first use.
func (m *Manager) Get(ctx context.Context, userID int64) (*Space, error) {
	if userID <= 0 {
		return nil, fmt.Errorf("space: invalid user id")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return nil, fmt.Errorf("space: manager closed")
	}
	if sp := m.spaces[userID]; sp != nil {
		return sp, nil
	}
	sp, err := m.open(ctx, userID)
	if err != nil {
		return nil, err
	}
	m.spaces[userID] = sp
	return sp, nil
}

func (m *Manager) open(ctx context.Context, userID int64) (*Space, error) {
	dir := m.UserDir(userID)
	if err := os.MkdirAll(filepath.Join(dir, "universes"), 0o755); err != nil {
		return nil, fmt.Errorf("space: create %s: %w", dir, err)
	}
	store, err := storage.Open(dir)
	if err != nil {
		return nil, err
	}
	fail := func(err error) (*Space, error) {
		_ = store.Close()
		return nil, err
	}

	universes := universe.NewOverlay(m.templateRoot, filepath.Join(dir, "universes"))
	if err := universes.Load(); err != nil {
		log.Printf("space %d: universe load warnings: %v", userID, err)
	}
	profile := user.New(store)
	secretsMgr, err := secrets.New(store, filepath.Join(dir, "secret.key"))
	if err != nil {
		return fail(err)
	}
	apis := api.New(store)
	apis.SecretChecker = secretsMgr
	secretsMgr.References = apis
	promptbooks := promptbook.New(store)
	characters := character.New(store)
	scrollEngine := scroll.New(store, universes, apis, profile, promptbooks, characters)
	lorebooks := lorebookmgr.New(store, universes)
	scrollEngine.SetLorebooks(lorebooks)
	chats := chat.New(store, universes, apis, scrollEngine)
	chats.SetDefaults(m.defaults.User)
	chats.SetReplyDeps(m.client, secretsMgr)
	chats.SetCharacterDeps(characters, profile)
	chats.SetLorebookDeps(lorebooks)
	if n, err := chats.RecoverInterruptedImages(ctx); err != nil {
		log.Printf("space %d: recover images: %v", userID, err)
	} else if n > 0 {
		log.Printf("space %d: marked %d interrupted images as failed", userID, n)
	}

	return &Space{
		ID: userID, Dir: dir, Store: store,
		Universes: universes, APIs: apis, Secrets: secretsMgr,
		Promptbooks: promptbooks, Characters: characters,
		Lorebooks: lorebooks, Chats: chats, Profile: profile,
		Defaults: m.defaults, Client: m.client, SharedDir: m.sharedDir,
	}, nil
}

// Delete closes and removes one user's space and data directory. The
// caller must already have validated account-level protections.
func (m *Manager) Delete(ctx context.Context, userID int64) error {
	if userID <= 0 {
		return fmt.Errorf("space: invalid user id")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return fmt.Errorf("space: manager closed")
	}
	if sp := m.spaces[userID]; sp != nil {
		sp.Chats.Close(ctx)
		if err := sp.Store.Close(); err != nil {
			return fmt.Errorf("space %d close: %w", userID, err)
		}
		delete(m.spaces, userID)
	}
	if err := os.RemoveAll(m.UserDir(userID)); err != nil {
		return fmt.Errorf("space %d delete: %w", userID, err)
	}
	return nil
}

// Close closes every open space.
func (m *Manager) Close(ctx context.Context) {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return
	}
	m.closed = true
	ids := make([]int64, 0, len(m.spaces))
	for id := range m.spaces {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	spaces := m.spaces
	m.spaces = map[int64]*Space{}
	m.mu.Unlock()

	for _, id := range ids {
		if sp := spaces[id]; sp != nil {
			sp.Chats.Close(ctx)
			if err := sp.Store.Close(); err != nil {
				log.Printf("space %d close: %v", id, err)
			}
		}
	}
}
