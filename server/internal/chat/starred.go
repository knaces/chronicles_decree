package chat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

// StarredEntry is a star on a lorebook entry: it only decides that the quick
// editor shows the entry. The entry itself stays an ordinary one.
// Title and Text always reflect the underlying entry (missing/invalid yields
// empty values) and are derived on read.
// BookScope says whose entry it is: of the "chat", of a library lorebook
// ("profile", with LorebookID), of the "universe", where EntryID is its id in the
// card, or of a "character", whose id is LorebookID.
type StarredEntry struct {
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

// StarredCreateInput is the starred entry creation surface. An empty EntryID
// creates a quick note (Title/Text become a transient ignore-budget always-on
// entry in the chat's lorebook); a non-empty EntryID attaches an existing
// entry of any scope as a reference only.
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
	// CharacterID is the character a quick note is about; empty for none.
	CharacterID string
	Position    *int
	Enabled     *bool
}

// StarredPatch is the partial update surface for a starred entry (nil fields
// unchanged).
type StarredPatch struct {
	Title    *string
	Text     *string
	Comment  *string
	Position *int
	Enabled  *bool
}

const noteScopes = "book_scope must be chat, profile, universe or character"

// quickNoteName names a quick note its user gave none; later ones count up.
const quickNoteName = "Note"

var clientNoteID = regexp.MustCompile(`^[A-Za-z0-9-]{8,64}$`)

const starredColumns = `SELECT id, entry_id, book_id, book_scope, position, enabled, comment,
	created_at, updated_at, revision FROM starred_note`

