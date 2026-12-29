package chat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

// LorebookToggleChat is the key of the chat's own lorebook in toggles.lorebook.
// Every chat has exactly one, from the start: the entries in its database.
const LorebookToggleChat = "chat"

// ChatLorebookEntry is one entry of the chat's lorebook.
type ChatLorebookEntry struct {
	ID       string          `json:"id"`
	Key      string          `json:"key"`
	Position int             `json:"position"`
	Spec     json.RawMessage `json:"spec"`
	// CharacterID is the character the entry is about, empty for none. While
	// that character is not in the party the entry is kept and not sent.
	CharacterID string `json:"character_id"`
	CreatedAt   int64  `json:"created_at"`
	UpdatedAt   int64  `json:"updated_at"`
	Revision    int64  `json:"revision"`
}

// LorebookEntryInput is the create/update surface for an entry of the chat's lorebook.
// Position is stored as provided.
type LorebookEntryInput struct {
	Key      string
	Position int
	Spec     json.RawMessage
	// CharacterID is the character the entry is about; empty for none.
	CharacterID string
}

// LoreEntryView is the shared lore read view for chat G1 entries (matching
// the profile managers' view shape). IDs are sequential starting at 1, in
// (position, id) order.
type LoreEntryView struct {
	ID       int64           `json:"id"`
	Home     string          `json:"home"`
	Key      string          `json:"key"`
	Position int             `json:"position"`
	Spec     json.RawMessage `json:"spec"`
	Ref      string          `json:"-"`
	Owner    string          `json:"-"`
}

const chatEntryColumns = `SELECT id, entry_key, position, spec_json, character_id, created_at, updated_at, revision FROM chat_lorebook_entry`

func scanChatEntry(row storage.Row) (ChatLorebookEntry, error) {
	var (
		e        ChatLorebookEntry
		specJSON string
	)
	if err := row.Scan(&e.ID, &e.Key, &e.Position, &specJSON, &e.CharacterID, &e.CreatedAt, &e.UpdatedAt, &e.Revision); err != nil {
		return ChatLorebookEntry{}, err
	}
	e.Spec = json.RawMessage(append([]byte(nil), specJSON...))
	return e, nil
}

func (m *Manager) listEntriesTx(ctx context.Context, tx storage.Tx) ([]ChatLorebookEntry, error) {
	rows, err := tx.Query(ctx, chatEntryColumns+` ORDER BY position ASC, id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ChatLorebookEntry{}
	for rows.Next() {
		e, err := scanChatEntry(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

func (m *Manager) getEntryTx(ctx context.Context, tx storage.Tx, entryID string) (ChatLorebookEntry, error) {
	e, err := scanChatEntry(tx.QueryRow(ctx, chatEntryColumns+` WHERE id = ?`, strings.TrimSpace(entryID)))
	if errors.Is(err, storage.ErrNoRows) {
		return ChatLorebookEntry{}, apperr.NotFound("chat lorebook entry not found")
	}
	if err != nil {
		return ChatLorebookEntry{}, err
	}
	return e, nil
}

func (m *Manager) getEntryByKeyTx(ctx context.Context, tx storage.Tx, key string) (ChatLorebookEntry, error) {
	e, err := scanChatEntry(tx.QueryRow(ctx, chatEntryColumns+` WHERE entry_key = ?`, key))
	if errors.Is(err, storage.ErrNoRows) {
		return ChatLorebookEntry{}, apperr.NotFound("chat lorebook entry not found")
	}
	if err != nil {
		return ChatLorebookEntry{}, err
	}
	return e, nil
}

func (m *Manager) insertEntryTx(ctx context.Context, tx storage.Tx, e ChatLorebookEntry) error {
	_, err := tx.Exec(ctx,
		`INSERT INTO chat_lorebook_entry (id, entry_key, position, spec_json, character_id, created_at, updated_at, revision)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		e.ID, e.Key, e.Position, string(e.Spec), e.CharacterID, e.CreatedAt, e.UpdatedAt, e.Revision)
	if err != nil {
		if errors.Is(err, storage.ErrConstraint) {
			if current, gerr := m.getEntryByKeyTx(ctx, tx, e.Key); gerr == nil {
				return apperr.Conflict(fmt.Sprintf("chat lorebook entry %q already exists", e.Key), current)
			}
			return apperr.Conflict(fmt.Sprintf("chat lorebook entry %q already exists", e.Key), nil)
		}
		return err
	}
	return nil
}

