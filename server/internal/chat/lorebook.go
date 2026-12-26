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

// ChatLorebook is one chat-scope (G1) lorebook.
type ChatLorebook struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	CreatedAt int64  `json:"created_at"`
	UpdatedAt int64  `json:"updated_at"`
	Revision  int64  `json:"revision"`
}

// ChatLorebookEntry is one entry in a chat lorebook.
type ChatLorebookEntry struct {
	ID        string          `json:"id"`
	BookID    string          `json:"book_id"`
	Key       string          `json:"key"`
	Position  int             `json:"position"`
	Spec      json.RawMessage `json:"spec"`
	CreatedAt int64           `json:"created_at"`
	UpdatedAt int64           `json:"updated_at"`
	Revision  int64           `json:"revision"`
}

// LorebookEntryInput is the create/update surface for a chat lorebook entry.
// Position is stored as provided.
type LorebookEntryInput struct {
	Key      string
	Position int
	Spec     json.RawMessage
}

// LoreEntryView is the shared W3 lore read view for chat G1 entries (matching
// the profile managers' view shape). IDs are sequential starting at 1 across
// books ordered by (name, id), entries ordered by (position, id).
type LoreEntryView struct {
	ID       int64           `json:"id"`
	Home     string          `json:"home"`
	BookID   string          `json:"book_id"`
	BookName string          `json:"book_name"`
	Key      string          `json:"key"`
	Position int             `json:"position"`
	Spec     json.RawMessage `json:"spec"`
	Ref      string          `json:"-"`
}

const (
	chatBookColumns  = `SELECT id, name, created_at, updated_at, revision FROM chat_lorebook`
	chatEntryColumns = `SELECT id, book_id, entry_key, position, spec_json, created_at, updated_at, revision FROM chat_lorebook_entry`
)

func scanChatBook(row storage.Row) (ChatLorebook, error) {
	var b ChatLorebook
	if err := row.Scan(&b.ID, &b.Name, &b.CreatedAt, &b.UpdatedAt, &b.Revision); err != nil {
		return ChatLorebook{}, err
	}
	return b, nil
}

func scanChatEntry(row storage.Row) (ChatLorebookEntry, error) {
	var (
		e        ChatLorebookEntry
		specJSON string
	)
	if err := row.Scan(&e.ID, &e.BookID, &e.Key, &e.Position, &specJSON, &e.CreatedAt, &e.UpdatedAt, &e.Revision); err != nil {
		return ChatLorebookEntry{}, err
	}
	e.Spec = json.RawMessage(append([]byte(nil), specJSON...))
	return e, nil
}

