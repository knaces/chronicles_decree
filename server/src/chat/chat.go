// Package chat owns the chat/session manager: chatlog, sessions, and
// party membership.
//
// Contract (raw-data ownership):
//   - Chat WRITES raw rows: chatlog (role/member/text/summary),
//     settings, and party. The summary is the <preplan> extraction
//     result stored on the row at save time.
//   - Chat NEVER writes compressed_text or summaries recalculation;
//     the background compressor owns compressed_text (its queue is
//     compressed=0).
//   - The Scroll engine is read-only: it pulls rows itself. Chat only
//     (1) links a new session to an engine via Scroll.Open,
//     (2) pulls the context window via Scroll.ContextWindow,
//     (3) notifies changes via Scroll.Notify after persisting them.
package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/chat/prompt"
	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/lorebookmgr"
	"chronicles-decree/server/src/media"
	"chronicles-decree/server/src/refs"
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
	SettingImageCounter   = chatsettings.ImageCounter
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

	// defaults holds the base party prompts loaded from
	// templates/defaults.json (universe/character/chat text appends to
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
		DraftTimeout: 30 * time.Second,
		media:        media.New(store.DataDir()),
	}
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
// templates/defaults.json. Safe to call after New and before serving.
func (m *Manager) SetDefaults(d defaults.User) { m.defaults = d }

// CreateSessionOpts is the session creation request.
type CreateSessionOpts struct {
	// UniverseName is required; the card this session hangs off.
	UniverseName string
	// ScenarioName selects the single-active scenario. Empty = none.
	ScenarioName string
	// GreetingIndex selects the scenario's first_message (0-based).
	// Ignored when no scenario. -1 = none (empty log, no autofill).
	GreetingIndex int
	// ConnectionID is the chat connection (api system). 0 = unset.
	ConnectionID int64
	// Promptbook lists extra promptbook entry names attached to this
	// chat (chat-scoped refs, after universe/profile refs). Missing
	// entries are tolerated and skipped at rebuild time.
	Promptbook []string
	// Name is the chat title (defaults to the scenario, else the universe).
	Name string
}

// SessionInfo is the created/loaded session view.
type SessionInfo struct {
	ID               int64                         `json:"id"`
	Name             string                        `json:"name,omitempty"`
	BranchOf         int64                         `json:"branch_of,omitempty"`
	BranchTurn       int64                         `json:"branch_turn,omitempty"`
	UniverseName     string                        `json:"universe"`
	ScenarioName     string                        `json:"scenario,omitempty"`
	GreetingIndex    *int                          `json:"greeting_index,omitempty"` // nil = none selected
	ConnectionID     int64                         `json:"connection_id,omitempty"`
	CreatedAt        int64                         `json:"created_at"`
	LastActivity     int64                         `json:"last_activity"`
	Instructions     map[string]bool               `json:"instructions,omitempty"`      // per-chat overrides
	PostInstructions map[string]bool               `json:"post_instructions,omitempty"` // per-chat overrides
	Promptbook       map[string]bool               `json:"promptbook,omitempty"`        // per-chat toggles
	PromptbookRefs   []string                      `json:"promptbook_refs,omitempty"`   // chat-scoped refs
	LorebookRefs     []string                      `json:"lorebook_refs,omitempty"`     // attached user lorebooks
	Party            *PartySettings                `json:"party,omitempty"`             // effective party config
	PartyOverrides   *PartySettingsPatch           `json:"party_overrides,omitempty"`   // raw chat overrides
	Image            *ImageSettings                `json:"image,omitempty"`             // effective image config
	ImageInherited   *ImageSettings                `json:"image_inherited,omitempty"`   // image config without chat overrides
	ImageOverrides   *ImageSettingsPatch           `json:"image_overrides,omitempty"`   // raw chat image overrides
	History          *HistorySettings              `json:"history,omitempty"`           // effective history pull config
	HistoryInherited *HistorySettings              `json:"history_inherited,omitempty"` // history without chat overrides
	HistoryOverrides *HistorySettingsPatch         `json:"history_overrides,omitempty"` // raw chat history overrides
	StateEnabled     bool                          `json:"state_enabled"`               // chat-level state-note toggle
	Context          *chatsettings.ContextSettings `json:"context,omitempty"`           // raw window budget overrides
	Compressor       map[string]any                `json:"compressor,omitempty"`        // raw compression overrides
	Greetings        []string                      `json:"greetings,omitempty"`         // scenario first messages
}

