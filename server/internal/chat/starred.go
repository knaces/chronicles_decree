package chat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

// NotesBookName is the chat lorebook lazily created for quick notes.
const NotesBookName = "Notes"

// StarredNote is a chat-scope reference to a chat or profile lorebook entry.
// Title and Text always reflect the underlying entry (missing/invalid yields
// empty values) and are derived on read.
type StarredNote struct {
	ID         string `json:"id"`
	EntryID    string `json:"entry_id"`
	LorebookID string `json:"lorebook_id"`
	BookScope  string `json:"book_scope"`
	Position   int    `json:"position"`
	Enabled    bool   `json:"enabled"`
	Comment    string `json:"comment"`
	Title      string `json:"title"`
	Text       string `json:"text"`
	Missing    bool   `json:"missing"`
	CreatedAt  int64  `json:"created_at"`
	UpdatedAt  int64  `json:"updated_at"`
	Revision   int64  `json:"revision"`
}

// StarredCreateInput is the starred note creation surface. An empty EntryID
// creates a quick note (Title/Text become a transient ignore-budget always-on
// entry in the Notes chat lorebook); a non-empty EntryID attaches an existing
// chat/profile entry as a reference only.
type StarredCreateInput struct {
	// ID is chosen by a client that may send a quick note again, such as one
	// typed without a connection; empty lets the server choose.
	ID         string
	EntryID    string
	LorebookID string
	BookScope  string
	Title      string
	Text       string
	Comment    string
	Position   *int
	Enabled    *bool
}

// StarredPatch is the partial update surface for a starred note (nil fields
// unchanged). ToLorebook names a chat lorebook to move a quick note into, where
// it follows normal lore defaults instead of the quick note ones.
type StarredPatch struct {
	Title      *string
	Text       *string
	Comment    *string
	Position   *int
	Enabled    *bool
	ToLorebook string
}

// quickNoteName names a quick note its user gave none; later ones count up.
const quickNoteName = "Note"

var clientNoteID = regexp.MustCompile(`^[A-Za-z0-9-]{8,64}$`)

const starredColumns = `SELECT id, entry_id, book_id, book_scope, position, enabled, comment,
	created_at, updated_at, revision FROM starred_note`

func scanStarredNote(row storage.Row) (StarredNote, error) {
	var (
		n       StarredNote
		enabled int
	)
	if err := row.Scan(&n.ID, &n.EntryID, &n.LorebookID, &n.BookScope, &n.Position,
		&enabled, &n.Comment, &n.CreatedAt, &n.UpdatedAt, &n.Revision); err != nil {
		return StarredNote{}, err
	}
	n.Enabled = enabled != 0
	return n, nil
}

func (m *Manager) nextNotePositionTx(ctx context.Context, tx storage.Tx) (int, error) {
	var maxPos int
	if err := tx.QueryRow(ctx, `SELECT COALESCE(MAX(position), -1) FROM starred_note`).Scan(&maxPos); err != nil {
		return 0, err
	}
	return maxPos + 1, nil
}

func (m *Manager) nextEntryPositionTx(ctx context.Context, tx storage.Tx, bookID string) (int, error) {
	var maxPos int
	if err := tx.QueryRow(ctx, `SELECT COALESCE(MAX(position), -1) FROM chat_lorebook_entry WHERE book_id = ?`, bookID).Scan(&maxPos); err != nil {
		return 0, err
	}
	return maxPos + 1, nil
}