func (m *Manager) listBooksTx(ctx context.Context, tx storage.Tx) ([]ChatLorebook, error) {
	rows, err := tx.Query(ctx, chatBookColumns+` ORDER BY name ASC, id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ChatLorebook{}
	for rows.Next() {
		b, err := scanChatBook(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	return out, rows.Err()
}

func (m *Manager) getBookTx(ctx context.Context, tx storage.Tx, bookID string) (ChatLorebook, error) {
	b, err := scanChatBook(tx.QueryRow(ctx, chatBookColumns+` WHERE id = ?`, strings.TrimSpace(bookID)))
	if errors.Is(err, storage.ErrNoRows) {
		return ChatLorebook{}, apperr.NotFound("chat lorebook not found")
	}
	if err != nil {
		return ChatLorebook{}, err
	}
	return b, nil
}

func (m *Manager) getBookByNameTx(ctx context.Context, tx storage.Tx, name string) (ChatLorebook, error) {
	b, err := scanChatBook(tx.QueryRow(ctx, chatBookColumns+` WHERE name = ?`, name))
	if errors.Is(err, storage.ErrNoRows) {
		return ChatLorebook{}, apperr.NotFound("chat lorebook not found")
	}
	if err != nil {
		return ChatLorebook{}, err
	}
	return b, nil
}

func (m *Manager) insertBookTx(ctx context.Context, tx storage.Tx, name string, now int64) (ChatLorebook, error) {
	if existing, err := m.getBookByNameTx(ctx, tx, name); err == nil {
		return ChatLorebook{}, apperr.Conflict(fmt.Sprintf("chat lorebook %q already exists", name), existing)
	} else if !apperr.Is(err, apperr.CodeNotFound) {
		return ChatLorebook{}, err
	}
	book := ChatLorebook{ID: library.NewID(), Name: name, CreatedAt: now, UpdatedAt: now, Revision: 1}
	if _, err := tx.Exec(ctx,
		`INSERT INTO chat_lorebook (id, name, created_at, updated_at, revision) VALUES (?, ?, ?, ?, ?)`,
		book.ID, book.Name, book.CreatedAt, book.UpdatedAt, book.Revision); err != nil {
		if errors.Is(err, storage.ErrConstraint) {
			if existing, gerr := m.getBookByNameTx(ctx, tx, name); gerr == nil {
				return ChatLorebook{}, apperr.Conflict(fmt.Sprintf("chat lorebook %q already exists", name), existing)
			}
			return ChatLorebook{}, apperr.Conflict(fmt.Sprintf("chat lorebook %q already exists", name), nil)
		}
		return ChatLorebook{}, err
	}
	return book, nil
}

func (m *Manager) listEntriesTx(ctx context.Context, tx storage.Tx, bookID string) ([]ChatLorebookEntry, error) {
	rows, err := tx.Query(ctx, chatEntryColumns+` WHERE book_id = ? ORDER BY position ASC, id ASC`, bookID)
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

func (m *Manager) getEntryTx(ctx context.Context, tx storage.Tx, bookID, entryID string) (ChatLorebookEntry, error) {
	e, err := scanChatEntry(tx.QueryRow(ctx,
		chatEntryColumns+` WHERE id = ? AND book_id = ?`, strings.TrimSpace(entryID), strings.TrimSpace(bookID)))
	if errors.Is(err, storage.ErrNoRows) {
		return ChatLorebookEntry{}, apperr.NotFound("chat lorebook entry not found")
	}
	if err != nil {
		return ChatLorebookEntry{}, err
	}
	return e, nil
}

func (m *Manager) getEntryByKeyTx(ctx context.Context, tx storage.Tx, bookID, key string) (ChatLorebookEntry, error) {
	e, err := scanChatEntry(tx.QueryRow(ctx,
		chatEntryColumns+` WHERE book_id = ? AND entry_key = ?`, bookID, key))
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
		`INSERT INTO chat_lorebook_entry (id, book_id, entry_key, position, spec_json, created_at, updated_at, revision)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		e.ID, e.BookID, e.Key, e.Position, string(e.Spec), e.CreatedAt, e.UpdatedAt, e.Revision)
	if err != nil {
		if errors.Is(err, storage.ErrConstraint) {
			if current, gerr := m.getEntryByKeyTx(ctx, tx, e.BookID, e.Key); gerr == nil {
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

// syncStarredEnabledTx keeps chat-scope starred note references synced to the
// underlying entry spec enabled value.
func (m *Manager) syncStarredEnabledTx(ctx context.Context, tx storage.Tx, bookID, entryID string, enabled bool, now int64) error {
	_, err := tx.Exec(ctx,
		`UPDATE starred_note SET enabled = ?, updated_at = ?, revision = revision + 1
		 WHERE book_scope = 'chat' AND book_id = ? AND entry_id = ? AND enabled <> ?`,
		enabled, now, bookID, entryID, enabled)
	return err
}

// ListLorebooks returns chat lorebooks ordered by (name, id).
func (m *Manager) ListLorebooks(ctx context.Context, chatID string) ([]ChatLorebook, error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return nil, err
	}
	defer sess.Release()
	var out []ChatLorebook
	err = sess.DB.Read(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.listBooksTx(ctx, tx)
		return err
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// GetLorebook returns one chat lorebook and its entries ordered by
// (position, id).
func (m *Manager) GetLorebook(ctx context.Context, chatID, bookID string) (ChatLorebook, []ChatLorebookEntry, error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return ChatLorebook{}, nil, err
	}
	defer sess.Release()
	var book ChatLorebook
	var entries []ChatLorebookEntry
	err = sess.DB.Read(ctx, func(tx storage.Tx) error {
		var err error
		book, err = m.getBookTx(ctx, tx, bookID)
		if err != nil {
			return err
		}
		entries, err = m.listEntriesTx(ctx, tx, book.ID)
		return err
	})
	if err != nil {
		return ChatLorebook{}, nil, err
	}
	return book, entries, nil
}

// LorebookEntrySpecs returns the entry specs of every lorebook of the chat, or
// only of bookID when it is set, by book id.
func (m *Manager) LorebookEntrySpecs(ctx context.Context, chatID, bookID string) (map[string][]json.RawMessage, error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return nil, err
	}
	defer sess.Release()
	var out map[string][]json.RawMessage
	err = sess.DB.Read(ctx, func(tx storage.Tx) error {
		var err error
		out, err = library.EntrySpecs(ctx, tx, `SELECT book_id, spec_json FROM chat_lorebook_entry`, bookID)
		return err
	})
	return out, err
}

// CreateLorebook inserts a chat lorebook; duplicate names conflict with the
// current book. Publishes ChangeLorebook Added for the book.
func (m *Manager) CreateLorebook(ctx context.Context, chatID, name string) (ChatLorebook, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return ChatLorebook{}, apperr.Validation("chat lorebook name is required", "name")
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return ChatLorebook{}, err
	}
	defer sess.Release()
	now := m.nowMs()
	var out ChatLorebook
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.insertBookTx(ctx, tx, name, now)
		return err
	})
	if err != nil {
		return ChatLorebook{}, err
	}
	m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeLorebook, RefID: out.ID, Action: scroll.LorebookAdded})
	return out, nil
}

