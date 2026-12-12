// Package space owns one user's isolated data space: profile.db, chats,
// libraries, connections, secrets, and private universes.
package space

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/compressor"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/lorebookmgr"
	"chronicles-decree/server/src/notify"
	"chronicles-decree/server/src/promptbook"
	"chronicles-decree/server/src/promptscope"
	"chronicles-decree/server/src/quickreplies"
	"chronicles-decree/server/src/refs"
	"chronicles-decree/server/src/regex"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/secrets"
	"chronicles-decree/server/src/seed"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/uistate"
	"chronicles-decree/server/src/universe"
	"chronicles-decree/server/src/user"
)

// Space is the full manager stack for one account.
type Space struct {
	ID    int64
	Dir   string
	Store *storage.Manager

	Universes    *universe.Manager
	APIs         *api.Manager
	Secrets      *secrets.Manager
	Promptbooks  *promptbook.Manager
	Characters   *character.Manager
	Lorebooks    *lorebookmgr.Manager
	QuickReplies *quickreplies.Manager
	// UIState owns per-UI state documents (ui_state in profile.db).
	UIState    *uistate.Manager
	Chats      *chat.Manager
	Profile    *user.Manager
	Compressor *compressor.Service
	// Seeds owns the shipped numeric/operational seed catalog for this
	// profile (profile_seed provenance + user.config values).
	Seeds *seed.Service

	Defaults  defaults.Defaults
	Client    *api.Client
	SharedDir string
	// ProfileSharedDir is the per-profile drop area (same file rules,
	// isolated from other accounts).
	ProfileSharedDir string
	// Reset clears profile-owned content; wired by the manager so the
	// handler layer stays free of seeding/lifecycle details.
	Reset func(context.Context, bool) (ResetReport, error)
	// ApplyPromptDefaults re-applies a prompt snapshot to the live engines
	// after a reset (scroll + chat defaults).
	ApplyPromptDefaults func(defaults.User)

	useMu    sync.Mutex
	busy     int
	lastUsed time.Time
	closing  bool
}

// ResetReport summarizes a profile reset.
type ResetReport struct {
	Chats              int  `json:"chats"`
	ConnectionsCleared bool `json:"connections_cleared"`
}

// BeginUse marks one in-flight request. It returns false when the space is
// being closed; the caller should fetch a fresh one.
func (sp *Space) BeginUse() bool {
	sp.useMu.Lock()
	defer sp.useMu.Unlock()
	if sp.closing {
		return false
	}
	sp.busy++
	sp.lastUsed = time.Now()
	return true
}

// EndUse releases one in-flight request.
func (sp *Space) EndUse() {
	sp.useMu.Lock()
	defer sp.useMu.Unlock()
	if sp.busy > 0 {
		sp.busy--
	}
	sp.lastUsed = time.Now()
}

// idleFor reports how long the space has been unused.
func (sp *Space) idleFor(now time.Time) time.Duration {
	sp.useMu.Lock()
	defer sp.useMu.Unlock()
	return now.Sub(sp.lastUsed)
}

// CloseIfIdle reserves the space for closing when no request is active and
// the idle window has elapsed.
func (sp *Space) CloseIfIdle(ttl time.Duration) bool {
	sp.useMu.Lock()
	defer sp.useMu.Unlock()
	if sp.closing || sp.busy > 0 || time.Since(sp.lastUsed) < ttl {
		return false
	}
	sp.closing = true
	return true
}

// ReserveDelete reserves the space for removal when no request is active. It
// is the delete counterpart of CloseIfIdle: closing the database handles under
// a live request can leave a half-removed profile on Windows.
func (sp *Space) ReserveDelete() bool {
	sp.useMu.Lock()
	defer sp.useMu.Unlock()
	if sp.closing || sp.busy > 0 {
		return false
	}
	sp.closing = true
	return true
}

// Manager lazily opens and caches user spaces.
type Manager struct {
	dataDir       string
	templateRoot  string
	characterRoot string
	sharedDir     string
	defaults      defaults.Defaults
	client        *api.Client

	mu      sync.Mutex
	spaces  map[int64]*Space
	closed  bool
	idleTTL time.Duration
	stop    chan struct{}
	done    chan struct{}
}