// CreateSession creates a Chat_[ID].db from a universe card: stamps
// the universe reference, selected scenario, greeting index, and
// connection id into universe_settings, writes party row 0 (the
// original user), and links a new scroll engine for the session.
func (m *Manager) CreateSession(ctx context.Context, opts CreateSessionOpts) (SessionInfo, error) {
	if strings.TrimSpace(opts.UniverseName) == "" {
		return SessionInfo{}, fmt.Errorf("%w: universe name is required", apperr.ErrValidation)
	}
	if opts.ConnectionID < 0 {
		return SessionInfo{}, fmt.Errorf("%w: connection id must be >= 0", apperr.ErrValidation)
	}
	if opts.ConnectionID > 0 {
		if m.apis == nil {
			return SessionInfo{}, fmt.Errorf("chat: api manager not wired")
		}
		if _, err := m.chatConnectionAllowed(ctx, opts.ConnectionID); err != nil {
			return SessionInfo{}, err
		}
	}
	card, ok := m.universes.Get(opts.UniverseName)
	if !ok {
		return SessionInfo{}, fmt.Errorf("%w: universe %q not found", apperr.ErrValidation, opts.UniverseName)
	}

	// Scenario + greeting validation (single-select).
	scenarioName := ""
	greetingIdx := -1
	if opts.ScenarioName != "" {
		sc, ok := card.Scenario(opts.ScenarioName)
		if !ok {
			return SessionInfo{}, fmt.Errorf("%w: universe %q has no scenario %q",
				apperr.ErrValidation, opts.UniverseName, opts.ScenarioName)
		}
		scenarioName = sc.Name
		if opts.GreetingIndex >= 0 {
			if opts.GreetingIndex >= len(sc.FirstMessages) {
				return SessionInfo{}, fmt.Errorf(
					"%w: greeting index %d out of range (scenario %q has %d)",
					apperr.ErrValidation, opts.GreetingIndex, sc.Name, len(sc.FirstMessages))
			}
			greetingIdx = opts.GreetingIndex
		}
	}

	id, err := m.store.CreateChat(ctx)
	if err != nil {
		return SessionInfo{}, err
	}
	cleanup := func() {
		_ = m.store.DeleteChat(context.Background(), id)
		if m.media != nil {
			_ = m.media.DeleteChat("images", id)
		}
	}
	now := m.now().Unix()
	name := strings.TrimSpace(opts.Name)
	if name == "" {
		name = scenarioName
	}
	if name == "" {
		name = identity.DisplayName(opts.UniverseName)
	}
	settings := map[string]string{
		SettingUniverse:             opts.UniverseName,
		SettingScenario:             scenarioName,
		SettingGreeting:             strconv.Itoa(greetingIdx),
		SettingConnection:           strconv.FormatInt(opts.ConnectionID, 10),
		SettingCreated:              strconv.FormatInt(now, 10),
		storage.SettingLastActivity: strconv.FormatInt(now, 10),
		chatsettings.Name:           name,
	}
	promptRefs := refs.Normalize(opts.Promptbook)
	if len(promptRefs) > 0 {
		if raw, err := json.Marshal(promptRefs); err == nil {
			settings[SettingPromptbookRefs] = string(raw)
		}
	}
	// Row 0 is the original user; user default characters become party
	// members (universe cards are never auto-seeded; they are imported or
	// activated explicitly). Settings and roster commit in one transaction.
	seeded, err := m.seedPartyRoster(ctx)
	if err != nil {
		cleanup()
		return SessionInfo{}, err
	}
	roster := []storage.PartyMember{{ID: 0, Persona: 0}}
	if err := m.store.InitChatSession(ctx, id, settings, roster, seeded); err != nil {
		cleanup()
		return SessionInfo{}, err
	}

	// Link the new session to its scroll engine. Session creation is
	// not a rebuild trigger: the log is empty, the greeting
	// materializes on first prompt.
	if m.scroll != nil {
		if err := m.scroll.Open(id); err != nil {
			cleanup()
			return SessionInfo{}, fmt.Errorf("chat: link scroll engine: %w", err)
		}
	}

	info := SessionInfo{
		ID: id, Name: name, UniverseName: opts.UniverseName, ScenarioName: scenarioName,
		ConnectionID: opts.ConnectionID, CreatedAt: now, LastActivity: now,
		PromptbookRefs: promptRefs,
	}
	if greetingIdx >= 0 {
		g := greetingIdx
		info.GreetingIndex = &g
	}
	return info, nil
}

