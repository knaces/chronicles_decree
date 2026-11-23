// Package chat owns the chat/session manager: chatlog, sessions, and
// party membership.
//
// Contract (raw-data ownership):
//   - Chat WRITES raw rows: chatlog (role/member/text/summary),
//     settings, and party. The summary is written by reply command rules
//     (the seeded preplan_summary rule by default) after the draft exists.
//   - Chat NEVER writes compressed_text; the background compressor owns it
//     (its queue is compressed=0). Summary writes go through command rules.
//   - The Scroll engine is read-only: it pulls rows itself. Chat only
//     (1) links a new session to an engine via Scroll.Open,
//     (2) pulls the context window via Scroll.ContextWindow,
//     (3) notifies changes via Scroll.Notify after persisting them.
package chat

import (
	"context"
	"fmt"
	"sync"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/lorebookmgr"
	"chronicles-decree/server/src/media"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/universe"
	"chronicles-decree/server/src/user"
)

// Scroll is the chat↔scroll boundary: exactly three calls.
type Scroll interface {
	// Open links a new session to a scroll engine.
	Open(chatID int64) error
	// ContextWindow pulls the stitched payload (chat proxies).
	ContextWindow(ctx context.Context, chatID int64) (scroll.Payload, error)
	// Notify reports a persisted change. The engine decides what to
	// do on its next pull.
	Notify(chatID int64, change scroll.Change)
}

// Session setting keys in universe_settings (type='config'). The key
// strings are owned by chatsettings so scroll reads the same contract.
const (
	SettingUniverse       = chatsettings.Universe
	SettingScenario       = chatsettings.Scenario
	SettingGreeting       = chatsettings.Greeting
	SettingConnection     = chatsettings.Connection
	SettingCreated        = chatsettings.Created
	SettingPromptbookRefs = chatsettings.PromptbookRefs
	SettingLorebookRefs   = chatsettings.LorebookRefs
	SettingImage          = chatsettings.Image
)

// Manager is the chat/session manager.
type Manager struct {
	store     *storage.Manager
	universes *universe.Manager
	apis      *api.Manager
	scroll    Scroll
	now       func() time.Time

	// Transport / Secrets are wired by main for the reply pipeline
	// (nil = replies unavailable; tests inject fakes).
	transport Transport
	secrets   SecretStore

	// Characters/Users are wired by main for cast seeding and party
	// validation (nil = seed nothing, skip existence checks).
	characters *character.Manager
	users      *user.Manager

	// lorebooks is wired for branching (copies the chat book). nil =
	// the new branch starts with an empty chat book.
	lorebooks *lorebookmgr.Manager

	// compress enqueues background server-side compression for a chat
	// (nil = no worker; browser compression still works).
	compress func(chatID int64)
	// compressCancel aborts an in-flight compression call for one turn
	// (nil = no worker or a worker without cancellation).
	compressCancel func(chatID, turnID int64)

	// editLeases marks turns a UI editor currently holds. The compressor
	// skips (and cancels) leased turns; the lease expires so a closed tab
	// cannot block compression forever.
	editMu     sync.Mutex
	editLeases map[int64]map[int64]time.Time

	// defaults holds the base party prompts loaded from
	// defaults/ (defines + configs) (universe/character/chat text appends to
	// these).
	defaults defaults.User

	// PartyRand drives party probability/keyword selection (nil =
	// math/rand/v2; tests inject deterministic).
	PartyRand func() float64

	// Transient turn groups/drafts. The durable mirror lives in
	// turn_group/turn_draft; this cache holds the active group.
	draftMu      sync.Mutex
	drafts       map[int64]map[string]*draftState
	draftLoaded  map[int64]bool
	draftTimers  map[string]*time.Timer
	DraftTimeout time.Duration

	genMu    sync.Mutex
	inflight map[generationKey]bool

	// commandSummaries holds /lastreply summaries for replies whose draft
	// has not landed yet (reserved placeholders, imminent creates).
	cmdMu            sync.Mutex
	commandSummaries map[string]string

	// chatLocks serializes logical chat mutations (commit swipes ->
	// validate -> insert/update). Striped to keep the map bounded; a
	// collision only over-serializes two unrelated chats.
	chatLocks [64]sync.Mutex

	// media owns generated asset files under the data root (images
	// today; audio later).
	media *media.Store

	jobs *JobManager
}

