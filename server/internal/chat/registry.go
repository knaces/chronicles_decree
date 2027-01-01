package chat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
	vals "chronicles-decree/server/internal/values"
)

// Chat is one profile-tier chat registry row.
type Chat struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	CreatedAt int64  `json:"created_at"`
	UpdatedAt int64  `json:"updated_at"`
	Revision  int64  `json:"revision"`
	// ActiveAt is the last change to the chat's messages (or its name).
	ActiveAt int64   `json:"active_at"`
	Preview  Preview `json:"preview"`
	// Unreadable says why the chat cannot be opened: older, newer or damaged. It
	// can still be renamed and deleted.
	Unreadable string `json:"unreadable,omitempty"`

	previewAt int64
}

// CreateInput is the chat creation surface. Creation-snapshot settings values
// are materialized from this input.
type CreateInput struct {
	Name string
	// Type is TypeStory or TypeParty; empty is a story.
	Type           string
	UniverseID     string
	Scenario       string
	ConnectionID   string
	PromptbookRefs []string
	LorebookRefs   []string
	GreetingIndex  *int
	// UniverseLorebook switches the card's own lorebook; nil takes the default
	// of the card.
	UniverseLorebook *bool
	// PartyCharacterIDs are the library characters that join the party.
	PartyCharacterIDs []string
	// UserCharacterID is the user's persona, a library character. Nil takes the
	// profile persona, empty is no persona.
	UserCharacterID *string
	// Settings replace profile values the chat would copy, and switch single
	// instructions and lore entries.
	Settings map[string]any
}

const chatColumns = `SELECT id, name, created_at, updated_at, revision, active_at, preview_at, preview_json FROM chat`

func scanChat(row storage.Row) (Chat, error) {
	var c Chat
	var preview string
	if err := row.Scan(&c.ID, &c.Name, &c.CreatedAt, &c.UpdatedAt, &c.Revision,
		&c.ActiveAt, &c.previewAt, &preview); err != nil {
		return Chat{}, err
	}
	if err := json.Unmarshal([]byte(preview), &c.Preview); err != nil {
		return Chat{}, fmt.Errorf("chat %s preview: %w", c.ID, err)
	}
	return c, nil
}

func (m *Manager) getChatTx(ctx context.Context, tx storage.Tx, id string) (Chat, error) {
	c, err := scanChat(tx.QueryRow(ctx, chatColumns+` WHERE id = ?`, strings.TrimSpace(id)))
	if errors.Is(err, storage.ErrNoRows) {
		return Chat{}, apperr.NotFound("chat not found")
	}
	if err != nil {
		return Chat{}, err
	}
	return c, nil
}

// Get returns one chat registry row.
func (m *Manager) Get(ctx context.Context, id string) (Chat, error) {
	var out Chat
	err := m.profileDB.Read(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.getChatTx(ctx, tx, id)
		return err
	})
	one := []Chat{out}
	m.markUnreadable(one)
	return one[0], err
}

func (m *Manager) getChat(ctx context.Context, id string) (Chat, error) {
	return m.Get(ctx, id)
}

// List returns all registered chats, the last active one first. Previews may
// be old: ListPreviews brings them up to date.
func (m *Manager) List(ctx context.Context) ([]Chat, error) {
	var out []Chat
	err := m.profileDB.Read(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.ListTx(ctx, tx)
		return err
	})
	if err != nil {
		return nil, err
	}
	m.markUnreadable(out)
	return out, nil
}

// ListPreviews is List with a current preview for each chat. Only chats that
// changed since they were last listed are opened for it.
func (m *Manager) ListPreviews(ctx context.Context) ([]Chat, error) {
	out, err := m.List(ctx)
	if err != nil {
		return nil, err
	}
	for i := range out {
		if out[i].previewAt == 0 && out[i].Unreadable == "" {
			m.refreshPreview(ctx, &out[i])
		}
	}
	return out, nil
}