func decodeLoreSpec(raw json.RawMessage) (lore.Spec, error) {
	var spec lore.Spec
	if err := json.Unmarshal(raw, &spec); err != nil {
		return lore.Spec{}, err
	}
	return spec, nil
}

func effectiveSpecEnabled(spec lore.Spec) bool {
	if spec.Enabled == nil {
		return true
	}
	return *spec.Enabled
}

// syncStarredEnabledTx keeps chat-scope starred entry references synced to the
// underlying entry spec enabled value.
func (m *Manager) syncStarredEnabledTx(ctx context.Context, tx storage.Tx, entryID string, enabled bool, now int64) error {
	_, err := tx.Exec(ctx,
		`UPDATE starred_note SET enabled = ?, updated_at = ?, revision = revision + 1
		 WHERE book_scope = 'chat' AND entry_id = ? AND enabled <> ?`,
		enabled, now, entryID, enabled)
	return err
}

// LorebookEntries returns the entries of the chat's lorebook ordered by
// (position, id).
func (m *Manager) LorebookEntries(ctx context.Context, chatID string) ([]ChatLorebookEntry, error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return nil, err
	}
	defer sess.Release()
	var entries []ChatLorebookEntry
	err = sess.DB.Read(ctx, func(tx storage.Tx) error {
		var err error
		entries, err = m.listEntriesTx(ctx, tx)
		return err
	})
	return entries, err
}

// CreateLorebookEntry inserts one entry into the chat's lorebook. The key is
// trimmed and non-blank; the spec is validated and canonicalized through the
// lore normalize hook.
func (m *Manager) CreateLorebookEntry(ctx context.Context, chatID string, in LorebookEntryInput) (ChatLorebookEntry, error) {
	key := strings.TrimSpace(in.Key)
	if key == "" {
		return ChatLorebookEntry{}, apperr.Validation("chat lorebook entry key is required", "key")
	}
	spec, err := m.normalizeLoreSpec(key, in.Spec)
	if err != nil {
		return ChatLorebookEntry{}, err
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return ChatLorebookEntry{}, err
	}
	defer sess.Release()
	now := m.nowMs()
	var out ChatLorebookEntry
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		if existing, gerr := m.getEntryByKeyTx(ctx, tx, key); gerr == nil {
			return apperr.Conflict(fmt.Sprintf("chat lorebook entry %q already exists", key), existing)
		} else if !apperr.Is(gerr, apperr.CodeNotFound) {
			return gerr
		}
		entry := ChatLorebookEntry{
			ID:          library.NewID(),
			Key:         key,
			Position:    in.Position,
			Spec:        spec,
			CharacterID: strings.TrimSpace(in.CharacterID),
			CreatedAt:   now,
			UpdatedAt:   now,
			Revision:    1,
		}
		if err := m.insertEntryTx(ctx, tx, entry); err != nil {
			return err
		}
		out = entry
		return nil
	})
	if err != nil {
		return ChatLorebookEntry{}, err
	}
	m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeLorebook, RefID: out.ID, Action: scroll.LorebookAdded})
	return out, nil
}