func (m *Manager) listNotesTx(ctx context.Context, tx storage.Tx) ([]StarredNote, error) {
	rows, err := tx.Query(ctx, starredColumns+` ORDER BY position ASC, id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []StarredNote{}
	for rows.Next() {
		n, err := scanStarredNote(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, n)
	}
	return out, rows.Err()
}

func (m *Manager) getNoteTx(ctx context.Context, tx storage.Tx, noteID string) (StarredNote, error) {
	n, err := scanStarredNote(tx.QueryRow(ctx, starredColumns+` WHERE id = ?`, strings.TrimSpace(noteID)))
	if errors.Is(err, storage.ErrNoRows) {
		return StarredNote{}, apperr.NotFound("starred note not found")
	}
	if err != nil {
		return StarredNote{}, err
	}
	return n, nil
}

func (m *Manager) getNoteByRefTx(ctx context.Context, tx storage.Tx, scope, bookID, entryID string) (StarredNote, error) {
	n, err := scanStarredNote(tx.QueryRow(ctx,
		starredColumns+` WHERE book_scope = ? AND book_id = ? AND entry_id = ?`, scope, bookID, entryID))
	if errors.Is(err, storage.ErrNoRows) {
		return StarredNote{}, apperr.NotFound("starred note not found")
	}
	if err != nil {
		return StarredNote{}, err
	}
	return n, nil
}

func (m *Manager) insertNoteTx(ctx context.Context, tx storage.Tx, n StarredNote) error {
	enabled := 0
	if n.Enabled {
		enabled = 1
	}
	_, err := tx.Exec(ctx,
		`INSERT INTO starred_note (id, entry_id, book_id, book_scope, position, enabled, comment, created_at, updated_at, revision)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		n.ID, n.EntryID, n.LorebookID, n.BookScope, n.Position, enabled, n.Comment,
		n.CreatedAt, n.UpdatedAt, n.Revision)
	if err != nil {
		if errors.Is(err, storage.ErrConstraint) {
			if current, gerr := m.getNoteByRefTx(ctx, tx, n.BookScope, n.LorebookID, n.EntryID); gerr == nil {
				derived, derr := m.deriveNoteTx(ctx, tx, current)
				if derr == nil {
					return apperr.Conflict("starred note already exists", derived)
				}
				return apperr.Conflict("starred note already exists", current)
			}
			return apperr.Conflict("starred note already exists", nil)
		}
		return err
	}
	return nil
}

// deriveNoteTx fills Title/Text/Missing from the underlying chat entry or
// profile hook inside the caller's transaction. A dangling pin resolves
// Missing with empty Title/Text.
func (m *Manager) deriveNoteTx(ctx context.Context, tx storage.Tx, n StarredNote) (StarredNote, error) {
	n.Missing = false
	switch n.BookScope {
	case "chat":
		entry, err := scanChatEntry(tx.QueryRow(ctx,
			chatEntryColumns+` WHERE id = ? AND book_id = ?`, n.EntryID, n.LorebookID))
		if errors.Is(err, storage.ErrNoRows) {
			n.Title, n.Text, n.Missing = "", "", true
			return n, nil
		}
		if err != nil {
			return StarredNote{}, err
		}
		n.Title = entry.Key
		spec, derr := decodeLoreSpec(entry.Spec)
		if derr != nil {
			n.Text = ""
			return n, nil
		}
		n.Text = spec.Description
	case "profile":
		title, text, found, err := m.resolveProfileLoreEntry(ctx, n.LorebookID, n.EntryID)
		if err != nil {
			return StarredNote{}, err
		}
		if !found {
			n.Title, n.Text, n.Missing = "", "", true
			return n, nil
		}
		n.Title, n.Text = title, text
	default:
		n.Title, n.Text, n.Missing = "", "", true
	}
	return n, nil
}

func (m *Manager) deriveNoteByIDTx(ctx context.Context, tx storage.Tx, noteID string) (StarredNote, error) {
	n, err := m.getNoteTx(ctx, tx, noteID)
	if err != nil {
		return StarredNote{}, err
	}
	return m.deriveNoteTx(ctx, tx, n)
}

// quickNoteSpec builds the canonical transient ignore-budget always-on spec
// for a quick note (no keywords, probability unset, no on_turn_count).
func (m *Manager) quickNoteSpec(title, text string, enabled bool) (json.RawMessage, lore.Spec, error) {
	flag := enabled
	transient, ignoreBudget := true, true
	raw, err := json.Marshal(lore.Spec{
		Enabled:      &flag,
		Description:  text,
		Transient:    &transient,
		IgnoreBudget: &ignoreBudget,
	})
	if err != nil {
		return nil, lore.Spec{}, apperr.Internal(err)
	}
	normalized, err := m.normalizeLoreSpec(title, raw)
	if err != nil {
		return nil, lore.Spec{}, err
	}
	spec, err := decodeLoreSpec(normalized)
	if err != nil {
		return nil, lore.Spec{}, apperr.Internal(fmt.Errorf("chat starred: decode quick note spec: %w", err))
	}
	return normalized, spec, nil
}