// ListTx returns all registered chats inside the caller's transaction on the
// profile database (the registry table owner is chat.Manager; provider delete
// guards reuse this to avoid nested profile DB reads).
func (m *Manager) ListTx(ctx context.Context, tx storage.Tx) ([]Chat, error) {
	out := []Chat{}
	rows, err := tx.Query(ctx, chatColumns+` ORDER BY active_at DESC, id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		c, err := scanChat(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// settingDefaults are the profile values a chat holds as its own, validated
// like values sent by a client.
func (m *Manager) settingDefaults(ctx context.Context) (map[string]any, error) {
	out := map[string]any{}
	if m.hooks.SettingDefaults == nil {
		return out, nil
	}
	values, err := m.hooks.SettingDefaults(ctx)
	if err != nil {
		return nil, err
	}
	for key, value := range values {
		if out[key], err = m.normalizeSettingValue(key, value); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// WithSettingDefaults fills the settings a chat does not hold with the profile
// values it would copy.
func (m *Manager) WithSettingDefaults(ctx context.Context, values map[string]any) (map[string]any, error) {
	out, err := m.settingDefaults(ctx)
	if err != nil {
		return nil, err
	}
	maps.Copy(out, values)
	return out, nil
}

// applyCreateSettings puts the values chosen for a new chat over the defaults it
// copies. Other settings are refused: they have fields of their own.
func (m *Manager) applyCreateSettings(ctx context.Context, defaults, chosen map[string]any) error {
	own := map[string]any{}
	for key, value := range chosen {
		_, copied := defaults[key]
		switches := key == SettingTogglesInstructions || key == SettingTogglesLoreEntries
		if !copied && !switches || key == SettingConnectionID {
			return apperr.Validation("invalid chat creation", "settings."+key+": not a setting to choose for a new chat")
		}
		parsed, err := m.normalizeSettingValue(key, value)
		if err != nil {
			return err
		}
		own[key] = parsed
	}
	if err := m.validateConnectionRefSettings(ctx, own, nil); err != nil {
		return err
	}
	maps.Copy(defaults, own)
	return nil
}

type preparedCreate struct {
	chatType     string
	defaults     map[string]any
	name         string
	universeID   string
	scenario     string
	connectionID string
	refs         []string
	loreRefs     []string
	greetings    []string
	greetingIdx  int
	displayName  string
	universeLore bool
	party        []string
	persona      *string
}

// prepareCreate validates all creation references before any chat storage is
// touched.
func (m *Manager) prepareCreate(ctx context.Context, in CreateInput) (preparedCreate, error) {
	name := strings.TrimSpace(in.Name)
	if name == "" {
		return preparedCreate{}, apperr.Validation("chat name is required", "name")
	}
	chatType := strings.TrimSpace(in.Type)
	if chatType != "" && chatType != TypeStory && chatType != TypeParty {
		return preparedCreate{}, apperr.Validation("invalid chat creation", "type: must be story or party")
	}
	universeID := strings.TrimSpace(in.UniverseID)
	scenario := strings.TrimSpace(in.Scenario)
	connID := strings.TrimSpace(in.ConnectionID)
	// Creation snapshots materialize effective profile defaults merged with
	// caller refs (profile defaults first, deduped); later profile edits never
	// rewrite an existing chat.
	profilePB, err := m.promptbookDefaults(ctx)
	if err != nil {
		return preparedCreate{}, err
	}
	refs := vals.NormalizeRefs(append(append([]string{}, profilePB...), in.PromptbookRefs...))
	profileLore, err := m.lorebookDefaults(ctx)
	if err != nil {
		return preparedCreate{}, err
	}
	loreRefs := vals.NormalizeRefs(append(append([]string{}, profileLore...), in.LorebookRefs...))

	defaults, err := m.settingDefaults(ctx)
	if err != nil {
		return preparedCreate{}, err
	}
	if err := m.applyCreateSettings(ctx, defaults, in.Settings); err != nil {
		return preparedCreate{}, err
	}

	var info UniverseInfo
	var resolved bool
	if universeID != "" {
		var err error
		info, resolved, err = m.resolveUniverse(ctx, universeID)
		if err != nil {
			return preparedCreate{}, err
		}
		if !resolved {
			return preparedCreate{}, apperr.Validation("invalid chat creation", "universe_id: universe not found")
		}
	}
	greetings := []string{}
	if scenario != "" {
		if universeID == "" {
			return preparedCreate{}, apperr.Validation("invalid chat creation", "scenario requires universe_id")
		}
		found := false
		for _, sc := range info.Scenarios {
			if sc.Name == scenario {
				greetings = append([]string{}, sc.Greetings...)
				found = true
				break
			}
		}
		if !found {
			return preparedCreate{}, apperr.Validation("invalid chat creation", "scenario: scenario not found in universe card")
		}
	}
	if connID != "" {
		ok, err := m.connectionExists(ctx, connID)
		if err != nil {
			return preparedCreate{}, err
		}
		if !ok {
			return preparedCreate{}, apperr.Validation("invalid chat creation", "connection_id: connection not found")
		}
		if err := m.chatConnectionTypeError(ctx, connID, SettingConnectionID, "invalid chat creation"); err != nil {
			return preparedCreate{}, err
		}
	}
	for _, ref := range refs {
		ok, err := m.promptbookExists(ctx, ref)
		if err != nil {
			return preparedCreate{}, err
		}
		if !ok {
			return preparedCreate{}, apperr.Validation("invalid chat creation", "promptbook.refs: promptbook entry not found")
		}
	}
	for _, ref := range loreRefs {
		ok, err := m.lorebookExists(ctx, ref)
		if err != nil {
			return preparedCreate{}, err
		}
		if !ok {
			return preparedCreate{}, apperr.Validation("invalid chat creation", "lorebook.refs: lorebook not found")
		}
	}
	idx := 0
	if in.GreetingIndex != nil {
		idx = *in.GreetingIndex
	}
	if idx < 0 {
		return preparedCreate{}, apperr.Validation("invalid chat creation", "greeting_index must be >= 0")
	}
	if len(greetings) == 0 {
		if idx != 0 {
			return preparedCreate{}, apperr.Validation("invalid chat creation", "greeting_index out of range")
		}
	} else if idx >= len(greetings) {
		return preparedCreate{}, apperr.Validation("invalid chat creation", "greeting_index out of range")
	}
	universeLore := !info.LorebookDefaultOff
	if in.UniverseLorebook != nil {
		universeLore = *in.UniverseLorebook
	}
	return preparedCreate{
		chatType:     chatType,
		defaults:     defaults,
		name:         name,
		universeID:   universeID,
		scenario:     scenario,
		connectionID: connID,
		refs:         refs,
		loreRefs:     loreRefs,
		greetings:    greetings,
		greetingIdx:  idx,
		displayName:  info.DisplayName,
		universeLore: universeLore,
		party:        vals.NormalizeRefs(in.PartyCharacterIDs),
		persona:      in.UserCharacterID,
	}, nil
}

// CheckCreate reports whether Create would refuse the input, without writing.
func (m *Manager) CheckCreate(ctx context.Context, in CreateInput) error {
	_, err := m.prepareCreate(ctx, in)
	return err
}

// Create validates all references, creates the chat database with its
// creation-snapshot settings, runs InitChat hooks and writes the initial
// greeting row (when the selected scenario has greetings) in the same
// transaction, and inserts the profile chat registry row. A failure after the chat files are
// created removes them; brand-new chat creation publishes no change because no
// cache state exists yet.
func (m *Manager) Create(ctx context.Context, in CreateInput) (Chat, error) {
	prepared, err := m.prepareCreate(ctx, in)
	if err != nil {
		return Chat{}, err
	}
	now := m.nowMs()
	chatID := newOpaqueChatID()
	chat := Chat{ID: chatID, Name: prepared.name, CreatedAt: now, UpdatedAt: now, Revision: 1, ActiveAt: now}

	sess, err := m.store.Acquire(ctx, chatID)
	if err != nil {
		return Chat{}, err
	}
	writeErr := sess.DB.Write(ctx, func(tx storage.Tx) error {
		values := map[string]any{
			SettingUniverseID:      prepared.universeID,
			SettingScenario:        prepared.scenario,
			SettingPromptbookRefs:  prepared.refs,
			SettingLorebookRefs:    prepared.loreRefs,
			SettingGreetings:       prepared.greetings,
			SettingGreetingIndex:   prepared.greetingIdx,
			SettingTogglesLorebook: map[string]bool{LorebookToggleUniverse: prepared.universeLore},
		}
		for key, value := range prepared.defaults {
			values[key] = value
		}
		if prepared.connectionID != "" {
			values[SettingConnectionID] = prepared.connectionID
		}
		if prepared.chatType == TypeParty {
			values[SettingChatType] = TypeParty
		}
		if err := insertSettingsRowTx(ctx, tx, values, now); err != nil {
			return err
		}
		for _, hook := range m.hooks.InitChat {
			if hook == nil {
				continue
			}
			if err := hook(ctx, tx); err != nil {
				return err
			}
		}
		if m.hooks.InitParty != nil {
			if err := m.hooks.InitParty(ctx, tx, prepared.persona, prepared.party); err != nil {
				return err
			}
		}
		if len(prepared.greetings) > 0 {
			text, err := m.expandGreetingTx(ctx, tx, prepared.greetings[prepared.greetingIdx], prepared.displayName)
			if err != nil {
				return err
			}
			pos, err := m.alloc.Next(ctx, tx, nil)
			if err != nil {
				return err
			}
			greeting := Row{
				ID:        library.NewID(),
				Position:  pos,
				Role:      "assistant",
				Author:    prepared.displayName,
				Text:      text,
				Origin:    "greeting",
				Meta:      RowMeta{Phase: "greeting"},
				CreatedAt: now,
				UpdatedAt: now,
				Revision:  1,
			}
			if err := m.insertRowTx(ctx, tx, greeting); err != nil {
				return err
			}
		}
		return nil
	})
	sess.Release()
	if writeErr != nil {
		cleanupErr := m.store.Delete(context.WithoutCancel(ctx), chatID)
		if cleanupErr != nil {
			return Chat{}, errors.Join(writeErr, fmt.Errorf("chat: cleanup failed create %q: %w", chatID, cleanupErr))
		}
		return Chat{}, writeErr
	}

	if insertErr := m.insertChat(ctx, chat); insertErr != nil {
		cleanupErr := m.store.Delete(context.WithoutCancel(ctx), chatID)
		if cleanupErr != nil {
			return Chat{}, errors.Join(insertErr, fmt.Errorf("chat: cleanup failed create %q: %w", chatID, cleanupErr))
		}
		return Chat{}, insertErr
	}
	return chat, nil
}

// insertChat registers a chat whose database is complete.
func (m *Manager) insertChat(ctx context.Context, chat Chat) error {
	err := m.profileDB.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx,
			`INSERT INTO chat (id, name, created_at, updated_at, revision, active_at) VALUES (?, ?, ?, ?, ?, ?)`,
			chat.ID, chat.Name, chat.CreatedAt, chat.UpdatedAt, chat.Revision, chat.UpdatedAt)
		return err
	})
	if errors.Is(err, storage.ErrConstraint) {
		return apperr.Conflict("chat id conflict", nil)
	}
	return err
}

// Update renames a chat with revision CAS on the profile registry row.
func (m *Manager) Update(ctx context.Context, id string, expectedRevision int64, name string) (Chat, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return Chat{}, apperr.Validation("chat name is required", "name")
	}
	if _, err := m.store.Path(id); err != nil {
		return Chat{}, err
	}
	m.registryMu.Lock()
	defer m.registryMu.Unlock()
	var out Chat
	err := m.profileDB.Write(ctx, func(tx storage.Tx) error {
		current, err := m.getChatTx(ctx, tx, id)
		if err != nil {
			return err
		}
		if current.Revision != expectedRevision {
			return apperr.Conflict("chat revision conflict", current)
		}
		now := m.nowMs()
		matched, err := storage.ExecCAS(ctx, tx,
			`UPDATE chat SET name = ?, updated_at = ?, active_at = ?, revision = ? WHERE id = ? AND revision = ?`,
			name, now, now, current.Revision+1, current.ID, expectedRevision)
		if err != nil {
			return err
		}
		if !matched {
			fresh, gerr := m.getChatTx(ctx, tx, current.ID)
			if gerr != nil {
				return gerr
			}
			return apperr.Conflict("chat revision conflict", fresh)
		}
		updated := current
		updated.Name = name
		updated.UpdatedAt = now
		updated.ActiveAt = now
		updated.Revision = current.Revision + 1
		out = updated
		return nil
	})
	if err != nil {
		return Chat{}, err
	}
	return out, nil
}

// Delete removes a chat. Profile registry Update/Delete mutations serialize on
// the manager registry mutex so a concurrent rename cannot invalidate the
// profile CAS after files are removed. Delete requires the registry row and
// matching revision, refuses while a live action is registered on the chat
// (409 naming the live action/job), deletes the chat database files (idempotent when absent), then
// CAS-deletes the profile registry row. DeleteChat hooks run after the files
// are deleted and before the registry CAS, in registration order; a hook error
// returns immediately and leaves the registry row retryable (the missing-files
// retry path still reaches the hooks because Store.Delete is idempotent).
// DeleteChatTx hooks run inside the profile registry write transaction after
// the CAS delete matches, in registration order; a hook error rolls back the
// registry deletion and returns the error, leaving the delete retryable. A
// profile CAS failure after file deletion returns a typed conflict, leaves the
// registry row retryable (the missing-files retry path deletes it), and
// publishes nothing. In-memory stage state drops only after the profile delete
// completes; then ChangeDeleted publishes with empty OldestTouched/RefID and
// AfterDeleteChat hooks run (notification-only, cannot fail the delete).
func (m *Manager) Delete(ctx context.Context, id string, expectedRevision int64) error {
	if _, err := m.store.Path(id); err != nil {
		return err
	}
	m.registryMu.Lock()
	defer m.registryMu.Unlock()

	current, err := m.getChat(ctx, id)
	if err != nil {
		return err
	}
	if current.Revision != expectedRevision {
		return apperr.Conflict("chat revision conflict", current)
	}

	sess, aerr := AcquireExisting(ctx, m.store, id)
	if aerr == nil {
		if err := m.checkLiveAction(ctx, id); err != nil {
			sess.Release()
			return err
		}
		sess.Release()
	} else if Skip(id, aerr) {
		// The data files are already gone (retry path) or cannot be read.
		if err := m.checkLiveAction(ctx, id); err != nil {
			return err
		}
	} else {
		return aerr
	}

	if err := m.store.Delete(ctx, id); err != nil {
		return err
	}
	for _, hook := range m.hooks.DeleteChat {
		if hook == nil {
			continue
		}
		if err := hook(ctx, id); err != nil {
			return err
		}
	}
	err = m.profileDB.Write(ctx, func(tx storage.Tx) error {
		fresh, err := m.getChatTx(ctx, tx, id)
		if err != nil {
			return err
		}
		if fresh.Revision != expectedRevision {
			return apperr.Conflict("chat revision conflict", fresh)
		}
		matched, err := storage.ExecCAS(ctx, tx, `DELETE FROM chat WHERE id = ? AND revision = ?`, id, expectedRevision)
		if err != nil {
			return err
		}
		if !matched {
			again, gerr := m.getChatTx(ctx, tx, id)
			if gerr != nil {
				return gerr
			}
			return apperr.Conflict("chat revision conflict", again)
		}
		for _, hook := range m.hooks.DeleteChatTx {
			if hook == nil {
				continue
			}
			if err := hook(ctx, tx, id); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	m.dropChatState(id)
	m.publish(scroll.Change{ChatID: id, Kind: scroll.ChangeDeleted})
	for _, hook := range m.hooks.AfterDeleteChat {
		if hook == nil {
			continue
		}
		hook(ctx, id)
	}
	return nil
}