// lockChat acquires the striped mutation lock for one chat and returns
// its release function. Callers must not hold it across provider calls.
func (m *Manager) lockChat(chatID int64) func() {
	mu := &m.chatLocks[uint64(chatID)%uint64(len(m.chatLocks))]
	mu.Lock()
	return mu.Unlock
}

// generationKey identifies one unique generation target. Different party
// members/connections may run concurrently; the same target may not.
type generationKey struct {
	ChatID       int64
	Kind         string // chat | image | tts
	ConnectionID int64
	Origin       string // user | party:<id>
}

// ErrBusy reports a duplicate in-flight generation for the same target.
var ErrBusy = apperr.ErrBusy

// New builds a chat manager. apis/scroll may be nil (session-only use).
func New(store *storage.Manager, universes *universe.Manager, apis *api.Manager, sc Scroll) *Manager {
	m := &Manager{
		store: store, universes: universes, apis: apis, scroll: sc, now: time.Now,
		drafts: map[int64]map[string]*draftState{}, draftLoaded: map[int64]bool{},
		draftTimers:  map[string]*time.Timer{},
		inflight:     map[generationKey]bool{},
		editLeases:   map[int64]map[int64]time.Time{},
		DraftTimeout: 30 * time.Second,
		media:        media.New(store.DataDir())}
	m.jobs = newJobManager(m)
	return m
}

// isChatConnectionType reports whether a connection can carry normal
// chat text. image_textgen is deliberately excluded from chat selection.
func isChatConnectionType(t string) bool { return t == "chat" || t == "multimodal" }

// isImageConnectionType reports whether a connection can be an image target.
func isImageConnectionType(t string) bool { return t == "image" || t == "multimodal" }

func (m *Manager) chatConnectionAllowed(ctx context.Context, id int64) (api.Connection, error) {
	conn, err := m.apis.GetConnection(ctx, id)
	if err != nil {
		return api.Connection{}, fmt.Errorf("%w: connection %d not found", apperr.ErrValidation, id)
	}
	if !isChatConnectionType(conn.Type) {
		return api.Connection{}, fmt.Errorf("%w: connection %d is not a chat connection", apperr.ErrValidation, id)
	}
	return conn, nil
}

func (m *Manager) SetReplyDeps(t Transport, s SecretStore) {
	m.transport = t
	m.secrets = s
}

func (m *Manager) acquireGeneration(key generationKey) error {
	m.genMu.Lock()
	defer m.genMu.Unlock()
	if m.inflight[key] {
		return ErrBusy
	}
	m.inflight[key] = true
	return nil
}

func (m *Manager) releaseGeneration(key generationKey) {
	m.genMu.Lock()
	delete(m.inflight, key)
	m.genMu.Unlock()
}

// SetCharacterDeps wires character definitions + the local profile used
// for default party seeding and persona validation.
func (m *Manager) SetCharacterDeps(chars *character.Manager, users *user.Manager) {
	m.characters = chars
	m.users = users
}

// SetLorebookDeps wires the lorebook manager so branching can copy the
// chat book (nil = branches start with an empty chat book).
func (m *Manager) SetLorebookDeps(l *lorebookmgr.Manager) { m.lorebooks = l }

// SetDefaults wires the base party prompts loaded from
// defaults/ (defines + configs). Safe to call after New and before serving.
func (m *Manager) SetDefaults(d defaults.User) { m.defaults = d }