// ListStarred returns chat starred notes ordered by (position, id) with
// Title/Text derived from their referenced entries.
func (m *Manager) ListStarred(ctx context.Context, chatID string) ([]StarredNote, error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return nil, err
	}
	defer sess.Release()
	out := []StarredNote{}
	err = sess.DB.Read(ctx, func(tx storage.Tx) error {
		notes, err := m.listNotesTx(ctx, tx)
		if err != nil {
			return err
		}
		for _, n := range notes {
			derived, err := m.deriveNoteTx(ctx, tx, n)
			if err != nil {
				return err
			}
			out = append(out, derived)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// CreateStarred creates a starred note. With a non-empty EntryID it validates
// the referenced chat/profile entry and creates a reference only, publishing
// nothing (no lorebook entry changed); with an empty EntryID it creates the
// lazily-named Notes chat lorebook entry (transient, ignore_budget, always-on)
// and references it, publishing ChangeLorebook Added for the new entry. The quick
// note settings belong to that new entry only: attaching never writes to the
// entry it references, and the note's Enabled reports the entry's own.
// Duplicate references conflict with the current note.
func (m *Manager) CreateStarred(ctx context.Context, chatID string, in StarredCreateInput) (StarredNote, error) {
	entryID := strings.TrimSpace(in.EntryID)
	bookID := strings.TrimSpace(in.LorebookID)
	scope := strings.TrimSpace(in.BookScope)
	if in.Position != nil && *in.Position < 0 {
		return StarredNote{}, apperr.Validation("invalid starred note", "position must be >= 0")
	}
	enabled := true
	if in.Enabled != nil {
		enabled = *in.Enabled
	}

	if entryID == "" {
		title := strings.TrimSpace(in.Title)
		unnamed := title == ""
		if unnamed {
			title = quickNoteName
		}
		noteID := strings.TrimSpace(in.ID)
		if noteID == "" {
			noteID = library.NewID()
		} else if !clientNoteID.MatchString(noteID) {
			return StarredNote{}, apperr.Validation("invalid quick note", "id must be 8 to 64 letters, digits or dashes")
		}
		text := strings.TrimSpace(in.Text)
		if text == "" {
			return StarredNote{}, apperr.Validation("invalid quick note", "text is required")
		}
		specRaw, spec, err := m.quickNoteSpec(title, text, enabled)
		if err != nil {
			return StarredNote{}, err
		}
		effectiveEnabled := effectiveSpecEnabled(spec)

		sess, err := m.acquireExisting(ctx, chatID)
		if err != nil {
			return StarredNote{}, err
		}
		defer sess.Release()
		now := m.nowMs()
		var out StarredNote
		err = sess.DB.Write(ctx, func(tx storage.Tx) error {
			if existing, err := m.deriveNoteByIDTx(ctx, tx, noteID); err == nil {
				return apperr.Conflict("starred note already exists", existing)
			} else if !apperr.Is(err, apperr.CodeNotFound) {
				return err
			}
			book, err := m.getBookByNameTx(ctx, tx, NotesBookName)
			if err != nil {
				if !apperr.Is(err, apperr.CodeNotFound) {
					return err
				}
				book, err = m.insertBookTx(ctx, tx, NotesBookName, now)
				if err != nil {
					return err
				}
			}
			for n := 2; unnamed; n++ {
				_, err := m.getEntryByKeyTx(ctx, tx, book.ID, title)
				if apperr.Is(err, apperr.CodeNotFound) {
					break
				}
				if err != nil {
					return err
				}
				title = fmt.Sprintf("%s %d", quickNoteName, n)
			}
			if existing, gerr := m.getEntryByKeyTx(ctx, tx, book.ID, title); gerr == nil {
				return apperr.Conflict(fmt.Sprintf("chat lorebook entry %q already exists", title), existing)
			} else if !apperr.Is(gerr, apperr.CodeNotFound) {
				return gerr
			}
			entryPos, err := m.nextEntryPositionTx(ctx, tx, book.ID)
			if err != nil {
				return err
			}
			entry := ChatLorebookEntry{
				ID:        library.NewID(),
				BookID:    book.ID,
				Key:       title,
				Position:  entryPos,
				Spec:      specRaw,
				CreatedAt: now,
				UpdatedAt: now,
				Revision:  1,
			}
			if err := m.insertEntryTx(ctx, tx, entry); err != nil {
				return err
			}
			pos := 0
			if in.Position != nil {
				pos = *in.Position
			} else {
				pos, err = m.nextNotePositionTx(ctx, tx)
				if err != nil {
					return err
				}
			}
			note := StarredNote{
				ID:         noteID,
				EntryID:    entry.ID,
				LorebookID: book.ID,
				BookScope:  "chat",
				Position:   pos,
				Enabled:    effectiveEnabled,
				Comment:    in.Comment,
				Title:      title,
				Text:       text,
				CreatedAt:  now,
				UpdatedAt:  now,
				Revision:   1,
			}
			if err := m.insertNoteTx(ctx, tx, note); err != nil {
				return err
			}
			out = note
			return nil
		})
		if err != nil {
			return StarredNote{}, err
		}
		m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeLorebook, RefID: out.EntryID, Action: scroll.LorebookAdded})
		return out, nil
	}

	if scope != "chat" && scope != "profile" {
		return StarredNote{}, apperr.Validation("invalid starred note", "book_scope must be chat or profile")
	}
	if bookID == "" {
		return StarredNote{}, apperr.Validation("invalid starred note", "lorebook_id is required")
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return StarredNote{}, err
	}
	defer sess.Release()
	now := m.nowMs()
	var out StarredNote
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		var title, text string
		if scope == "chat" {
			entry, err := m.getEntryTx(ctx, tx, bookID, entryID)
			if err != nil {
				if apperr.Is(err, apperr.CodeNotFound) {
					return apperr.Validation("invalid starred note", "entry not found")
				}
				return err
			}
			title = entry.Key
			if spec, derr := decodeLoreSpec(entry.Spec); derr == nil {
				text = spec.Description
				enabled = effectiveSpecEnabled(spec)
			}
		} else {
			t, x, found, err := m.resolveProfileLoreEntry(ctx, bookID, entryID)
			if err != nil {
				return err
			}
			if !found {
				return apperr.Validation("invalid starred note", "entry not found")
			}
			title, text = t, x
		}
		if existing, gerr := m.getNoteByRefTx(ctx, tx, scope, bookID, entryID); gerr == nil {
			derived, derr := m.deriveNoteTx(ctx, tx, existing)
			if derr == nil {
				return apperr.Conflict("starred note already exists", derived)
			}
			return apperr.Conflict("starred note already exists", existing)
		} else if !apperr.Is(gerr, apperr.CodeNotFound) {
			return gerr
		}
		pos := 0
		if in.Position != nil {
			pos = *in.Position
		} else {
			var er error
			pos, er = m.nextNotePositionTx(ctx, tx)
			if er != nil {
				return er
			}
		}
		note := StarredNote{
			ID:         library.NewID(),
			EntryID:    entryID,
			LorebookID: bookID,
			BookScope:  scope,
			Position:   pos,
			Enabled:    enabled,
			Comment:    in.Comment,
			Title:      title,
			Text:       text,
			CreatedAt:  now,
			UpdatedAt:  now,
			Revision:   1,
		}
		if err := m.insertNoteTx(ctx, tx, note); err != nil {
			return err
		}
		out = note
		return nil
	})
	if err != nil {
		return StarredNote{}, err
	}
	// Reference-only attach mutates no lorebook entry, so it publishes nothing.
	return out, nil
}