// AppendTurn appends a chatlog row (role + member attribution) and
// notifies the scroll engine. member NULL = internal system.
func (m *Manager) AppendTurn(ctx context.Context, chatID int64, role string, member *int64, text string) (storage.ChatTurn, error) {
	if !validRole(role) {
		return storage.ChatTurn{}, fmt.Errorf("%w: role %q must be user|assistant|system", apperr.ErrValidation, role)
	}
	unlock := m.lockChat(chatID)
	defer unlock()

	// A new human prompt commits any pending swipe first.
	if role == "user" {
		if err := m.commitAllDraftGroupsLocked(ctx, chatID, true); err != nil {
			return storage.ChatTurn{}, err
		}
	}
	// Greeting materialization: first prompt on an empty log with a
	// selected greeting prepends the greeting as an assistant turn.
	greeting, err := m.greetingFor(ctx, chatID)
	if err != nil {
		return storage.ChatTurn{}, err
	}
	turnMeta := storage.TurnMeta{
		OwnerKind: "system", TargetKind: "universe", Source: "manual",
	}
	if role == "user" {
		turnMeta = storage.TurnMeta{OwnerKind: "user", TargetKind: "universe", Source: "manual"}
	}
	greetingMeta := storage.TurnMeta{
		OwnerKind: "greeting", TargetKind: "user", Source: "injected", System: true,
	}
	turn, err := m.store.AppendTurnWithGreetingMeta(ctx, chatID, role, member, text, greeting, greetingMeta, turnMeta)
	if err != nil {
		return storage.ChatTurn{}, err
	}
	m.notify(chatID, scroll.Change{OldestTouched: 0, Kind: scroll.ChangeAppended})
	return turn, nil
}

// validRole reports whether role is an API role.
func validRole(role string) bool {
	switch role {
	case "user", "assistant", "system":
		return true
	}
	return false
}

// greetingFor returns the greeting text to materialize when the log is
// empty, or nil when there is nothing to do. The caller holds the chat
// mutation lock; the storage transaction re-checks emptiness.
func (m *Manager) greetingFor(ctx context.Context, chatID int64) (*string, error) {
	turns, err := m.store.ListChatTurns(ctx, chatID)
	if err != nil {
		return nil, err
	}
	if len(turns) > 0 {
		return nil, nil
	}
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return nil, err
	}
	scenarioName := settings[SettingScenario]
	if scenarioName == "" {
		return nil, nil
	}
	idx, err := strconv.Atoi(settings[SettingGreeting])
	if err != nil || idx < 0 {
		return nil, nil
	}
	card, ok := m.universes.Get(settings[SettingUniverse])
	if !ok {
		return nil, nil
	}
	sc, ok := card.Scenario(scenarioName)
	if !ok || idx >= len(sc.FirstMessages) {
		return nil, nil
	}
	text := sc.FirstMessages[idx]
	return &text, nil
}