func scanStarredEntry(row storage.Row) (StarredEntry, error) {
	var (
		n       StarredEntry
		enabled int
	)
	if err := row.Scan(&n.ID, &n.EntryID, &n.LorebookID, &n.BookScope, &n.Position,
		&enabled, &n.Comment, &n.CreatedAt, &n.UpdatedAt, &n.Revision); err != nil {
		return StarredEntry{}, err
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

// Quick notes stand after normal lore, whose priority is lore.DefaultPriority, in
// the order they were made, with room to move one between two others.
const (
	firstNotePriority = 2 * lore.DefaultPriority
	notePriorityStep  = 100
)

// nextNotePriorityTx is the priority after the last starred entry of the chat's lorebook.
func (m *Manager) nextNotePriorityTx(ctx context.Context, tx storage.Tx) (int, error) {
	var last int
	err := tx.QueryRow(ctx, `SELECT COALESCE(MAX(json_extract(e.spec_json, '$.priority')), 0)
		FROM starred_note n JOIN chat_lorebook_entry e ON e.id = n.entry_id WHERE n.book_scope = 'chat'`).Scan(&last)
	return max(last+notePriorityStep, firstNotePriority), err
}

func (m *Manager) nextEntryPositionTx(ctx context.Context, tx storage.Tx) (int, error) {
	var maxPos int
	if err := tx.QueryRow(ctx, `SELECT COALESCE(MAX(position), -1) FROM chat_lorebook_entry`).Scan(&maxPos); err != nil {
		return 0, err
	}
	return maxPos + 1, nil
}

func (m *Manager) listNotesTx(ctx context.Context, tx storage.Tx) ([]StarredEntry, error) {
	rows, err := tx.Query(ctx, starredColumns+` ORDER BY position ASC, id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []StarredEntry{}
	for rows.Next() {
		n, err := scanStarredEntry(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, n)
	}
	return out, rows.Err()
}

func (m *Manager) getNoteTx(ctx context.Context, tx storage.Tx, noteID string) (StarredEntry, error) {
	n, err := scanStarredEntry(tx.QueryRow(ctx, starredColumns+` WHERE id = ?`, strings.TrimSpace(noteID)))
	if errors.Is(err, storage.ErrNoRows) {
		return StarredEntry{}, apperr.NotFound("starred entry not found")
	}
	if err != nil {
		return StarredEntry{}, err
	}
	return n, nil
}

func (m *Manager) getNoteByRefTx(ctx context.Context, tx storage.Tx, scope, bookID, entryID string) (StarredEntry, error) {
	n, err := scanStarredEntry(tx.QueryRow(ctx,
		starredColumns+` WHERE book_scope = ? AND book_id = ? AND entry_id = ?`, scope, bookID, entryID))
	if errors.Is(err, storage.ErrNoRows) {
		return StarredEntry{}, apperr.NotFound("starred entry not found")
	}
	if err != nil {
		return StarredEntry{}, err
	}
	return n, nil
}

func (m *Manager) insertNoteTx(ctx context.Context, tx storage.Tx, n StarredEntry) error {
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
					return apperr.Conflict("starred entry already exists", derived)
				}
				return apperr.Conflict("starred entry already exists", current)
			}
			return apperr.Conflict("starred entry already exists", nil)
		}
		return err
	}
	return nil
}

// deriveNoteTx fills Title/Text/Missing from the underlying chat entry or
// profile hook inside the caller's transaction. A dangling pin resolves
// Missing with empty Title/Text.
func (m *Manager) deriveNoteTx(ctx context.Context, tx storage.Tx, n StarredEntry) (StarredEntry, error) {
	n.Missing = false
	switch n.BookScope {
	case "chat":
		entry, err := scanChatEntry(tx.QueryRow(ctx,
			chatEntryColumns+` WHERE id = ?`, n.EntryID))
		if errors.Is(err, storage.ErrNoRows) {
			n.Title, n.Text, n.Missing = "", "", true
			return n, nil
		}
		if err != nil {
			return StarredEntry{}, err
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
			return StarredEntry{}, err
		}
		if !found {
			n.Title, n.Text, n.Missing = "", "", true
			return n, nil
		}
		n.Title, n.Text = title, text
	case "universe", "character":
		// Its card, and what the chat says about the entry, are the reader's to add.
		n.Title = n.EntryID
	default:
		n.Title, n.Text, n.Missing = "", "", true
	}
	return n, nil
}

func (m *Manager) deriveNoteByIDTx(ctx context.Context, tx storage.Tx, noteID string) (StarredEntry, error) {
	n, err := m.getNoteTx(ctx, tx, noteID)
	if err != nil {
		return StarredEntry{}, err
	}
	return m.deriveNoteTx(ctx, tx, n)
}

// quickNoteSpec builds the canonical transient ignore-budget always-on spec
// for a quick note (no keywords, probability unset, no on_turn_count).
func (m *Manager) quickNoteSpec(title, text string, enabled bool, priority int) (json.RawMessage, lore.Spec, error) {
	flag := enabled
	transient, ignoreBudget, everyTurn := true, true, 1
	raw, err := json.Marshal(lore.Spec{
		Enabled:      &flag,
		Description:  text,
		Transient:    &transient,
		IgnoreBudget: &ignoreBudget,
		Priority:     &priority,
		OnTurnCount:  &everyTurn,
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

// ListStarred returns chat starred entries ordered by (position, id) with
// Title/Text derived from their referenced entries.
func (m *Manager) ListStarred(ctx context.Context, chatID string) ([]StarredEntry, error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return nil, err
	}
	defer sess.Release()
	out := []StarredEntry{}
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

// CreateStarred creates a starred entry. With a non-empty EntryID it validates
// the referenced chat or library entry and creates a reference only, publishing
// nothing (no lorebook entry changed); with an empty EntryID it creates the
// entry in the chat's lorebook (transient, ignore_budget, every turn, after
// the starred entries that are there) and
// references it, publishing ChangeLorebook Added for the new entry. The quick
// note settings belong to that new entry only: attaching never writes to the
// entry it references, and the note's Enabled reports the entry's own.
// Duplicate references conflict with the current note.
func (m *Manager) CreateStarred(ctx context.Context, chatID string, in StarredCreateInput) (StarredEntry, error) {
	entryID := strings.TrimSpace(in.EntryID)
	bookID := strings.TrimSpace(in.LorebookID)
	scope := strings.TrimSpace(in.BookScope)
	if in.Position != nil && *in.Position < 0 {
		return StarredEntry{}, apperr.Validation("invalid starred entry", "position must be >= 0")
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
			return StarredEntry{}, apperr.Validation("invalid quick note", "id must be 8 to 64 letters, digits or dashes")
		}
		text := lore.TrimText(in.Text)
		if text == "" {
			return StarredEntry{}, apperr.Validation("invalid quick note", "text is required")
		}

		sess, err := m.acquireExisting(ctx, chatID)
		if err != nil {
			return StarredEntry{}, err
		}
		defer sess.Release()
		now := m.nowMs()
		var out StarredEntry
		err = sess.DB.Write(ctx, func(tx storage.Tx) error {
			if existing, err := m.deriveNoteByIDTx(ctx, tx, noteID); err == nil {
				return apperr.Conflict("starred entry already exists", existing)
			} else if !apperr.Is(err, apperr.CodeNotFound) {
				return err
			}
			for n := 2; unnamed; n++ {
				_, err := m.getEntryByKeyTx(ctx, tx, title)
				if apperr.Is(err, apperr.CodeNotFound) {
					break
				}
				if err != nil {
					return err
				}
				title = fmt.Sprintf("%s %d", quickNoteName, n)
			}
			if existing, gerr := m.getEntryByKeyTx(ctx, tx, title); gerr == nil {
				return apperr.Conflict(fmt.Sprintf("chat lorebook entry %q already exists", title), existing)
			} else if !apperr.Is(gerr, apperr.CodeNotFound) {
				return gerr
			}
			entryPos, err := m.nextEntryPositionTx(ctx, tx)
			if err != nil {
				return err
			}
			priority, err := m.nextNotePriorityTx(ctx, tx)
			if err != nil {
				return err
			}
			specRaw, spec, err := m.quickNoteSpec(title, text, enabled, priority)
			if err != nil {
				return err
			}
			effectiveEnabled := effectiveSpecEnabled(spec)
			entry := ChatLorebookEntry{
				ID:          library.NewID(),
				Key:         title,
				Position:    entryPos,
				Spec:        specRaw,
				CharacterID: strings.TrimSpace(in.CharacterID),
				CreatedAt:   now,
				UpdatedAt:   now,
				Revision:    1,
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
			note := StarredEntry{
				ID:        noteID,
				EntryID:   entry.ID,
				BookScope: "chat",
				Position:  pos,
				Enabled:   effectiveEnabled,
				Comment:   in.Comment,
				Title:     title,
				Text:      text,
				CreatedAt: now,
				UpdatedAt: now,
				Revision:  1,
			}
			if err := m.insertNoteTx(ctx, tx, note); err != nil {
				return err
			}
			out = note
			return nil
		})
		if err != nil {
			return StarredEntry{}, err
		}
		m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeLorebook, RefID: out.EntryID, Action: scroll.LorebookAdded})
		return out, nil
	}

	if !slices.Contains([]string{"chat", "profile", "universe", "character"}, scope) {
		return StarredEntry{}, apperr.Validation("invalid starred entry", noteScopes)
	}
	if scope != "profile" && scope != "character" {
		bookID = ""
	} else if bookID == "" {
		return StarredEntry{}, apperr.Validation("invalid starred entry", "lorebook_id is required")
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return StarredEntry{}, err
	}
	defer sess.Release()
	now := m.nowMs()
	var out StarredEntry
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		var title, text string
		switch scope {
		case "universe", "character":
			title = entryID
		case "chat":
			entry, err := m.getEntryTx(ctx, tx, entryID)
			if err != nil {
				if apperr.Is(err, apperr.CodeNotFound) {
					return apperr.Validation("invalid starred entry", "entry not found")
				}
				return err
			}
			title = entry.Key
			if spec, derr := decodeLoreSpec(entry.Spec); derr == nil {
				text = spec.Description
				enabled = effectiveSpecEnabled(spec)
			}
		default:
			t, x, found, err := m.resolveProfileLoreEntry(ctx, bookID, entryID)
			if err != nil {
				return err
			}
			if !found {
				return apperr.Validation("invalid starred entry", "entry not found")
			}
			title, text = t, x
		}
		if existing, gerr := m.getNoteByRefTx(ctx, tx, scope, bookID, entryID); gerr == nil {
			derived, derr := m.deriveNoteTx(ctx, tx, existing)
			if derr == nil {
				return apperr.Conflict("starred entry already exists", derived)
			}
			return apperr.Conflict("starred entry already exists", existing)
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
		note := StarredEntry{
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
		return StarredEntry{}, err
	}
	// Reference-only attach mutates no lorebook entry, so it publishes nothing.
	return out, nil
}

// PatchStarred updates a starred entry's comment/position/enabled and, for
// chat-scope notes with an existing entry, its Title/Text (updating the
// underlying entry key/description through the lore normalize hook). Title and
// Text patches are rejected for profile-scope notes; a missing chat entry is a
// typed NotFound. Enabled is kept synced with the chat entry spec enabled value
// (profile-scope enabled updates only the note reference).
// Revision CAS conflicts return the current derived note. Publishes
// ChangeLorebook Updated.
func (m *Manager) PatchStarred(ctx context.Context, chatID, noteID string, expectedRevision int64, patch StarredPatch) (StarredEntry, error) {
	if patch.Position != nil && *patch.Position < 0 {
		return StarredEntry{}, apperr.Validation("invalid starred entry", "position must be >= 0")
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return StarredEntry{}, err
	}
	defer sess.Release()
	now := m.nowMs()
	var out StarredEntry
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
			return apperr.Conflict("starred entry revision conflict", derived)
		}
		if derivedCurrent, derr := m.deriveNoteTx(ctx, tx, current); derr != nil {
			return derr
		} else if derivedCurrent.Missing {
			return apperr.Validation("invalid starred entry", "missing starred entry is remove-only")
		}
		if (patch.Title != nil || patch.Text != nil) && current.BookScope != "chat" {
			return apperr.Validation("invalid starred entry", "title/text can only be patched for chat-scope notes")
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
			e, gerr := m.getEntryTx(ctx, tx, current.EntryID)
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
					return apperr.Validation("invalid starred entry", "title must not be blank")
				}
			}
			if patch.Text != nil {
				newText := lore.TrimText(*patch.Text)
				if newText == "" {
					return apperr.Validation("invalid starred entry", "text must not be blank")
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
		if entryChanged {
			if entry.Key != "" {
				if other, gerr := m.getEntryByKeyTx(ctx, tx, entry.Key); gerr == nil && other.ID != entry.ID {
					return apperr.Conflict(fmt.Sprintf("chat lorebook entry %q already exists", entry.Key), other)
				} else if gerr != nil && !apperr.Is(gerr, apperr.CodeNotFound) {
					return gerr
				}
			}
			matched, uerr := storage.ExecCAS(ctx, tx,
				`UPDATE chat_lorebook_entry SET entry_key = ?, spec_json = ?, updated_at = ?, revision = revision + 1
				 WHERE id = ? AND revision = ?`,
				entry.Key, string(entry.Spec), now, entry.ID, entry.Revision)
			if uerr != nil {
				if errors.Is(uerr, storage.ErrConstraint) {
					if other, gerr := m.getEntryByKeyTx(ctx, tx, entry.Key); gerr == nil {
						return apperr.Conflict(fmt.Sprintf("chat lorebook entry %q already exists", entry.Key), other)
					}
					return apperr.Conflict(fmt.Sprintf("chat lorebook entry %q already exists", entry.Key), nil)
				}
				return uerr
			}
			if !matched {
				fresh, gerr := m.getEntryTx(ctx, tx, entry.ID)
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
			`UPDATE starred_note SET position = ?, enabled = ?, comment = ?, updated_at = ?, revision = revision + 1
			 WHERE id = ? AND revision = ?`,
			note.Position, boolToInt(note.Enabled), note.Comment, now, current.ID, expectedRevision)
		if err != nil {
			return err
		}
		if !matched {
			fresh, gerr := m.deriveNoteByIDTx(ctx, tx, current.ID)
			if gerr != nil {
				return gerr
			}
			return apperr.Conflict("starred entry revision conflict", fresh)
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
		return StarredEntry{}, err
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

// DeleteStarred removes a star with revision CAS. The entry stays in its
// lorebook as it is, unless withEntry deletes the chat's entry too, which
// publishes ChangeLorebook Deleted.
func (m *Manager) DeleteStarred(ctx context.Context, chatID, noteID string, expectedRevision int64, withEntry bool) error {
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
			return apperr.Conflict("starred entry revision conflict", derived)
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
			return apperr.Conflict("starred entry revision conflict", fresh)
		}
		entryID = current.EntryID
		if !withEntry {
			return nil
		}
		if current.BookScope != "chat" {
			return apperr.Validation("invalid starred entry", "an entry of the library is deleted in the library")
		}
		if _, err := tx.Exec(ctx, `DELETE FROM chat_lorebook_entry WHERE id = ?`, current.EntryID); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return err
	}
	if withEntry {
		m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeLorebook, RefID: entryID, Action: scroll.LorebookDeleted})
	}
	return nil
}

// ReorderStarred applies a complete ordering of starred entries: ids must all
// belong to chat notes and must not repeat (otherwise validation). Listed notes
// come first in the given order; unlisted notes follow preserving their prior
// (position, id) order. Positions become order indexes; changed rows bump
// updated_at/revision. Returns the ordered derived notes and publishes
// ChangeLorebook Updated for each changed entry.
func (m *Manager) ReorderStarred(ctx context.Context, chatID string, ids []string) ([]StarredEntry, error) {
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
	var out []StarredEntry
	var changedEntries []string
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		notes, err := m.listNotesTx(ctx, tx)
		if err != nil {
			return err
		}
		byID := make(map[string]StarredEntry, len(notes))
		for _, n := range notes {
			byID[n.ID] = n
		}
		for _, id := range clean {
			if _, ok := byID[id]; !ok {
				return apperr.Validation("invalid starred reorder", "unknown note id: "+id)
			}
		}
		ordered := make([]StarredEntry, 0, len(notes))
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
				return apperr.Conflict("starred entry revision conflict", fresh)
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