// PatchStarred updates a starred note's comment/position/enabled and, for
// chat-scope notes with an existing entry, its Title/Text (updating the
// underlying entry key/description through the lore normalize hook). Title and
// Text patches are rejected for profile-scope notes; a missing chat entry is a
// typed NotFound. Enabled is kept synced with the chat entry spec enabled value
// (profile-scope enabled updates only the note reference). ToLorebook moves the
// entry of a quick note into a chat lorebook and clears its quick note settings.
// Revision CAS conflicts return the current derived note. Publishes
// ChangeLorebook Updated.
func (m *Manager) PatchStarred(ctx context.Context, chatID, noteID string, expectedRevision int64, patch StarredPatch) (StarredNote, error) {
	if patch.Position != nil && *patch.Position < 0 {
		return StarredNote{}, apperr.Validation("invalid starred note", "position must be >= 0")
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return StarredNote{}, err
	}
	defer sess.Release()
	now := m.nowMs()
	var out StarredNote
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		current, err := m.getNoteTx(ctx, tx, noteID)
		if err != nil {
			return err
		}
		if current.Revision != expectedRevision {
			derived, derr := m.deriveNoteTx(ctx, tx, current)
			if derr != nil {
				return derr
			}
			return apperr.Conflict("starred note revision conflict", derived)
		}
		if derivedCurrent, derr := m.deriveNoteTx(ctx, tx, current); derr != nil {
			return derr
		} else if derivedCurrent.Missing {
			return apperr.Validation("invalid starred note", "missing starred note is remove-only")
		}
		if (patch.Title != nil || patch.Text != nil) && current.BookScope != "chat" {
			return apperr.Validation("invalid starred note", "title/text can only be patched for chat-scope notes")
		}
		target := strings.TrimSpace(patch.ToLorebook)
		if target != "" {
			quick, err := m.isQuickNoteTx(ctx, tx, current)
			if err != nil {
				return err
			}
			if !quick {
				return apperr.Validation("invalid starred note", "only a quick note can move to a lorebook")
			}
			if book, err := m.getBookTx(ctx, tx, target); err != nil {
				return err
			} else if book.Name == NotesBookName {
				return apperr.Validation("invalid starred note", "the note is already there")
			}
		}

		note := current
		if patch.Comment != nil {
			note.Comment = *patch.Comment
		}
		if patch.Position != nil {
			note.Position = *patch.Position
		}
		if patch.Enabled != nil {
			note.Enabled = *patch.Enabled
		}

		var (
			entryLoaded  bool
			entryChanged bool
			entry        ChatLorebookEntry
			entrySpec    lore.Spec
		)
		loadEntry := func() error {
			if entryLoaded {
				return nil
			}
			e, gerr := m.getEntryTx(ctx, tx, current.LorebookID, current.EntryID)
			if gerr != nil {
				return gerr
			}
			spec, derr := decodeLoreSpec(e.Spec)
			if derr != nil {
				return apperr.Internal(fmt.Errorf("chat starred: decode entry spec: %w", derr))
			}
			entry, entrySpec, entryLoaded = e, spec, true
			return nil
		}

		if patch.Title != nil || patch.Text != nil {
			if err := loadEntry(); err != nil {
				return err
			}
			newKey := entry.Key
			if patch.Title != nil {
				newKey = strings.TrimSpace(*patch.Title)
				if newKey == "" {
					return apperr.Validation("invalid starred note", "title must not be blank")
				}
			}
			if patch.Text != nil {
				newText := strings.TrimSpace(*patch.Text)
				if newText == "" {
					return apperr.Validation("invalid starred note", "text must not be blank")
				}
				entrySpec.Description = newText
			}
			raw, merr := json.Marshal(entrySpec)
			if merr != nil {
				return apperr.Internal(merr)
			}
			normalized, nerr := m.normalizeLoreSpec(newKey, raw)
			if nerr != nil {
				return nerr
			}
			normalizedSpec, derr := decodeLoreSpec(normalized)
			if derr != nil {
				return apperr.Internal(derr)
			}
			entry.Key = newKey
			entry.Spec = normalized
			entrySpec = normalizedSpec
			entryChanged = true
		}
		if patch.Enabled != nil && current.BookScope == "chat" {
			if err := loadEntry(); err != nil {
				return err
			}
			flag := *patch.Enabled
			entrySpec.Enabled = &flag
			raw, merr := json.Marshal(entrySpec)
			if merr != nil {
				return apperr.Internal(merr)
			}
			normalized, nerr := m.normalizeLoreSpec(entry.Key, raw)
			if nerr != nil {
				return nerr
			}
			normalizedSpec, derr := decodeLoreSpec(normalized)
			if derr != nil {
				return apperr.Internal(derr)
			}
			entry.Spec = normalized
			entrySpec = normalizedSpec
			entryChanged = true
		}
		if target != "" {
			if err := loadEntry(); err != nil {
				return err
			}
			position, err := m.nextEntryPositionTx(ctx, tx, target)
			if err != nil {
				return err
			}
			entry.BookID, entry.Position = target, position
			note.LorebookID = target
			// Clear the transient/ignore-budget overrides so the entry follows
			// normal lore defaults (baked, budgeted).
			entrySpec.Transient = nil
			entrySpec.IgnoreBudget = nil
			raw, merr := json.Marshal(entrySpec)
			if merr != nil {
				return apperr.Internal(merr)
			}
			normalized, nerr := m.normalizeLoreSpec(entry.Key, raw)
			if nerr != nil {
				return nerr
			}
			normalizedSpec, derr := decodeLoreSpec(normalized)
			if derr != nil {
				return apperr.Internal(derr)
			}
			entry.Spec = normalized
			entrySpec = normalizedSpec
			entryChanged = true
		}
		if entryChanged {
			if entry.Key != "" {
				if other, gerr := m.getEntryByKeyTx(ctx, tx, entry.BookID, entry.Key); gerr == nil && other.ID != entry.ID {
					return apperr.Conflict(fmt.Sprintf("chat lorebook entry %q already exists", entry.Key), other)
				} else if gerr != nil && !apperr.Is(gerr, apperr.CodeNotFound) {
					return gerr
				}
			}
			matched, uerr := storage.ExecCAS(ctx, tx,
				`UPDATE chat_lorebook_entry SET book_id = ?, position = ?, entry_key = ?, spec_json = ?, updated_at = ?, revision = revision + 1
				 WHERE id = ? AND revision = ?`,
				entry.BookID, entry.Position, entry.Key, string(entry.Spec), now, entry.ID, entry.Revision)
			if uerr != nil {
				if errors.Is(uerr, storage.ErrConstraint) {
					if other, gerr := m.getEntryByKeyTx(ctx, tx, entry.BookID, entry.Key); gerr == nil {
						return apperr.Conflict(fmt.Sprintf("chat lorebook entry %q already exists", entry.Key), other)
					}
					return apperr.Conflict(fmt.Sprintf("chat lorebook entry %q already exists", entry.Key), nil)
				}
				return uerr
			}
			if !matched {
				fresh, gerr := m.getEntryTx(ctx, tx, entry.BookID, entry.ID)
				if gerr != nil {
					return gerr
				}
				return apperr.Conflict("chat lorebook entry revision conflict", fresh)
			}
			entry.Revision++
			entry.UpdatedAt = now
			note.Enabled = effectiveSpecEnabled(entrySpec)
		}

		matched, err := storage.ExecCAS(ctx, tx,
			`UPDATE starred_note SET book_id = ?, position = ?, enabled = ?, comment = ?, updated_at = ?, revision = revision + 1
			 WHERE id = ? AND revision = ?`,
			note.LorebookID, note.Position, boolToInt(note.Enabled), note.Comment, now, current.ID, expectedRevision)
		if err != nil {
			return err
		}
		if !matched {
			fresh, gerr := m.deriveNoteByIDTx(ctx, tx, current.ID)
			if gerr != nil {
				return gerr
			}
			return apperr.Conflict("starred note revision conflict", fresh)
		}
		note.UpdatedAt = now
		note.Revision = current.Revision + 1

		// Derive Title/Text from the updated/underlying entry.
		derived, derr := m.deriveNoteTx(ctx, tx, note)
		if derr != nil {
			return derr
		}
		out = derived
		return nil
	})
	if err != nil {
		return StarredNote{}, err
	}
	m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeLorebook, RefID: out.EntryID, Action: scroll.LorebookUpdated})
	return out, nil
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