// syncGreetingTurnLocked rewrites an already-materialized greeting turn
// when the selected scenario greeting changes. The caller holds the chat
// mutation lock. A missing/non-greeting first turn is left alone.
func (m *Manager) syncGreetingTurnLocked(ctx context.Context, chatID int64) error {
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return err
	}
	scenarioName := settings[SettingScenario]
	if scenarioName == "" {
		return nil
	}
	idx, err := strconv.Atoi(settings[SettingGreeting])
	if err != nil || idx < 0 {
		return nil
	}
	if m.universes == nil {
		return nil
	}
	card, ok := m.universes.Get(settings[SettingUniverse])
	if !ok {
		return nil
	}
	sc, ok := card.Scenario(scenarioName)
	if !ok || idx >= len(sc.FirstMessages) {
		return nil
	}
	turns, err := m.store.ListChatTurns(ctx, chatID)
	if err != nil || len(turns) == 0 {
		return err
	}
	first := turns[0]
	if first.Role != "assistant" || first.Member != nil {
		return nil
	}
	if first.Origin != "" && first.Origin != "greeting" {
		return nil
	}
	if first.Text == sc.FirstMessages[idx] {
		return nil
	}
	return m.store.EditChatTurnText(ctx, chatID, first.ID, sc.FirstMessages[idx])
}

// GetTurn returns one committed turn fresh from the store (turn inspector).
func (m *Manager) GetTurn(ctx context.Context, chatID, turnID int64) (storage.ChatTurn, error) {
	return m.store.ChatTurnByID(ctx, chatID, turnID)
}

// EditTurn changes one turn's text and invalidates its compression state (so
// the background compressor recompresses) and notifies the engine with
// the turn id as oldest touched.
func (m *Manager) EditTurn(ctx context.Context, chatID, turnID int64, text string) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	if err := m.commitAllDraftGroupsLocked(ctx, chatID, true); err != nil {
		return err
	}
	turn, err := m.store.ChatTurnByID(ctx, chatID, turnID)
	if err != nil {
		return err
	}
	if err := m.store.EditChatTurnText(ctx, chatID, turnID, text); err != nil {
		return err
	}
	// The edited turn and every later prompt were generated from the old
	// text; keep the stored metadata but mark it stale.
	if err := m.store.MarkPromptStaleFrom(ctx, chatID, turn.Position, true); err != nil {
		return err
	}
	if err := m.store.TouchActivity(ctx, chatID); err != nil {
		return err
	}
	m.notify(chatID, scroll.Change{OldestTouched: turnID, Kind: scroll.ChangeEdited})
	return nil
}

// DeleteTurn removes a turn and notifies the engine with the turn id
// as oldest touched.
func (m *Manager) DeleteTurn(ctx context.Context, chatID, turnID int64) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	if err := m.commitAllDraftGroupsLocked(ctx, chatID, true); err != nil {
		return err
	}
	turn, err := m.store.ChatTurnByID(ctx, chatID, turnID)
	if err != nil {
		return err
	}
	if err := m.store.DeleteChatTurn(ctx, chatID, turnID); err != nil {
		return err
	}
	if err := m.store.MarkPromptStaleFrom(ctx, chatID, turn.Position, true); err != nil {
		return err
	}
	if err := m.store.TouchActivity(ctx, chatID); err != nil {
		return err
	}
	m.notify(chatID, scroll.Change{OldestTouched: turnID, Kind: scroll.ChangeDeleted})
	return nil
}