// UpdateLorebookEntry replaces an entry's key, position, and spec with revision
// CAS and keeps chat-scope starred entry enabled state synced to the spec.
func (m *Manager) UpdateLorebookEntry(ctx context.Context, chatID, entryID string, expectedRevision int64, in LorebookEntryInput) (ChatLorebookEntry, error) {
	key := strings.TrimSpace(in.Key)
	if key == "" {
		return ChatLorebookEntry{}, apperr.Validation("chat lorebook entry key is required", "key")
	}
	spec, err := m.normalizeLoreSpec(key, in.Spec)
	if err != nil {
		return ChatLorebookEntry{}, err
	}
	loreSpec, err := decodeLoreSpec(spec)
	if err != nil {
		return ChatLorebookEntry{}, apperr.Internal(fmt.Errorf("chat lorebook: decode normalized spec: %w", err))
	}
	enabled := effectiveSpecEnabled(loreSpec)

	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return ChatLorebookEntry{}, err
	}
	defer sess.Release()
	now := m.nowMs()
	var out ChatLorebookEntry
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		current, err := m.getEntryTx(ctx, tx, entryID)
		if err != nil {
			return err
		}
		if current.Revision != expectedRevision {
			return apperr.Conflict("chat lorebook entry revision conflict", current)
		}
		if key != current.Key {
			if other, gerr := m.getEntryByKeyTx(ctx, tx, key); gerr == nil && other.ID != current.ID {
				return apperr.Conflict(fmt.Sprintf("chat lorebook entry %q already exists", key), other)
			} else if gerr != nil && !apperr.Is(gerr, apperr.CodeNotFound) {
				return gerr
			}
		}
		matched, err := storage.ExecCAS(ctx, tx,
			`UPDATE chat_lorebook_entry
			 SET entry_key = ?, position = ?, spec_json = ?, character_id = ?, updated_at = ?, revision = revision + 1
			 WHERE id = ? AND revision = ?`,
			key, in.Position, string(spec), strings.TrimSpace(in.CharacterID), now, current.ID, expectedRevision)
		if err != nil {
			if errors.Is(err, storage.ErrConstraint) {
				if other, gerr := m.getEntryByKeyTx(ctx, tx, key); gerr == nil {
					return apperr.Conflict(fmt.Sprintf("chat lorebook entry %q already exists", key), other)
				}
				return apperr.Conflict(fmt.Sprintf("chat lorebook entry %q already exists", key), nil)
			}
			return err
		}
		if !matched {
			fresh, gerr := m.getEntryTx(ctx, tx, current.ID)
			if gerr != nil {
				return gerr
			}
			return apperr.Conflict("chat lorebook entry revision conflict", fresh)
		}
		if err := m.syncStarredEnabledTx(ctx, tx, current.ID, enabled, now); err != nil {
			return err
		}
		current.Key = key
		current.Position = in.Position
		current.Spec = spec
		current.CharacterID = strings.TrimSpace(in.CharacterID)
		current.UpdatedAt = now
		current.Revision = current.Revision + 1
		out = current
		return nil
	})
	if err != nil {
		return ChatLorebookEntry{}, err
	}
	m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeLorebook, RefID: out.ID, Action: scroll.LorebookUpdated})
	return out, nil
}

// DeleteLorebookEntry deletes one chat lorebook entry with revision CAS. It
// leaves starred entry references intact (they show as missing until unstarred)
// and publishes ChangeLorebook Deleted.
func (m *Manager) DeleteLorebookEntry(ctx context.Context, chatID, entryID string, expectedRevision int64) error {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	defer sess.Release()
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		current, err := m.getEntryTx(ctx, tx, entryID)
		if err != nil {
			return err
		}
		if current.Revision != expectedRevision {
			return apperr.Conflict("chat lorebook entry revision conflict", current)
		}
		matched, err := storage.ExecCAS(ctx, tx, `DELETE FROM chat_lorebook_entry WHERE id = ? AND revision = ?`, current.ID, expectedRevision)
		if err != nil {
			return err
		}
		if !matched {
			fresh, gerr := m.getEntryTx(ctx, tx, current.ID)
			if gerr != nil {
				return gerr
			}
			return apperr.Conflict("chat lorebook entry revision conflict", fresh)
		}
		return nil
	})
	if err != nil {
		return err
	}
	m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeLorebook, RefID: entryID, Action: scroll.LorebookDeleted})
	return nil
}

// ChatLoreEntriesTx returns the entries of the chat's lorebook in the caller's
// chat transaction as sequential G1 lore views, ordered by (position, id).
func (m *Manager) ChatLoreEntriesTx(ctx context.Context, tx storage.Tx) ([]LoreEntryView, error) {
	entries, err := m.listEntriesTx(ctx, tx)
	if err != nil {
		return nil, err
	}
	out := make([]LoreEntryView, len(entries))
	for i, e := range entries {
		out[i] = LoreEntryView{
			ID:       int64(i + 1),
			Ref:      "chat:" + e.ID,
			Owner:    e.CharacterID,
			Home:     lore.HomeChat,
			Key:      e.Key,
			Position: e.Position,
			Spec:     e.Spec,
		}
	}
	return out, nil
}

// ChatLoreEntries returns all chat lore entries as shared G1 lore views.
func (m *Manager) ChatLoreEntries(ctx context.Context, chatID string) ([]LoreEntryView, error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return nil, err
	}
	defer sess.Release()
	var out []LoreEntryView
	err = sess.DB.Read(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.ChatLoreEntriesTx(ctx, tx)
		return err
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}