// isQuickNoteTx reports whether the note's entry lives in the Notes book, which
// only holds quick notes, rather than being a starred lorebook entry.
func (m *Manager) isQuickNoteTx(ctx context.Context, tx storage.Tx, n StarredNote) (bool, error) {
	if n.BookScope != "chat" {
		return false, nil
	}
	book, err := m.getBookByNameTx(ctx, tx, NotesBookName)
	if apperr.Is(err, apperr.CodeNotFound) {
		return false, nil
	}
	return err == nil && book.ID == n.LorebookID, err
}

// DeleteStarred removes a starred note with revision CAS. A starred lorebook
// entry only loses its star; a quick note has no other home, so its entry goes
// with it. Publishes ChangeLorebook Deleted.
func (m *Manager) DeleteStarred(ctx context.Context, chatID, noteID string, expectedRevision int64) error {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	defer sess.Release()
	var entryID string
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		current, err := m.getNoteTx(ctx, tx, noteID)
		if err != nil {
			return err
		}
		if current.Revision != expectedRevision {
			derived, derr := m.deriveNoteTx(ctx, tx, current)
			if derr != nil {
				return derr
			}
			return apperr.Conflict("starred note revision conflict", derived)
		}
		matched, err := storage.ExecCAS(ctx, tx, `DELETE FROM starred_note WHERE id = ? AND revision = ?`, current.ID, expectedRevision)
		if err != nil {
			return err
		}
		if !matched {
			fresh, gerr := m.deriveNoteByIDTx(ctx, tx, current.ID)
			if gerr != nil {
				return gerr
			}
			return apperr.Conflict("starred note revision conflict", fresh)
		}
		entryID = current.EntryID
		quick, err := m.isQuickNoteTx(ctx, tx, current)
		if err != nil || !quick {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM chat_lorebook_entry WHERE id = ? AND book_id = ?`, current.EntryID, current.LorebookID); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return err
	}
	m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeLorebook, RefID: entryID, Action: scroll.LorebookDeleted})
	return nil
}

// ReorderStarred applies a complete ordering of starred notes: ids must all
// belong to chat notes and must not repeat (otherwise validation). Listed notes
// come first in the given order; unlisted notes follow preserving their prior
// (position, id) order. Positions become order indexes; changed rows bump
// updated_at/revision. Returns the ordered derived notes and publishes
// ChangeLorebook Updated for each changed entry.
func (m *Manager) ReorderStarred(ctx context.Context, chatID string, ids []string) ([]StarredNote, error) {
	seen := make(map[string]bool, len(ids))
	clean := make([]string, 0, len(ids))
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if id == "" {
			return nil, apperr.Validation("invalid starred reorder", "note id must not be blank")
		}
		if seen[id] {
			return nil, apperr.Validation("invalid starred reorder", "duplicate note id: "+id)
		}
		seen[id] = true
		clean = append(clean, id)
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return nil, err
	}
	defer sess.Release()
	now := m.nowMs()
	var out []StarredNote
	var changedEntries []string
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		notes, err := m.listNotesTx(ctx, tx)
		if err != nil {
			return err
		}
		byID := make(map[string]StarredNote, len(notes))
		for _, n := range notes {
			byID[n.ID] = n
		}
		for _, id := range clean {
			if _, ok := byID[id]; !ok {
				return apperr.Validation("invalid starred reorder", "unknown note id: "+id)
			}
		}
		ordered := make([]StarredNote, 0, len(notes))
		placed := make(map[string]bool, len(notes))
		for _, id := range clean {
			ordered = append(ordered, byID[id])
			placed[id] = true
		}
		for _, n := range notes {
			if !placed[n.ID] {
				ordered = append(ordered, n)
			}
		}
		for i := range ordered {
			n := &ordered[i]
			if n.Position == i {
				continue
			}
			matched, uerr := storage.ExecCAS(ctx, tx,
				`UPDATE starred_note SET position = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?`,
				i, now, n.ID, n.Revision)
			if uerr != nil {
				return uerr
			}
			if !matched {
				fresh, gerr := m.deriveNoteByIDTx(ctx, tx, n.ID)
				if gerr != nil {
					return gerr
				}
				return apperr.Conflict("starred note revision conflict", fresh)
			}
			n.Position = i
			n.UpdatedAt = now
			n.Revision++
			changedEntries = append(changedEntries, n.EntryID)
		}
		for i := range ordered {
			derived, derr := m.deriveNoteTx(ctx, tx, ordered[i])
			if derr != nil {
				return derr
			}
			ordered[i] = derived
		}
		out = ordered
		return nil
	})
	if err != nil {
		return nil, err
	}
	for _, entryID := range changedEntries {
		m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeLorebook, RefID: entryID, Action: scroll.LorebookUpdated})
	}
	return out, nil
}