// UpdateLorebook renames a chat lorebook with revision CAS.
func (m *Manager) UpdateLorebook(ctx context.Context, chatID, bookID string, expectedRevision int64, name string) (ChatLorebook, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return ChatLorebook{}, apperr.Validation("chat lorebook name is required", "name")
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return ChatLorebook{}, err
	}
	defer sess.Release()
	now := m.nowMs()
	var out ChatLorebook
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		current, err := m.getBookTx(ctx, tx, bookID)
		if err != nil {
			return err
		}
		if current.Revision != expectedRevision {
			return apperr.Conflict("chat lorebook revision conflict", current)
		}
		if name != current.Name {
			if other, gerr := m.getBookByNameTx(ctx, tx, name); gerr == nil && other.ID != current.ID {
				return apperr.Conflict(fmt.Sprintf("chat lorebook %q already exists", name), other)
			} else if gerr != nil && !apperr.Is(gerr, apperr.CodeNotFound) {
				return gerr
			}
		}
		matched, err := storage.ExecCAS(ctx, tx,
			`UPDATE chat_lorebook SET name = ?, updated_at = ?, revision = revision + 1
			 WHERE id = ? AND revision = ?`,
			name, now, current.ID, expectedRevision)
		if err != nil {
			if errors.Is(err, storage.ErrConstraint) {
				if other, gerr := m.getBookByNameTx(ctx, tx, name); gerr == nil {
					return apperr.Conflict(fmt.Sprintf("chat lorebook %q already exists", name), other)
				}
				return apperr.Conflict(fmt.Sprintf("chat lorebook %q already exists", name), nil)
			}
			return err
		}
		if !matched {
			fresh, gerr := m.getBookTx(ctx, tx, current.ID)
			if gerr != nil {
				return gerr
			}
			return apperr.Conflict("chat lorebook revision conflict", fresh)
		}
		current.Name = name
		current.UpdatedAt = now
		current.Revision = current.Revision + 1
		out = current
		return nil
	})
	if err != nil {
		return ChatLorebook{}, err
	}
	m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeLorebook, RefID: out.ID, Action: scroll.LorebookUpdated})
	return out, nil
}

// DeleteLorebook deletes a chat lorebook and cascades its entries with revision
// CAS. Starred notes that referenced deleted entries remain listed as missing
// references.
func (m *Manager) DeleteLorebook(ctx context.Context, chatID, bookID string, expectedRevision int64) error {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	defer sess.Release()
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		current, err := m.getBookTx(ctx, tx, bookID)
		if err != nil {
			return err
		}
		if current.Revision != expectedRevision {
			return apperr.Conflict("chat lorebook revision conflict", current)
		}
		if _, err := tx.Exec(ctx, `DELETE FROM chat_lorebook_entry WHERE book_id = ?`, current.ID); err != nil {
			return err
		}
		matched, err := storage.ExecCAS(ctx, tx, `DELETE FROM chat_lorebook WHERE id = ? AND revision = ?`, current.ID, expectedRevision)
		if err != nil {
			return err
		}
		if !matched {
			fresh, gerr := m.getBookTx(ctx, tx, current.ID)
			if gerr != nil {
				return gerr
			}
			return apperr.Conflict("chat lorebook revision conflict", fresh)
		}
		return nil
	})
	if err != nil {
		return err
	}
	m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeLorebook, RefID: bookID, Action: scroll.LorebookDeleted})
	return nil
}