// MoveTurn reorders one turn by position (beforeTurnID = 0 moves to the
// end) and notifies the engine with the boundary the order flipped at.
func (m *Manager) MoveTurn(ctx context.Context, chatID, turnID, beforeTurnID int64) error {
	if turnID == beforeTurnID {
		return nil
	}
	unlock := m.lockChat(chatID)
	defer unlock()
	if err := m.commitAllDraftGroupsLocked(ctx, chatID, true); err != nil {
		return err
	}
	if err := m.store.MoveChatTurn(ctx, chatID, turnID, beforeTurnID); err != nil {
		return err
	}
	// Reordering changes the context of every generated turn; keep the
	// prompt metadata but flag it stale.
	if err := m.store.MarkAllPromptsStale(ctx, chatID); err != nil {
		return err
	}
	// Moving a turn to the end makes it the tail: drop its regeneration
	// lineage so a later swipe only reopens this turn instead of deleting
	// group siblings that now sit elsewhere in history.
	if beforeTurnID == 0 {
		if turn, err := m.store.ChatTurnByID(ctx, chatID, turnID); err == nil {
			meta := turn.Meta
			if meta.GroupID != "" || meta.ReplyToTurnID != 0 || len(meta.ReplyToTurnIDs) > 0 ||
				meta.AnchorTurnID != 0 || len(meta.ReplyToDraftKeys) > 0 {
				meta.GroupID = ""
				meta.ReplyToTurnID = 0
				meta.ReplyToTurnIDs = nil
				meta.ReplyToDraftKeys = nil
				meta.AnchorTurnID = 0
				if err := m.store.SetChatTurnMeta(ctx, chatID, turnID, meta); err != nil {
					return err
				}
			}
		}
	}
	if err := m.store.TouchActivity(ctx, chatID); err != nil {
		return err
	}
	oldest := turnID
	if beforeTurnID > 0 && beforeTurnID < oldest {
		oldest = beforeTurnID
	}
	m.notify(chatID, scroll.Change{OldestTouched: oldest, Kind: scroll.ChangeReordered})
	return nil
}

// ListTurns returns the full in-order history.
func (m *Manager) ListTurns(ctx context.Context, chatID int64) ([]storage.ChatTurn, error) {
	return m.store.ListChatTurns(ctx, chatID)
}

// ListTurnsWindow returns one pull window for the history UI.
func (m *Manager) ListTurnsWindow(ctx context.Context, chatID int64, q storage.TurnWindowQuery) (storage.TurnWindow, error) {
	return m.store.ListChatTurnsWindow(ctx, chatID, q)
}

// CountTurns returns the cheap session turn count.
func (m *Manager) CountTurns(ctx context.Context, chatID int64) (int, error) {
	return m.store.CountChatTurns(ctx, chatID)
}

// ContextWindow proxies the pull to the scroll engine.
func (m *Manager) ContextWindow(ctx context.Context, chatID int64) (scroll.Payload, error) {
	if m.scroll == nil {
		return scroll.Payload{}, fmt.Errorf("chat: no scroll engine attached")
	}
	return m.scroll.ContextWindow(ctx, chatID)
}

// CloseSession finalizes pending draft groups and marks every ScrollCache
// entry for the chat stale. Re-entering rebuilds instead of trusting an old
// provider cache.
func (m *Manager) CloseSession(ctx context.Context, chatID int64) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	if err := m.commitAllDraftGroupsLocked(ctx, chatID, true); err != nil {
		return err
	}
	if err := m.store.TouchActivity(ctx, chatID); err != nil {
		return err
	}
	if s, ok := m.scroll.(interface{ Stale(int64) }); ok {
		s.Stale(chatID)
	}
	return nil
}

// ClearPayloads removes opt-in stored provider requests from a chat's turns
// and drafts. Text and the rest of the metadata are untouched.
func (m *Manager) ClearPayloads(ctx context.Context, chatID int64) (int, error) {
	unlock := m.lockChat(chatID)
	defer unlock()
	return m.store.ClearPromptRequests(ctx, chatID)
}

// KeepAlive bumps the session activity and refreshes the scroll
// engine's same-session clock without forcing a rebuild.
func (m *Manager) KeepAlive(ctx context.Context, chatID int64) (int64, error) {
	if err := m.store.TouchActivity(ctx, chatID); err != nil {
		return 0, err
	}
	activity, err := m.store.LastActivity(ctx, chatID)
	if err != nil {
		return 0, err
	}
	if scrollEngine, ok := m.scroll.(interface{ RefreshActivity(int64, int64) }); ok {
		scrollEngine.RefreshActivity(chatID, activity)
	}
	if m.compress != nil {
		m.compress(chatID)
	}
	return activity, nil
}