// NewManager creates a space manager.
func NewManager(dataDir, templateUniverseRoot, templateCharacterRoot string, appDefaults defaults.Defaults, client *api.Client) *Manager {
	idleMinutes := appDefaults.App.Spaces.IdleMinutes
	if idleMinutes <= 0 {
		idleMinutes = 0 // <=0 keeps the reaper off (tests/embedded callers)
	}
	m := &Manager{
		dataDir: dataDir, templateRoot: templateUniverseRoot,
		characterRoot: templateCharacterRoot,
		sharedDir:     filepath.Join(dataDir, "shared"),
		defaults:      appDefaults, client: client,
		spaces:  map[int64]*Space{},
		idleTTL: time.Duration(idleMinutes) * time.Minute,
		stop:    make(chan struct{}),
		done:    make(chan struct{}),
	}
	go m.reapLoop()
	return m
}

// SetIdleTTL overrides the inactive-profile window (0 disables the reaper).
func (m *Manager) SetIdleTTL(ttl time.Duration) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.idleTTL = ttl
}

// ReapNow runs one idle-space sweep immediately (tests and manual upkeep).
func (m *Manager) ReapNow() {
	m.reap()
}

func (m *Manager) reapLoop() {
	defer close(m.done)
	for {
		m.mu.Lock()
		ttl := m.idleTTL
		m.mu.Unlock()
		if ttl <= 0 {
			select {
			case <-m.stop:
				return
			case <-time.After(time.Minute):
				continue
			}
		}
		interval := ttl / 2
		if interval < 5*time.Second {
			interval = 5 * time.Second
		}
		if interval > time.Minute {
			interval = time.Minute
		}
		select {
		case <-m.stop:
			return
		case <-time.After(interval):
			m.reap()
		}
	}
}

// reap closes profiles idle beyond the configured window. It skips profiles
// with an in-flight request or queued/running background jobs.
func (m *Manager) reap() {
	m.mu.Lock()
	ttl := m.idleTTL
	m.mu.Unlock()
	if ttl <= 0 {
		return
	}
	now := time.Now()
	type victim struct {
		id int64
		sp *Space
	}
	var victims []victim
	m.mu.Lock()
	for id, sp := range m.spaces {
		if sp.idleFor(now) < ttl {
			continue
		}
		if sp.Chats != nil && sp.Chats.HasActiveJobs() {
			continue
		}
		if !sp.CloseIfIdle(ttl) {
			continue
		}
		victims = append(victims, victim{id: id, sp: sp})
		delete(m.spaces, id)
	}
	m.mu.Unlock()
	for _, v := range victims {
		log.Printf("space %d: idle close", v.id)
		m.closeSpace(context.Background(), v.sp)
	}
}