// CreateLorebookEntry inserts one entry into a chat lorebook. The key is
// trimmed and non-blank; the spec is validated and canonicalized through the
// lore normalize hook.
func (m *Manager) CreateLorebookEntry(ctx context.Context, chatID, bookID string, in LorebookEntryInput) (ChatLorebookEntry, error) {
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
		book, err := m.getBookTx(ctx, tx, bookID)
		if err != nil {
			return err
		}
		if existing, gerr := m.getEntryByKeyTx(ctx, tx, book.ID, key); gerr == nil {
			return apperr.Conflict(fmt.Sprintf("chat lorebook entry %q already exists", key), existing)
		} else if !apperr.Is(gerr, apperr.CodeNotFound) {
			return gerr
		}
		entry := ChatLorebookEntry{
			ID:        library.NewID(),
			BookID:    book.ID,
			Key:       key,
			Position:  in.Position,
			Spec:      spec,
			CreatedAt: now,
			UpdatedAt: now,
			Revision:  1,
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
// CAS and keeps chat-scope starred note enabled state synced to the spec.
func (m *Manager) UpdateLorebookEntry(ctx context.Context, chatID, bookID, entryID string, expectedRevision int64, in LorebookEntryInput) (ChatLorebookEntry, error) {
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
		book, err := m.getBookTx(ctx, tx, bookID)
		if err != nil {
			return err
		}
		current, err := m.getEntryTx(ctx, tx, book.ID, entryID)
		if err != nil {
			return err
		}
		if current.Revision != expectedRevision {
			return apperr.Conflict("chat lorebook entry revision conflict", current)
		}
		if key != current.Key {
			if other, gerr := m.getEntryByKeyTx(ctx, tx, book.ID, key); gerr == nil && other.ID != current.ID {
				return apperr.Conflict(fmt.Sprintf("chat lorebook entry %q already exists", key), other)
			} else if gerr != nil && !apperr.Is(gerr, apperr.CodeNotFound) {
				return gerr
			}
		}
		matched, err := storage.ExecCAS(ctx, tx,
			`UPDATE chat_lorebook_entry
			 SET entry_key = ?, position = ?, spec_json = ?, updated_at = ?, revision = revision + 1
			 WHERE id = ? AND revision = ?`,
			key, in.Position, string(spec), now, current.ID, expectedRevision)
		if err != nil {
			if errors.Is(err, storage.ErrConstraint) {
				if other, gerr := m.getEntryByKeyTx(ctx, tx, book.ID, key); gerr == nil {
					return apperr.Conflict(fmt.Sprintf("chat lorebook entry %q already exists", key), other)
				}
				return apperr.Conflict(fmt.Sprintf("chat lorebook entry %q already exists", key), nil)
			}
			return err
		}
		if !matched {
			fresh, gerr := m.getEntryTx(ctx, tx, book.ID, current.ID)
			if gerr != nil {
				return gerr
			}
			return apperr.Conflict("chat lorebook entry revision conflict", fresh)
		}
		if err := m.syncStarredEnabledTx(ctx, tx, book.ID, current.ID, enabled, now); err != nil {
			return err
		}
		current.Key = key
		current.Position = in.Position
		current.Spec = spec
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
// leaves starred note references intact (they show as missing until unstarred)
// and publishes ChangeLorebook Deleted.
func (m *Manager) DeleteLorebookEntry(ctx context.Context, chatID, bookID, entryID string, expectedRevision int64) error {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	defer sess.Release()
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		book, err := m.getBookTx(ctx, tx, bookID)
		if err != nil {
			return err
		}
		current, err := m.getEntryTx(ctx, tx, book.ID, entryID)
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
			fresh, gerr := m.getEntryTx(ctx, tx, book.ID, current.ID)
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

// ChatLoreEntriesTx returns all chat lore entries in the caller's chat
// transaction as sequential G1 lore views (books ordered by name, id; entries
// ordered by position, id).
func (m *Manager) ChatLoreEntriesTx(ctx context.Context, tx storage.Tx) ([]LoreEntryView, error) {
	books, err := m.listBooksTx(ctx, tx)
	if err != nil {
		return nil, err
	}
	out := []LoreEntryView{}
	nextID := int64(1)
	for _, book := range books {
		entries, err := m.listEntriesTx(ctx, tx, book.ID)
		if err != nil {
			return nil, err
		}
		nextID = appendLoreViews(&out, book, entries, nextID)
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

func appendLoreViews(out *[]LoreEntryView, book ChatLorebook, entries []ChatLorebookEntry, nextID int64) int64 {
	for _, e := range entries {
		*out = append(*out, LoreEntryView{
			ID:       nextID,
			Ref:      "chat:" + e.ID,
			Home:     lore.HomeChat,
			BookID:   book.ID,
			BookName: book.Name,
			Key:      e.Key,
			Position: e.Position,
			Spec:     e.Spec,
		})
		nextID++
	}
	return nextID
}