// PayloadPreview is a dry-run of the next provider request (no turn is
// persisted, no secret is included).
type PayloadPreview struct {
	ConnectionID int64          `json:"connection_id,omitempty"`
	Provider     string         `json:"provider,omitempty"`
	Model        string         `json:"model,omitempty"`
	BaseURL      string         `json:"base_url,omitempty"`
	Stream       bool           `json:"stream"`
	Blocks       []scroll.Block `json:"blocks"`
	Messages     []api.Message  `json:"messages"`
	Body         map[string]any `json:"body,omitempty"`
	Warning      string         `json:"warning,omitempty"`
	// TailTokens is the estimated size of the volatile/synthetic tail
	// (everything after the cached prefix), BudgetTrimmed is how many
	// history blocks the budget dropped, and BudgetOver reports that the
	// prompt still exceeds the window after trimming.
	TailTokens    int  `json:"tail_tokens"`
	BudgetTrimmed int  `json:"budget_trimmed,omitempty"`
	BudgetOver    bool `json:"budget_over,omitempty"`
	// Party holds the party-reaction previews (one per active member plus a
	// grouped prompt when applicable), so the shared cached prefix can be
	// inspected alongside the scene reply.
	Party []PartyPayloadPreview `json:"party,omitempty"`
}

// PartyPayloadPreview is one party-reaction prompt preview.
type PartyPayloadPreview struct {
	Label    string        `json:"label"`
	Member   int64         `json:"member,omitempty"`
	Messages []api.Message `json:"messages"`
}

// PreviewPayload builds the scroll blocks, provider messages, and final
// request body for a draft prompt without appending it. The draft rides as a
// normal user block through the shared pipeline, so macros, inbound regex,
// and role merging behave exactly as in the real request.
func (m *Manager) PreviewPayload(ctx context.Context, chatID int64, text string) (PayloadPreview, error) {
	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		return PayloadPreview{}, err
	}
	blocks := payload.Blocks
	if draft := strings.TrimSpace(text); draft != "" {
		blocks = append(append([]scroll.Block{}, payload.Blocks...), scroll.Block{
			Section: scroll.SectionVolatile, Source: scroll.SourceChatTurn,
			Name: "preview", Role: "user", Text: draft,
		})
	}
	prefixLen := 0
	for _, b := range payload.Blocks {
		if b.Section != scroll.SectionVolatile {
			prefixLen++
		}
	}
	blocks, budget := prompt.Budget(blocks, prefixLen, payload.MaxWindow, m.tokenCounter(ctx, chatID))
	msgs := prompt.Messages(blocks, m.promptRules(ctx, chatID))

	preview := PayloadPreview{
		Blocks: blocks, Messages: msgs, Stream: true,
		TailTokens: budget.TailTokens, BudgetTrimmed: budget.Trimmed, BudgetOver: budget.Over,
	}
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return PayloadPreview{}, err
	}
	connID, _ := parseInt64(settings[SettingConnection])
	var rc *api.ResolvedConnection
	if connID > 0 && m.apis != nil {
		resolved, err := m.apis.ResolveConnection(ctx, connID)
		if err != nil {
			preview.Warning = err.Error()
		} else {
			rc = &resolved
			preview.ConnectionID = resolved.ID
			preview.Provider = resolved.Provider
			preview.Model = resolved.Model
			preview.BaseURL = resolved.Connection
		}
	} else {
		preview.Warning = "no connection configured"
	}
	if rc != nil {
		opts := chatOptionsFrom(rc.Params)
		preview.Stream = opts.Stream
		preview.Body = api.BuildRequestBody(*rc, msgs, opts)
	}
	if party, err := m.previewPartyPayloads(ctx, chatID); err == nil {
		preview.Party = party
	}
	return preview, nil
}

// previewPartyPayloads builds the party-reaction prompts for the debug
// inspector: one per active member plus the grouped prompt when the chat uses
// grouped reactions. They share the scene reply's cached prefix.
func (m *Manager) previewPartyPayloads(ctx context.Context, chatID int64) ([]PartyPayloadPreview, error) {
	settings, err := m.EffectivePartySettings(ctx, chatID)
	if err != nil {
		return nil, err
	}
	if !settings.Enabled {
		return nil, nil
	}
	members := m.activeMembers(ctx, chatID)
	if len(members) == 0 {
		return nil, nil
	}
	out := make([]PartyPayloadPreview, 0, len(members)+1)
	for _, pm := range members {
		msgs, _, err := m.partyMessages(ctx, chatID, settings, []partyMember{pm}, false, "", pm.Cfg.ConnectionID)
		if err != nil {
			continue
		}
		out = append(out, PartyPayloadPreview{
			Label:    "individual · " + identity.DisplayName(pm.Char.Name),
			Member:   pm.Row.ID,
			Messages: msgs,
		})
	}
	if len(members) > 1 && settings.PartyResponse == PartyResponseGrouped {
		if msgs, _, err := m.partyMessages(ctx, chatID, settings, members, true, "", settings.PartyGenerationConnectionID); err == nil {
			out = append(out, PartyPayloadPreview{Label: "grouped", Messages: msgs})
		}
	}
	return out, nil
}