// closeSpace stops per-profile background work and closes its database
// handles (checkpointing WALs first).
func (m *Manager) closeSpace(ctx context.Context, sp *Space) {
	if sp.Compressor != nil {
		sp.Compressor.Close()
	}
	if sp.Chats != nil {
		sp.Chats.Close(ctx)
	}
	if err := sp.Store.Close(); err != nil {
		log.Printf("space %d close: %v", sp.ID, err)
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
	store, err := storage.OpenWithOptions(dir, storage.Options{
		Synchronous:   m.defaults.App.SQLite.Synchronous,
		BusyTimeoutMS: m.defaults.App.SQLite.BusyTimeoutMS,
		CacheSizeKiB:  m.defaults.App.SQLite.CacheSizeKiB,
		TempStore:     m.defaults.App.SQLite.TempStore,
		MmapSizeMB:    m.defaults.App.SQLite.MmapSizeMB,
	})
	if err != nil {
		return nil, err
	}
	fail := func(err error) (*Space, error) {
		_ = store.Close()
		return nil, err
	}

	universes := universe.New(store, m.templateRoot)
	// One change bus per space: managers publish after a committed write and
	// the scroll engine subscribes, so no route handler has to remember which
	// caches to invalidate.
	bus := notify.New()
	universes.SetNotifier(bus.Publish)
	profile := user.New(store)
	profile.SetNotifier(bus.Publish)
	secretsMgr, err := secrets.New(store, filepath.Join(dir, "secret.key"))
	if err != nil {
		return fail(err)
	}
	apis := api.New(store)
	apis.SecretChecker = secretsMgr
	apis.SetNotifier(bus.Publish)
	secretsMgr.References = apis
	promptbooks := promptbook.New(store)
	promptbooks.SetNotifier(bus.Publish)
	if err := promptbooks.MigrateLegacyNames(ctx); err != nil {
		log.Printf("space %d: promptbook name migration: %v", userID, err)
	}
	m.seedProfilePresets(ctx, userID, profile, promptbooks)
	seeds := seed.New(m.defaults, store, profile)
	if err := seeds.MigrateLegacySnapshot(ctx); err != nil {
		log.Printf("space %d: legacy prompt snapshot: %v", userID, err)
	}
	if err := seeds.ApplyMissing(ctx); err != nil {
		log.Printf("space %d: profile seeds: %v", userID, err)
	}
	m.migrateLegacyCompressionProfile(ctx, userID, profile)
	m.materializeConnectionScroll(ctx, userID, profile, apis)
	profileUser := m.profileUserConfig(ctx, profile)
	if record, err := profile.Get(ctx); err != nil {
		log.Printf("space %d: profile read: %v", userID, err)
	} else if record.Config["universe_folders_migrated"] != true {
		if count, err := universes.MigrateFolders(ctx, filepath.Join(dir, "universes")); err != nil {
			log.Printf("space %d: universe folder migration: %v", userID, err)
		} else {
			if count > 0 {
				log.Printf("space %d: migrated %d universe folder(s)", userID, count)
			}
			if record.Config == nil {
				record.Config = map[string]any{}
			}
			record.Config["universe_folders_migrated"] = true
			if _, err := profile.Update(ctx, record); err != nil {
				log.Printf("space %d: universe migration marker: %v", userID, err)
			}
		}
	}
	characters := character.New(store)
	characters.SetNotifier(bus.Publish)
	characters.SetTemplateRoot(m.characterRoot)
	if record, err := profile.Get(ctx); err != nil {
		log.Printf("space %d: profile read: %v", userID, err)
	} else if record.Config["media_index_migrated"] != true {
		universesMoved, uErr := universes.MigrateImages(ctx)
		charactersMoved, cErr := characters.MigrateImages(ctx)
		if uErr != nil || cErr != nil {
			log.Printf("space %d: media migration: universes=%d (%v) characters=%d (%v)",
				userID, universesMoved, uErr, charactersMoved, cErr)
		} else {
			if universesMoved+charactersMoved > 0 {
				log.Printf("space %d: migrated %d image gallery(ies) into the media index",
					userID, universesMoved+charactersMoved)
			}
			if record.Config == nil {
				record.Config = map[string]any{}
			}
			record.Config["media_index_migrated"] = true
			if _, err := profile.Update(ctx, record); err != nil {
				log.Printf("space %d: media migration marker: %v", userID, err)
			}
		}
	}
	// Character templates are no longer imported on every open: the starter
	// picker/reload path owns that explicit selection.
	replies := quickreplies.New(store)
	uiState := uistate.New(store)
	scrollEngine := scroll.New(store, universes, apis, profile, promptbooks, characters)
	scrollEngine.Subscribe(bus)
	scrollEngine.SetDefaults(profileUser)
	scrollEngine.SetConnectionDefaults(m.defaults.Connection.Scroll)
	scrollEngine.SetSecrets(secretsMgr)
	lorebooks := lorebookmgr.New(store, universes)
	lorebooks.SetNotifier(bus.Publish)
	if err := lorebooks.MigrateLegacyNames(ctx); err != nil {
		log.Printf("space %d: lorebook book name migration: %v", userID, err)
	}
	scrollEngine.SetLorebooks(lorebooks)
	chats := chat.New(store, universes, apis, scrollEngine)
	chats.SetDefaults(profileUser)
	chats.SetReplyDeps(m.client, secretsMgr)
	chats.SetCharacterDeps(characters, profile)
	chats.SetLorebookDeps(lorebooks)
	// Image connections snapshot the profile image layer; a connection never
	// resolves defaults/defines itself after this pass.
	apis.SetImageDefaults(func(ctx context.Context) api.ImageDefaults {
		return imageConnectionDefaults(chats.ProfileImageDefaults(ctx))
	})
	m.materializeConnectionImageDefaults(ctx, userID, profile, apis)
	// Server-side compression runs per profile: settings are re-read before
	// every scan so changes apply without restarting the space.
	compressionBase := compressor.ConfigFromDefaults(m.defaults.App.Compression)
	compressorSvc := compressor.New(store, func(ctx context.Context) compressor.Config {
		if profile == nil {
			return compressionBase
		}
		p, err := profile.Get(ctx)
		if err != nil {
			return compressionBase
		}
		cfg := compressor.ConfigFromProfile(p.Config, compressionBase)
		return cfg
	}, log.Printf)
	compressorSvc.Start()
	chats.SetCompressor(compressorSvc.Enqueue)
	chats.SetCompressorCancel(compressorSvc.CancelTurn)
	compressorSvc.SetLeaseChecker(chats.IsEditing)
	lorebooks.SetCompressor(compressorSvc)
	if n, err := chats.RecoverInterruptedImages(ctx); err != nil {
		log.Printf("space %d: recover images: %v", userID, err)
	} else if n > 0 {
		log.Printf("space %d: marked %d interrupted images as failed", userID, n)
	}

	sp := &Space{
		ID: userID, Dir: dir, Store: store,
		Universes: universes, APIs: apis, Secrets: secretsMgr,
		Promptbooks: promptbooks, Characters: characters,
		Lorebooks: lorebooks, Chats: chats, Profile: profile,
		QuickReplies: replies,
		UIState:      uiState,
		Compressor:   compressorSvc,
		Seeds:        seeds,
		Defaults: defaults.Defaults{
			App: m.defaults.App, User: profileUser, Sources: m.defaults.Sources,
		},
		Client: m.client, SharedDir: m.sharedDir,
		ProfileSharedDir: filepath.Join(dir, "shared"),
		lastUsed:         time.Now(),
	}
	sp.Reset = func(ctx context.Context, clearConnections bool) (ResetReport, error) {
		return m.resetSpace(ctx, sp, clearConnections)
	}
	sp.ApplyPromptDefaults = func(userDefaults defaults.User) {
		scrollEngine.SetDefaults(userDefaults)
		chats.SetDefaults(userDefaults)
	}
	return sp, nil
}

// resetSpace clears profile-owned content and re-seeds shipped prompts. It
// keeps the API/connection/secret tables unless the caller explicitly asks to
// clear them, and preserves non-content UI preferences.
func (m *Manager) resetSpace(ctx context.Context, sp *Space, clearConnections bool) (ResetReport, error) {
	report := ResetReport{ConnectionsCleared: clearConnections}
	ids, err := sp.Store.ChatIDs(ctx)
	if err != nil {
		return report, err
	}
	for _, id := range ids {
		if err := sp.Chats.DeleteSession(ctx, id); err != nil {
			return report, err
		}
		report.Chats++
	}
	if err := sp.Store.ResetProfileContent(ctx, clearConnections); err != nil {
		return report, err
	}
	for _, name := range []string{"universes", "characters", "images", "media"} {
		if err := os.RemoveAll(filepath.Join(sp.Dir, name)); err != nil {
			return report, err
		}
	}
	if err := os.MkdirAll(filepath.Join(sp.Dir, "universes"), 0o755); err != nil {
		return report, err
	}

	profile, err := sp.Profile.Get(ctx)
	if err != nil {
		return report, err
	}
	kept := map[string]any{}
	for _, key := range []string{"ui", "layout", "history", "debug", "connection_image_materialized", "connection_scroll_materialized"} {
		if value, ok := profile.Config[key]; ok {
			kept[key] = value
		}
	}
	profile.Config = kept
	if _, err := sp.Profile.Update(ctx, profile); err != nil {
		return report, err
	}
	m.seedProfilePresets(ctx, sp.ID, sp.Profile, sp.Promptbooks)
	if sp.Seeds != nil {
		// Reset keeps ui/layout/history/debug plus the one-time connection
		// image marker; ApplyMissing fills the cleared domains without
		// overwriting the kept preference values.
		if err := sp.Seeds.ApplyMissing(ctx); err != nil {
			log.Printf("space %d: reseed profile values: %v", sp.ID, err)
		}
	}
	userDefaults := m.profileUserConfig(ctx, sp.Profile)
	sp.Defaults.User = userDefaults
	if sp.ApplyPromptDefaults != nil {
		sp.ApplyPromptDefaults(userDefaults)
	}
	// Folders were cleared; the starter picker stays pending (no
	// defaults_imported marker) while the prompt seeds stay applied.
	marker, err := sp.Profile.Get(ctx)
	if err != nil {
		return report, err
	}
	if marker.Config == nil {
		marker.Config = map[string]any{}
	}
	marker.Config["universe_folders_migrated"] = true
	marker.Config["media_index_migrated"] = true
	if _, err := sp.Profile.Update(ctx, marker); err != nil {
		return report, err
	}
	return report, nil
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
		if !sp.ReserveDelete() {
			return fmt.Errorf("space %d: %w", userID, apperr.ErrBusy)
		}
		delete(m.spaces, userID)
		if sp.Compressor != nil {
			sp.Compressor.Close()
		}
		sp.Chats.Close(ctx)
		if err := sp.Store.Close(); err != nil {
			return fmt.Errorf("space %d close: %w", userID, err)
		}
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
	spaces := m.spaces
	m.spaces = map[int64]*Space{}
	ids := make([]int64, 0, len(spaces))
	for id := range spaces {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	m.mu.Unlock()

	close(m.stop)
	<-m.done
	for _, id := range ids {
		if sp := spaces[id]; sp != nil {
			m.closeSpace(ctx, sp)
		}
	}
}

// seedProfilePresets installs the shipped regex and promptbook presets once.
// Prompt text is a user.config seed (seed.Service), not a snapshot table.
func (m *Manager) seedProfilePresets(ctx context.Context, userID int64, profile *user.Manager, promptbooks *promptbook.Manager) {
	p, err := profile.Get(ctx)
	if err != nil {
		return
	}
	if p.Config == nil {
		p.Config = map[string]any{}
	}
	changed := false
	if _, ok := p.Config["regex"]; !ok && m.defaults.User.Regex.Len() > 0 {
		p.Config["regex"] = m.defaults.User.Regex
		changed = true
	}
	// One-time shipped-rule seeding: add a default rule (for example the
	// <preplan> summary rule) that an older profile never saw. The marker
	// makes a later deletion permanent.
	if p.Config["defaults_regex_seeded"] != true && m.defaults.User.Regex.Len() > 0 {
		current := regex.RuleSet{}
		if raw, ok := p.Config["regex"]; ok && raw != nil {
			if b, err := json.Marshal(raw); err == nil {
				_ = json.Unmarshal(b, &current)
			}
		}
		if merged, added := regex.MergeMissing(current, m.defaults.User.Regex); added {
			p.Config["regex"] = merged
		}
		p.Config["defaults_regex_seeded"] = true
		changed = true
	}
	names := promptbook.PresetNames(p.Config)
	_, namesPresent := p.Config[promptbook.PresetNamesKey]
	namesDirty := false
	namesOK := true
	recordName := func(display, canonical string) {
		if strings.TrimSpace(display) == "" || strings.TrimSpace(canonical) == "" {
			return
		}
		// First mapping wins: a re-created same-display entry is not the
		// shipped preset, and a deleted preset keeps no mapping.
		if _, ok := names[display]; ok {
			return
		}
		names[display] = canonical
		namesDirty = true
	}
	// Backfill once from the current table for profiles seeded before the
	// canonical-name map existed. A deleted preset has no entry, so it stays
	// unmapped and a later same-display user entry is never treated as shipped.
	if !namesPresent {
		namesDirty = true
		for _, preset := range m.defaults.User.Promptbook {
			if strings.TrimSpace(preset.Name) == "" {
				continue
			}
			existing, findErr := promptbooks.Find(ctx, preset.Name)
			switch {
			case findErr == nil:
				recordName(preset.Name, existing.Name)
			case errors.Is(findErr, storage.ErrNotFound):
				// Deleted preset: no mapping.
			default:
				log.Printf("space %d: find promptbook preset %q: %v", userID, preset.Name, findErr)
				namesOK = false
			}
			if !namesOK {
				break
			}
		}
	}
	seedPromptbook := func(presets []defaults.PromptbookPreset, onlyMissing bool) ([]string, bool) {
		var defaultRefs []string
		for _, preset := range presets {
			if strings.TrimSpace(preset.Name) == "" || strings.TrimSpace(preset.Text) == "" {
				continue
			}
			var name string
			if onlyMissing {
				existing, findErr := promptbooks.Find(ctx, preset.Name)
				switch {
				case findErr == nil:
					// Existing profiles keep their entry shape (including
					// placement/scope); only the default reference is backfilled.
					name = existing.Name
					recordName(preset.Name, name)
					if preset.DefaultRef {
						defaultRefs = append(defaultRefs, name)
					}
					continue
				case !errors.Is(findErr, storage.ErrNotFound):
					log.Printf("space %d: find promptbook %q: %v", userID, preset.Name, findErr)
					return nil, false
				}
			}
			entry, err := promptbooks.Upsert(ctx, promptbook.Entry{
				Name: preset.Name, Note: preset.Note, Text: preset.Text,
				Placement: preset.Placement, Scope: promptscope.FromStrings(preset.Scope),
				CreatedBy: preset.CreatedBy, Version: preset.Version,
			})
			if err != nil {
				log.Printf("space %d: seed promptbook %q: %v", userID, preset.Name, err)
				return nil, false
			}
			name = entry.Name
			recordName(preset.Name, name)
			if preset.DefaultRef {
				defaultRefs = append(defaultRefs, name)
			}
		}
		return defaultRefs, true
	}
	if p.Config["defaults_seeded"] != true && len(m.defaults.User.Promptbook) > 0 {
		if defaultRefs, ok := seedPromptbook(m.defaults.User.Promptbook, false); ok {
			p.Config["defaults_seeded"] = true
			p.Config["defaults_promptbook_refs_seeded"] = true
			addPromptbookRefs(p.Config, defaultRefs)
			namesDirty = true
			changed = true
		} else {
			namesOK = false
		}
	}
	// Profiles that already consumed the original promptbook seed still get
	// shipped default-attached entries once. Do not rewrite an existing entry:
	// the user may have edited it and a new placement/scope applies to new
	// profiles only.
	if p.Config["defaults_promptbook_refs_seeded"] != true {
		var defaultsOnly []defaults.PromptbookPreset
		for _, preset := range m.defaults.User.Promptbook {
			if preset.DefaultRef {
				defaultsOnly = append(defaultsOnly, preset)
			}
		}
		if defaultRefs, ok := seedPromptbook(defaultsOnly, true); ok {
			p.Config["defaults_promptbook_refs_seeded"] = true
			addPromptbookRefs(p.Config, defaultRefs)
			changed = true
		} else {
			namesOK = false
		}
	}
	if namesDirty && namesOK {
		p.Config[promptbook.PresetNamesKey] = names
		changed = true
	}
	if !changed {
		return
	}
	if strings.TrimSpace(p.Name) == "" {
		p.Name = "User"
	}
	if _, err := profile.Update(ctx, p); err != nil {
		log.Printf("space %d: seed profile presets: %v", userID, err)
	}
}

// addPromptbookRefs merges shipped default entries into the profile's
// promptbook reference list without duplicating names.
func addPromptbookRefs(config map[string]any, add []string) {
	if len(add) == 0 {
		return
	}
	var existing []string
	switch v := config["promptbook"].(type) {
	case []string:
		existing = v
	case []any:
		for _, item := range v {
			if name, ok := item.(string); ok {
				existing = append(existing, name)
			}
		}
	}
	config["promptbook"] = refs.Merge(existing, add)
}

// imageConnectionDefaults maps the resolved profile image layer onto the api
// seeding shape. It intentionally carries no connection customization.
func imageConnectionDefaults(s chat.ImageSettings) api.ImageDefaults {
	return api.ImageDefaults{
		TextgenPre:        s.TextgenPre,
		TextgenPost:       s.TextgenPost,
		FocusInstructions: s.FocusInstructions,
		Prompt:            s.Prompt,
		Negative:          s.Negative,
		Width:             s.Width,
		Height:            s.Height,
		Steps:             s.Steps,
		CFG:               s.CFG,
	}
}

// migrateLegacyCompressionProfile moves the removed
// scroll.budget.compression value onto user.config.compressor.profile. The
// legacy key was the active owner, so it wins over a profile the seed pass had
// just filled in; it is deleted in the same write.
func (m *Manager) migrateLegacyCompressionProfile(ctx context.Context, userID int64, profile *user.Manager) {
	if profile == nil {
		return
	}
	record, err := profile.Get(ctx)
	if err != nil {
		log.Printf("space %d: compression profile migration: %v", userID, err)
		return
	}
	scroll, ok := record.Config["scroll"].(map[string]any)
	if !ok {
		return
	}
	budget, ok := scroll["budget"].(map[string]any)
	if !ok {
		return
	}
	raw, exists := budget["compression"]
	if !exists {
		return
	}
	delete(budget, "compression")
	record.Config["scroll"] = scroll
	if level, ok := raw.(string); ok {
		if mapped, valid := compressor.ProfileFromLegacyLevel(level); valid {
			compressorConfig, _ := record.Config["compressor"].(map[string]any)
			if compressorConfig == nil {
				compressorConfig = map[string]any{}
			}
			compressorConfig["profile"] = mapped
			record.Config["compressor"] = compressorConfig
		}
	}
	if _, err := profile.Update(ctx, record); err != nil {
		log.Printf("space %d: compression profile migration: %v", userID, err)
	}
}

// materializeConnectionScroll performs the one-time move from the legacy
// profile budget/cache to connection ownership. It rebuilds the profile lore
// shape, copies the legacy connection fields into every chat-capable connection
// with no config.scroll, deletes the legacy keys, and keeps the marker on reset
// so a later open never re-runs the copy.
func (m *Manager) materializeConnectionScroll(ctx context.Context, userID int64, profile *user.Manager, apis *api.Manager) {
	if profile == nil || apis == nil {
		return
	}
	record, err := profile.Get(ctx)
	if err != nil {
		log.Printf("space %d: connection scroll migration: %v", userID, err)
		return
	}
	if record.Config["connection_scroll_materialized"] == true {
		return
	}
	if record.Config == nil {
		record.Config = map[string]any{}
	}
	scroll, _ := record.Config["scroll"].(map[string]any)
	if scroll == nil {
		scroll = map[string]any{}
	}
	legacyLore, _ := scroll["lore"].(map[string]any)
	budgetRaw, hasBudget := scroll["budget"].(map[string]any)
	cacheRaw, hasCache := scroll["cache"].(map[string]any)

	lore := m.migrationLore(legacyLore, budgetRaw, hasBudget)

	budget := defaults.ConnectionBudget{}
	cache := m.defaults.Connection.Scroll.Cache
	if hasBudget {
		var legacy defaults.Budget
		decodeDomain(budgetRaw, &legacy)
		budget = defaults.ConnectionBudget{
			Mode: legacy.Mode, Preset: legacy.Preset,
			RebuildTurns:      legacy.RebuildTurns,
			CurrentTurnTokens: legacy.CurrentTurnTokens, CurrentTurnPercent: legacy.CurrentTurnPercent,
			RecentRounds: legacy.RecentRounds, Shares: legacy.Shares,
			RampMin: legacy.RampMin, RampMax: legacy.RampMax,
		}
	} else {
		budget = m.defaults.Connection.Scroll.Budget
	}
	if hasCache {
		decodeDomain(cacheRaw, &cache)
	}
	if hasBudget || hasCache {
		if changed, err := apis.MaterializeScrollDefaults(ctx, budget, cache); err != nil {
			log.Printf("space %d: materialize connection scroll: %v", userID, err)
		} else if changed > 0 {
			log.Printf("space %d: materialized scroll defaults on %d connection(s)", userID, changed)
		}
	}

	next := map[string]any{"lore": loreMap(lore)}
	for _, key := range []string{"turn_grouping", "party_turn_grouping"} {
		if value, ok := scroll[key]; ok {
			next[key] = value
		}
	}
	record.Config["scroll"] = next
	delete(scroll, "budget")
	delete(scroll, "cache")
	record.Config["connection_scroll_materialized"] = true
	if strings.TrimSpace(record.Name) == "" {
		record.Name = "User"
	}
	if _, err := profile.Update(ctx, record); err != nil {
		log.Printf("space %d: connection scroll migration: %v", userID, err)
	}
}

// migrationLore rebuilds the profile lore shape from the legacy budget lore
// leaves. Pre-budget profiles fall back to scroll.lore.max_* and then to the
// shipped user.scroll.lore block.
func (m *Manager) migrationLore(legacyLore map[string]any, budgetRaw map[string]any, hasBudget bool) defaults.LoreBudget {
	lore := m.defaults.User.Scroll.Lore
	if legacyLore != nil {
		var existing defaults.LoreBudget
		decodeDomain(legacyLore, &existing)
		// Seed leaves may already carry the new shape; only overlay present
		// keys so an absent leaf keeps the shipped value.
		for key, set := range map[string]func(){
			"tokens":            func() { lore.Tokens = existing.Tokens },
			"percent":           func() { lore.Percent = existing.Percent },
			"transient_percent": func() { lore.TransientPercent = existing.TransientPercent },
			"append_tokens":     func() { lore.AppendTokens = existing.AppendTokens },
			"append_percent":    func() { lore.AppendPercent = existing.AppendPercent },
			"allow_overage":     func() { lore.AllowOverage = existing.AllowOverage },
		} {
			if _, ok := legacyLore[key]; ok {
				set()
			}
		}
	}
	if hasBudget {
		var legacy defaults.Budget
		decodeDomain(budgetRaw, &legacy)
		lore.Tokens = legacy.LoreTokens
		lore.Percent = legacy.LorePercent
		lore.TransientPercent = legacy.LoreTransientPercent
		lore.AppendTokens = legacy.LoreAppendTokens
		lore.AppendPercent = legacy.LoreAppendPercent
		lore.AllowOverage = legacy.AllowLoreOverage
		return lore
	}
	if legacyLore != nil {
		if value, ok := legacyLore["max_tokens"]; ok {
			if n, ok := value.(float64); ok {
				lore.Tokens = int(n)
			}
		}
		if value, ok := legacyLore["max_percent"]; ok {
			if n, ok := value.(float64); ok {
				lore.Percent = int(n)
			}
		}
	}
	return lore
}

// loreMap projects the typed lore block for storage; it drops legacy max_* keys.
func loreMap(l defaults.LoreBudget) map[string]any {
	return map[string]any{
		"tokens":            l.Tokens,
		"percent":           l.Percent,
		"transient_percent": l.TransientPercent,
		"append_tokens":     l.AppendTokens,
		"append_percent":    l.AppendPercent,
		"allow_overage":     l.AllowOverage,
	}
}

// materializeConnectionImageDefaults backfills existing image/multimodal
// connections once. The marker is internal lifecycle state: it is not a
// clearable config domain and keeps a later open from rewriting snapshots.
func (m *Manager) materializeConnectionImageDefaults(ctx context.Context, userID int64, profile *user.Manager, apis *api.Manager) {
	if profile == nil || apis == nil {
		return
	}
	record, err := profile.Get(ctx)
	if err != nil {
		log.Printf("space %d: image defaults marker: %v", userID, err)
		return
	}
	if record.Config["connection_image_materialized"] == true {
		return
	}
	changed, err := apis.MaterializeImageDefaults(ctx)
	if err != nil {
		log.Printf("space %d: materialize image defaults: %v", userID, err)
		return
	}
	if changed > 0 {
		log.Printf("space %d: materialized image defaults on %d connection(s)", userID, changed)
	}
	if record.Config == nil {
		record.Config = map[string]any{}
	}
	record.Config["connection_image_materialized"] = true
	if strings.TrimSpace(record.Name) == "" {
		record.Name = "User"
	}
	if _, err := profile.Update(ctx, record); err != nil {
		log.Printf("space %d: image defaults marker: %v", userID, err)
	}
}

// profileUserConfig decodes the prompt/behaviour domains that seed.Service
// materialized into user.config.
func (m *Manager) profileUserConfig(ctx context.Context, profile *user.Manager) defaults.User {
	out := defaults.User{Scroll: m.defaults.User.Scroll}
	p, err := profile.Get(ctx)
	if err != nil {
		return out
	}
	decodeDomain(p.Config["party_generation"], &out.PartyGeneration)
	decodeDomain(p.Config["universe_generation"], &out.UniverseGeneration)
	decodeDomain(p.Config["guided"], &out.Guided)
	decodeDomain(p.Config["instruct_grouping"], &out.InstructGrouping)
	if v, ok := p.Config["db"].(string); ok {
		out.DB = v
	}
	if v, ok := p.Config["party_prefix"].(string); ok {
		out.PartyPrefix = v
	}
	if v, ok := p.Config["party_suffix"].(string); ok {
		out.PartySuffix = v
	}
	if raw, ok := p.Config["image"].(map[string]any); ok {
		out.Image = imageDefaultsFromConfig(raw)
	}
	// Scroll is materialized by the seed service (C3), so the profile object is
	// the whole value. The shipped block is only the fallback for a profile
	// that has not been seeded yet.
	if raw, ok := p.Config["scroll"]; ok && raw != nil {
		var stored defaults.Scroll
		decodeDomain(raw, &stored)
		out.Scroll = stored
	}
	return out
}

// decodeDomain copies one stored config domain into its typed value. A
// malformed domain leaves the zero value in place rather than failing the
// profile.
func decodeDomain(raw any, dst any) {
	if raw == nil {
		return
	}
	encoded, err := json.Marshal(raw)
	if err != nil {
		return
	}
	_ = json.Unmarshal(encoded, dst)
}

// imageDefaultsFromConfig maps the config image domain (which uses the chat
// settings names) onto the shipped ImageDefaults shape.
func imageDefaultsFromConfig(raw map[string]any) defaults.ImageDefaults {
	out := defaults.ImageDefaults{}
	if v, ok := raw["image_textgen_pre"].(string); ok {
		out.TextgenPre = v
	}
	if v, ok := raw["image_textgen_post"].(string); ok {
		out.TextgenPost = v
	}
	if v, ok := raw["image_prompt"].(string); ok {
		out.Prompt = v
	}
	if v, ok := raw["image_negativeprompt"].(string); ok {
		out.Negative = v
	}
	if v, ok := raw["image_focus_instructions"].(map[string]any); ok {
		out.FocusInstructions = make(map[string]string, len(v))
		for key, item := range v {
			if text, ok := item.(string); ok {
				out.FocusInstructions[key] = text
			}
		}
	}
	return out
}