// SessionInfo loads the session view from universe_settings.
func (m *Manager) SessionInfo(ctx context.Context, chatID int64) (SessionInfo, error) {
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return SessionInfo{}, err
	}
	universeName := settings[SettingUniverse]
	if universeName == "" {
		return SessionInfo{}, fmt.Errorf("chat: session %d has no universe stamp", chatID)
	}
	connectionID, _ := strconv.ParseInt(settings[SettingConnection], 10, 64)
	createdTs, _ := strconv.ParseInt(settings[SettingCreated], 10, 64)
	activity, err := m.store.LastActivity(ctx, chatID)
	if err != nil {
		return SessionInfo{}, err
	}
	info := SessionInfo{
		ID: chatID, Name: settings[chatsettings.Name],
		UniverseName: universeName,
		ScenarioName: settings[SettingScenario],
		ConnectionID: connectionID, CreatedAt: createdTs, LastActivity: activity,
		Instructions:     ParseToggles(settings[SettingToggles]),
		PostInstructions: ParseToggles(settings[SettingPostToggles]),
		Promptbook:       ParseToggles(settings[SettingPromptbookToggles]),
		PromptbookRefs:   parseRefs(settings[SettingPromptbookRefs]),
		LorebookRefs:     parseRefs(settings[SettingLorebookRefs]),
		StateEnabled:     chatsettings.StateEnabled(settings),
	}
	info.BranchOf, _ = strconv.ParseInt(settings[chatsettings.BranchOf], 10, 64)
	info.BranchTurn, _ = strconv.ParseInt(settings[chatsettings.BranchTurn], 10, 64)
	if party, err := m.EffectivePartySettings(ctx, chatID); err == nil {
		info.Party = &party
	}
	info.PartyOverrides = ParsePartySettingsPatch(settings[SettingParty])
	if inherited, effective, err := m.imageSettingsLayers(ctx, settings); err == nil {
		info.Image = &effective
		info.ImageInherited = &inherited
	}
	info.ImageOverrides = ParseImageSettingsPatch(settings[SettingImage])
	inheritedHistory, effectiveHistory := m.historySettingsLayers(ctx, settings)
	info.History = &effectiveHistory
	info.HistoryInherited = &inheritedHistory
	info.HistoryOverrides = ParseHistorySettingsPatch(settings[SettingHistory])
	if cs := contextSettingsFromSettings(settings); cs.MaxTokens > 0 || cs.RebuildTurns > 0 {
		info.Context = &cs
	}
	info.Compressor = ParseCompressorSettings(settings[chatsettings.Compressor])
	if m.universes != nil {
		if card, ok := m.universes.Get(universeName); ok {
			info.Instructions = card.ClampToggles(info.Instructions)
			info.PostInstructions = card.ClampToggles(info.PostInstructions)
			if sc, ok := card.Scenario(settings[SettingScenario]); ok {
				info.Greetings = append([]string(nil), sc.FirstMessages...)
			}
		}
	}
	if idx, err := strconv.Atoi(settings[SettingGreeting]); err == nil && idx >= 0 {
		g := idx
		info.GreetingIndex = &g
	}
	return info, nil
}

// --- Party roster (membership; definitions live in the character
// system). Every roster mutation notifies the scroll engine, which
// rebuilds the cast list.

// ListParty returns the roster in id order.
func (m *Manager) ListParty(ctx context.Context, chatID int64) ([]storage.PartyMember, error) {
	return m.store.ListPartyMembers(ctx, chatID)
}

// PutPartyMember upserts one roster entry (id 0 = original user).
func (m *Manager) PutPartyMember(ctx context.Context, chatID int64, p storage.PartyMember) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	if err := m.commitAllDraftGroupsLocked(ctx, chatID, true); err != nil {
		return err
	}
	m.ClearQueued(chatID)
	if p.ID < 0 {
		return fmt.Errorf("%w: party id must be >= 0", apperr.ErrValidation)
	}
	if p.ID == 0 {
		if p.Persona < 0 {
			return fmt.Errorf("%w: user persona must be >= 0", apperr.ErrValidation)
		}
	} else if p.Persona < 1 {
		return fmt.Errorf("%w: party persona must be > 0", apperr.ErrValidation)
	}
	if err := m.validatePersona(ctx, p.Persona); err != nil {
		return err
	}
	cfg, err := normalizePartyConfig(p.Config)
	if err != nil {
		return err
	}
	p.Config = cfg
	if err := m.store.PutPartyMember(ctx, chatID, p); err != nil {
		return err
	}
	m.notify(chatID, scroll.Change{Kind: scroll.ChangeParty})
	return nil
}

// DeletePartyMember removes one roster entry, committing any pending
// response for that member first. Row 0 (the user placeholder) is
// removable too; historical turns keep member 0 attribution.
func (m *Manager) DeletePartyMember(ctx context.Context, chatID, memberID int64) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	if err := m.commitAllDraftGroupsLocked(ctx, chatID, true); err != nil {
		return err
	}
	m.ClearQueued(chatID)
	if err := m.store.DeletePartyMember(ctx, chatID, memberID); err != nil {
		return err
	}
	if err := m.deleteDraftsForMemberLocked(ctx, chatID, memberID); err != nil {
		return err
	}
	m.notify(chatID, scroll.Change{Kind: scroll.ChangeParty})
	return nil
}

// notify reports a change to the scroll engine (no-op when unattached).
// SetCompressor wires the background server-side compression enqueue hook.
func (m *Manager) SetCompressor(fn func(chatID int64)) { m.compress = fn }

func (m *Manager) notify(chatID int64, change scroll.Change) {
	if m.scroll != nil {
		m.scroll.Notify(chatID, change)
	}
	switch change.Kind {
	case scroll.ChangeAppended, scroll.ChangeEdited, scroll.ChangeDeleted, scroll.ChangeReordered:
		if m.compress != nil {
			m.compress(chatID)
		}
	}
}

// scrollForgetter is optionally implemented by the scroll manager so
// deleting a chat can drop its engine without widening the main boundary.
type scrollForgetter interface {
	Forget(chatID int64)
}

// DeleteSession permanently removes a chat: pending swipes are
// discarded, Chat_[ID].db and its image assets are deleted, and the
// scroll engine is dropped.
func (m *Manager) DeleteSession(ctx context.Context, chatID int64) error {
	// Cancel/await jobs before taking the mutation lock: a finishing job
	// may still need the lock to append its turn.
	m.CancelChat(ctx, chatID)
	unlock := m.lockChat(chatID)
	defer unlock()
	m.clearDraftState(chatID)
	if err := m.store.DeleteChat(ctx, chatID); err != nil {
		return err
	}
	_ = m.media.DeleteChat("images", chatID)
	if m.scroll != nil {
		if f, ok := m.scroll.(scrollForgetter); ok {
			f.Forget(chatID)
		}
	}
	return nil
}

// Close stops background work owned by the manager (swipe timers and
// job scheduling). Call it before closing storage.
func (m *Manager) Close(ctx context.Context) {
	m.closeDrafts()
	if m.jobs != nil {
		m.jobs.Close(ctx)
	}
}

// parseRefs reads the JSON string array stored in universe_settings.
// Malformed values are treated as no refs (never fail a session read).
func parseRefs(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var list []string
	if err := json.Unmarshal([]byte(raw), &list); err != nil {
		return nil
	}
	return refs.Normalize(list)
}
