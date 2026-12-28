// Package lorebook owns profile user lorebooks (home=user, G4) and their
// entries in the lorebook and lorebook_entry tables. It is the sole writer of
// both tables.
package lorebook

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/identity"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/storage"
)

const (
	kindName = "lorebook"
	// Home is the stored book home for profile user books.
	Home = "user"
	// LoreHome is the lore group home (G4).
	LoreHome = "user"
)

// Book is a stored lorebook summary.
type Book struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	DisplayName string   `json:"display_name"`
	CreatedDate string   `json:"created_date"`
	Home        string   `json:"home"`
	CreatedBy   string   `json:"created_by"`
	Version     string   `json:"version"`
	Tags        []string `json:"tags"`
	// Note is the creator's notes: for people, never in a prompt.
	Note      string `json:"note"`
	CreatedAt int64  `json:"created_at"`
	UpdatedAt int64  `json:"updated_at"`
	Revision  int64  `json:"revision"`
	// Size is filled where a book is shown, never stored or compared.
	Size *lore.BookSize `json:"size,omitempty"`
}

// BookInput is the create/update/import surface for a lorebook.
type BookInput struct {
	Name        string   `json:"name"`
	CreatedDate string   `json:"created_date,omitempty"`
	CreatedBy   string   `json:"created_by,omitempty"`
	Version     string   `json:"version,omitempty"`
	Tags        []string `json:"tags,omitempty"`
	Note        string   `json:"note,omitempty"`
}

// EntryRecord is one stored lorebook entry.
type EntryRecord struct {
	ID        string          `json:"id"`
	BookID    string          `json:"book_id"`
	Key       string          `json:"key"`
	Position  int             `json:"position"`
	Spec      json.RawMessage `json:"spec"`
	CreatedAt int64           `json:"created_at"`
	UpdatedAt int64           `json:"updated_at"`
	Revision  int64           `json:"revision"`
}

// EntryInput is the create/import surface for one entry.
type EntryInput struct {
	// ID is there in an export, so that the entry is still the same one when the
	// file replaces the lorebook under another entry name. A new entry ignores it.
	ID       string          `json:"id,omitempty"`
	Key      string          `json:"key"`
	Position *int            `json:"position,omitempty"`
	Spec     json.RawMessage `json:"spec"`
}

// EntryUpdate is the update surface for one entry; nil fields are unchanged.
type EntryUpdate struct {
	Key      *string         `json:"key,omitempty"`
	Position *int            `json:"position,omitempty"`
	Spec     json.RawMessage `json:"spec,omitempty"`
}

// BundleItem is the JSON bundle/archive export item for one lorebook.
type BundleItem struct {
	Name      string       `json:"name"`
	CreatedBy string       `json:"created_by,omitempty"`
	Version   string       `json:"version,omitempty"`
	Tags      []string     `json:"tags,omitempty"`
	Note      string       `json:"note,omitempty"`
	Entries   []EntryInput `json:"entries,omitempty"`
}

// PreparedBundleItem is a normalized/validated lorebook bundle item.
type PreparedBundleItem struct {
	Item        BundleItem
	Fingerprint string
}

// LoreEntryView is the shared read view consumed by lore resolution.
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

// Hooks are optional semantic validators wired at integration.
type Hooks struct {
	// NormalizeLoreSpec validates/normalizes an entry spec.
	NormalizeLoreSpec func(key string, spec json.RawMessage) (json.RawMessage, error)
}

func (h Hooks) normalizeLoreSpec(key string, spec json.RawMessage) (json.RawMessage, error) {
	if h.NormalizeLoreSpec != nil {
		return h.NormalizeLoreSpec(key, spec)
	}
	trimmed := bytes.TrimSpace(spec)
	if len(trimmed) == 0 {
		return nil, apperr.Validation("invalid lore entry spec", key+": spec is required")
	}
	if trimmed[0] != '{' {
		return nil, apperr.Validation("invalid lore entry spec", key+": spec must be a JSON object")
	}
	var v map[string]any
	if err := json.Unmarshal(trimmed, &v); err != nil {
		return nil, apperr.Validation("invalid lore entry spec", key+": "+err.Error())
	}
	return append(json.RawMessage(nil), trimmed...), nil
}

// Manager owns user lorebooks and their entries.
type Manager struct {
	db         *storage.DB
	clock      func() time.Time
	hooks      Hooks
	notify     func(kind, id string)
	assets     func(ctx context.Context, tx storage.Tx, kind, id string) error
	deleteRefs library.DeleteReferencePreparer
}

// New creates a lorebook manager over db.
func New(db *storage.DB, clock func() time.Time, hooks Hooks) *Manager {
	if clock == nil {
		clock = time.Now
	}
	return &Manager{db: db, clock: clock, hooks: hooks}
}

// SetNotifier installs a post-commit change callback (kind, id).
func (m *Manager) SetNotifier(fn func(kind, id string)) { m.notify = fn }

// SetAssetCleaner installs an optional asset cleanup hook invoked inside the
// book delete transaction with the transaction and owning entity ids.
func (m *Manager) SetAssetCleaner(fn func(ctx context.Context, tx storage.Tx, kind, id string) error) {
	m.assets = fn
}

// SetDeleteReferencePreparer installs the inbound reference guard invoked by
// DeleteBook before the profile write transaction and checked inside it.
func (m *Manager) SetDeleteReferencePreparer(fn library.DeleteReferencePreparer) {
	m.deleteRefs = fn
}

// PublishChange emits a post-commit library change notification for a book.
func (m *Manager) PublishChange(bookID string) {
	if m.notify != nil && bookID != "" {
		m.notify(kindName, bookID)
	}
}

// ResetTx deletes every lorebook and entry owned by the manager inside tx.
func (m *Manager) ResetTx(ctx context.Context, tx storage.Tx) error {
	if _, err := tx.Exec(ctx, `DELETE FROM lorebook_entry`); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `DELETE FROM lorebook`)
	return err
}

func (m *Manager) prepareBook(in BookInput) (BookInput, error) {
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" {
		return BookInput{}, apperr.Validation("lorebook name is required", "name")
	}
	if strings.TrimSpace(in.CreatedDate) != "" {
		if _, err := identity.ParseDate(in.CreatedDate); err != nil {
			return BookInput{}, err
		}
	}
	in.CreatedBy = strings.TrimSpace(in.CreatedBy)
	version, err := identity.NormalizeVersion(in.Version)
	if err != nil {
		return BookInput{}, err
	}
	in.Version = version
	in.Tags = library.CleanTags(in.Tags)
	in.Note = strings.TrimSpace(in.Note)
	return in, nil
}

func (m *Manager) prepareEntry(in EntryInput) (EntryInput, error) {
	in.Key = strings.TrimSpace(in.Key)
	if in.Key == "" {
		return EntryInput{}, apperr.Validation("lore entry key is required", "key")
	}
	spec, err := m.hooks.normalizeLoreSpec(in.Key, in.Spec)
	if err != nil {
		return EntryInput{}, err
	}
	in.Spec = spec
	return in, nil
}

type bookFingerprint struct {
	Name      string       `json:"name"`
	CreatedBy string       `json:"created_by"`
	Version   string       `json:"version"`
	Tags      []string     `json:"tags"`
	Note      string       `json:"note,omitempty"`
	Entries   []EntryInput `json:"entries"`
}

func positionValue(p *int) int {
	if p == nil {
		return 0
	}
	return *p
}

// PrepareBundleItem validates and canonicalizes a lorebook bundle item.
func (m *Manager) PrepareBundleItem(item BundleItem) (PreparedBundleItem, error) {
	raw := strings.TrimSpace(item.Name)
	if raw == "" {
		return PreparedBundleItem{}, apperr.Validation("lorebook name is required", "name")
	}
	canonical, display, err := identity.EnsureCanonicalOn(m.clock(), raw, "")
	if err != nil {
		return PreparedBundleItem{}, err
	}
	if err := identity.ValidateIncoming(raw, display); err != nil {
		return PreparedBundleItem{}, err
	}
	return m.prepareBundleNamed(item, canonical)
}

// PrepareForeignBundleItem is PrepareBundleItem for a foreign-format book: the
// whole name is the display name and is stamped with today's code.
func (m *Manager) PrepareForeignBundleItem(item BundleItem) (PreparedBundleItem, error) {
	canonical, display := identity.Stamp(m.clock(), item.Name)
	if display == "" {
		return PreparedBundleItem{}, apperr.Validation("lorebook name is required", "name")
	}
	return m.prepareBundleNamed(item, canonical)
}

// FingerprintAs is the fingerprint of a prepared book under another canonical
// name, used to compare a re-import with a stored book.
func (m *Manager) FingerprintAs(prepared PreparedBundleItem, name string) (string, error) {
	item := prepared.Item
	return identity.Fingerprint(bookFingerprint{
		Name: name, CreatedBy: item.CreatedBy, Version: item.Version,
		Tags: item.Tags, Note: item.Note, Entries: normalizedEntriesForFingerprint(item.Entries),
	})
}

func (m *Manager) prepareBundleNamed(item BundleItem, canonical string) (PreparedBundleItem, error) {
	book, err := m.prepareBook(BookInput{
		Name: canonical, CreatedBy: item.CreatedBy, Version: item.Version, Tags: item.Tags, Note: item.Note,
	})
	if err != nil {
		return PreparedBundleItem{}, err
	}
	entries := make([]EntryInput, len(item.Entries))
	seen := map[string]bool{}
	for i, rawEntry := range item.Entries {
		entry, err := m.prepareEntry(rawEntry)
		if err != nil {
			return PreparedBundleItem{}, apperr.Validation("invalid lorebook entry", fmt.Sprintf("entries[%d]: %v", i, err))
		}
		if seen[entry.Key] {
			return PreparedBundleItem{}, apperr.Validation("duplicate lore entry key", entry.Key)
		}
		seen[entry.Key] = true
		entries[i] = entry
	}
	normalized := BundleItem{
		Name: book.Name, CreatedBy: book.CreatedBy, Version: book.Version, Tags: book.Tags, Note: book.Note, Entries: entries,
	}
	fp, err := identity.Fingerprint(bookFingerprint{
		Name: normalized.Name, CreatedBy: normalized.CreatedBy, Version: normalized.Version,
		Tags: normalized.Tags, Note: normalized.Note, Entries: normalizedEntriesForFingerprint(entries),
	})
	if err != nil {
		return PreparedBundleItem{}, err
	}
	return PreparedBundleItem{Item: normalized, Fingerprint: fp}, nil
}

func normalizedEntriesForFingerprint(entries []EntryInput) []EntryInput {
	sorted := append([]EntryInput(nil), entries...)
	sort.SliceStable(sorted, func(i, j int) bool {
		pi, pj := positionValue(sorted[i].Position), positionValue(sorted[j].Position)
		if pi != pj {
			return pi < pj
		}
		return sorted[i].Key < sorted[j].Key
	})
	out := make([]EntryInput, len(sorted))
	for i, entry := range sorted {
		pos := positionValue(entry.Position)
		out[i] = EntryInput{Key: entry.Key, Position: &pos, Spec: entry.Spec}
	}
	return out
}

// FingerprintExisting returns the fingerprint of a stored book and its entries.
func (m *Manager) FingerprintExisting(ctx context.Context, tx storage.Tx, book Book) (string, error) {
	entries, err := m.ListEntriesTx(ctx, tx, book.ID)
	if err != nil {
		return "", err
	}
	inputs := make([]EntryInput, len(entries))
	for i, entry := range entries {
		pos := entry.Position
		inputs[i] = EntryInput{Key: entry.Key, Position: &pos, Spec: entry.Spec}
	}
	in := BookInput{Name: book.Name, CreatedBy: book.CreatedBy, Version: book.Version, Tags: book.Tags, Note: book.Note}
	return identity.Fingerprint(bookFingerprint{
		Name: in.Name, CreatedBy: in.CreatedBy, Version: in.Version, Tags: in.Tags, Note: in.Note,
		Entries: normalizedEntriesForFingerprint(inputs),
	})
}

// CreateBook inserts a new user lorebook.
func (m *Manager) CreateBook(ctx context.Context, in BookInput) (Book, error) {
	var out Book
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.CreateBookTx(ctx, tx, in)
		return err
	})
	if err != nil {
		return Book{}, err
	}
	m.PublishChange(out.ID)
	return out, nil
}

// CreateBookTx inserts a new book inside tx; the name is a display name
// stamped with today's code and duplicate names allocate the next free slot.
func (m *Manager) CreateBookTx(ctx context.Context, tx storage.Tx, in BookInput) (Book, error) {
	display := strings.TrimSpace(in.Name)
	if err := identity.ValidateDisplay(display); err != nil {
		return Book{}, err
	}
	code := identity.Prefix(m.clock())
	if strings.TrimSpace(in.CreatedDate) != "" {
		var err error
		code, err = identity.CodeForDate(in.CreatedDate)
		if err != nil {
			return Book{}, err
		}
	}
	taken := func(candidate string) bool {
		_, err := m.getBookByNameTx(ctx, tx, candidate)
		return err == nil
	}
	canonical, err := identity.Allocate(code, display, taken)
	if err != nil {
		return Book{}, err
	}
	prepared, err := m.prepareBook(in)
	if err != nil {
		return Book{}, err
	}
	prepared.Name = canonical
	return m.insertBookTx(ctx, tx, prepared)
}

func (m *Manager) insertBookTx(ctx context.Context, tx storage.Tx, in BookInput) (Book, error) {
	if existing, err := m.getBookByNameTx(ctx, tx, in.Name); err == nil {
		return Book{}, apperr.Conflict(fmt.Sprintf("lorebook %q already exists", in.Name), existing)
	} else if !apperr.Is(err, apperr.CodeNotFound) {
		return Book{}, err
	}
	now := m.clock().UnixMilli()
	book := Book{
		ID: library.NewID(), Name: in.Name, DisplayName: identity.DisplayName(in.Name),
		CreatedDate: identity.CreatedDate(in.Name),
		Home:        Home, CreatedBy: in.CreatedBy, Version: in.Version,
		Tags: in.Tags, Note: in.Note, CreatedAt: now, UpdatedAt: now, Revision: 1,
	}
	if book.Tags == nil {
		book.Tags = []string{}
	}
	tagsJSON, err := json.Marshal(book.Tags)
	if err != nil {
		return Book{}, apperr.Internal(err)
	}
	_, err = tx.Exec(ctx, `INSERT INTO lorebook
		(id, name, display_name, home, created_by, version, tags_json, note, created_at, updated_at, revision)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		book.ID, book.Name, book.DisplayName, book.Home, book.CreatedBy, book.Version, string(tagsJSON), book.Note,
		book.CreatedAt, book.UpdatedAt, book.Revision)
	if err != nil {
		if errors.Is(err, storage.ErrConstraint) {
			if current, gerr := m.getBookByNameTx(ctx, tx, book.Name); gerr == nil {
				return Book{}, apperr.Conflict(fmt.Sprintf("lorebook %q already exists", book.Name), current)
			}
			return Book{}, apperr.Conflict(fmt.Sprintf("lorebook %q already exists", book.Name), nil)
		}
		return Book{}, err
	}
	return book, nil
}

// CreateBookWithEntriesTx inserts a book (at an explicit prepared canonical
// name) and its entries inside tx; used by bundle imports.
func (m *Manager) CreateBookWithEntriesTx(ctx context.Context, tx storage.Tx, item BundleItem) (Book, []EntryRecord, error) {
	raw := strings.TrimSpace(item.Name)
	if raw == "" {
		return Book{}, nil, apperr.Validation("lorebook name is required", "name")
	}
	canonical := raw
	if !identity.HasPrefix(canonical) {
		canonical = identity.Canonical(identity.Prefix(m.clock()), raw)
	}
	book, err := m.insertBookTx(ctx, tx, BookInput{
		Name: canonical, CreatedBy: item.CreatedBy, Version: item.Version, Tags: item.Tags, Note: item.Note,
	})
	if err != nil {
		return Book{}, nil, err
	}
	now := m.clock().UnixMilli()
	records := make([]EntryRecord, 0, len(item.Entries))
	for i, entry := range item.Entries {
		position := i
		if entry.Position != nil {
			position = *entry.Position
		}
		record := EntryRecord{
			ID: library.NewID(), BookID: book.ID, Key: entry.Key, Position: position,
			Spec: entry.Spec, CreatedAt: now, UpdatedAt: now, Revision: 1,
		}
		if err := m.insertEntryRowTx(ctx, tx, record); err != nil {
			return Book{}, nil, err
		}
		records = append(records, record)
	}
	return book, records, nil
}

// ReplaceBookWithEntriesTx updates a book (kept id) and replaces its entries
// inside tx; used by bundle imports.
func (m *Manager) ReplaceBookWithEntriesTx(ctx context.Context, tx storage.Tx, id string, expectedRevision int64, item BundleItem) (Book, []EntryRecord, error) {
	current, err := m.GetBookTx(ctx, tx, id)
	if err != nil {
		return Book{}, nil, err
	}
	if current.Revision != expectedRevision {
		return Book{}, nil, apperr.Conflict("lorebook revision conflict", current)
	}
	display := identity.DisplayName(item.Name)
	code := identity.KeepCode(identity.CodeOf(current.Name), m.clock())
	item.Name = identity.Canonical(code, display)
	now := m.clock().UnixMilli()
	tagsJSON, _ := json.Marshal(item.Tags)
	if item.Tags == nil {
		tagsJSON = []byte("[]")
	}
	matched, err := storage.ExecCAS(ctx, tx, `UPDATE lorebook SET name = ?, display_name = ?, created_by = ?, version = ?, tags_json = ?, note = ?, updated_at = ?, revision = ?
		WHERE id = ? AND revision = ?`,
		item.Name, identity.DisplayName(item.Name), item.CreatedBy, item.Version, string(tagsJSON), item.Note, now, current.Revision+1, current.ID, expectedRevision)
	if err != nil {
		if errors.Is(err, storage.ErrConstraint) {
			return Book{}, nil, apperr.Conflict(fmt.Sprintf("lorebook %q already exists", item.Name), nil)
		}
		return Book{}, nil, err
	}
	if !matched {
		fresh, gerr := m.GetBookTx(ctx, tx, current.ID)
		if gerr != nil {
			return Book{}, nil, gerr
		}
		return Book{}, nil, apperr.Conflict("lorebook revision conflict", fresh)
	}
	// An entry that is still there keeps its id, also under a new name: chats
	// switch, change and remove entries by it.
	before, err := m.ListEntriesTx(ctx, tx, current.ID)
	if err != nil {
		return Book{}, nil, err
	}
	kept := make(map[string]EntryRecord, len(before))
	stored, incoming := make([]lore.Named, len(before)), make([]lore.Named, len(item.Entries))
	for i, entry := range before {
		kept[entry.ID] = entry
		stored[i] = lore.Named{ID: entry.ID, Key: entry.Key, Spec: entry.Spec}
	}
	for i, entry := range item.Entries {
		incoming[i] = lore.Named{ID: entry.ID, Key: entry.Key, Spec: entry.Spec}
	}
	same := lore.SameEntries(stored, incoming)
	if _, err := tx.Exec(ctx, `DELETE FROM lorebook_entry WHERE book_id = ?`, current.ID); err != nil {
		return Book{}, nil, err
	}
	records := make([]EntryRecord, 0, len(item.Entries))
	for i, entry := range item.Entries {
		position := i
		if entry.Position != nil {
			position = *entry.Position
		}
		record := EntryRecord{
			ID: library.NewID(), BookID: current.ID, Key: entry.Key, Position: position,
			Spec: entry.Spec, CreatedAt: now, UpdatedAt: now, Revision: 1,
		}
		if old, ok := kept[same[i]]; ok {
			record.ID, record.CreatedAt, record.Revision = old.ID, old.CreatedAt, old.Revision+1
		}
		if err := m.insertEntryRowTx(ctx, tx, record); err != nil {
			return Book{}, nil, err
		}
		records = append(records, record)
	}
	updated := current
	updated.Name, updated.DisplayName = item.Name, identity.DisplayName(item.Name)
	updated.CreatedDate = identity.CreatedDate(item.Name)
	updated.CreatedBy, updated.Version, updated.Tags, updated.Note = item.CreatedBy, item.Version, item.Tags, item.Note
	if updated.Tags == nil {
		updated.Tags = []string{}
	}
	updated.UpdatedAt = now
	updated.Revision = current.Revision + 1
	return updated, records, nil
}

// GetBook returns one book by id.
func (m *Manager) GetBook(ctx context.Context, id string) (Book, error) {
	var out Book
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.GetBookTx(ctx, tx, id)
		return err
	})
	return out, err
}

// GetBookTx returns one book by id inside tx.
func (m *Manager) GetBookTx(ctx context.Context, tx storage.Tx, id string) (Book, error) {
	row := tx.QueryRow(ctx, bookColumns+` FROM lorebook WHERE id = ?`, strings.TrimSpace(id))
	book, err := scanBook(row)
	if errors.Is(err, storage.ErrNoRows) {
		return Book{}, apperr.NotFound("lorebook not found")
	}
	return book, err
}

// GetBookByName returns one book by name.
func (m *Manager) GetBookByName(ctx context.Context, name string) (Book, error) {
	var out Book
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.getBookByNameTx(ctx, tx, name)
		return err
	})
	return out, err
}

// GetBookByNameTx returns one book by name inside tx.
func (m *Manager) GetBookByNameTx(ctx context.Context, tx storage.Tx, name string) (Book, error) {
	return m.getBookByNameTx(ctx, tx, name)
}

func (m *Manager) getBookByNameTx(ctx context.Context, tx storage.Tx, name string) (Book, error) {
	row := tx.QueryRow(ctx, bookColumns+` FROM lorebook WHERE name = ?`, strings.TrimSpace(name))
	book, err := scanBook(row)
	if errors.Is(err, storage.ErrNoRows) {
		return Book{}, apperr.NotFound("lorebook not found")
	}
	return book, err
}

// ListBooks returns all user lorebooks sorted by name.
func (m *Manager) ListBooks(ctx context.Context) ([]Book, error) {
	var out []Book
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.ListBooksTx(ctx, tx)
		return err
	})
	return out, err
}

// ListBooksTx returns all lorebooks sorted by name inside tx.
func (m *Manager) ListBooksTx(ctx context.Context, tx storage.Tx) ([]Book, error) {
	rows, err := tx.Query(ctx, bookColumns+` FROM lorebook ORDER BY name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Book{}
	for rows.Next() {
		book, err := scanBook(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, book)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// UpdateBook updates book metadata by id with CAS on expectedRevision.
func (m *Manager) UpdateBook(ctx context.Context, id string, expectedRevision int64, in BookInput) (Book, error) {
	var out Book
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.UpdateBookTx(ctx, tx, id, expectedRevision, in)
		return err
	})
	if err != nil {
		return Book{}, err
	}
	m.PublishChange(out.ID)
	return out, nil
}

// UpdateBookTx updates book metadata inside tx.
func (m *Manager) UpdateBookTx(ctx context.Context, tx storage.Tx, id string, expectedRevision int64, in BookInput) (Book, error) {
	current, err := m.GetBookTx(ctx, tx, id)
	if err != nil {
		return Book{}, err
	}
	if current.Revision != expectedRevision {
		return Book{}, apperr.Conflict("lorebook revision conflict", current)
	}
	display, err := identity.UpdateDisplay(current.Name, in.Name)
	if err != nil {
		return Book{}, err
	}
	code, err := identity.UpdateCode(current.Name, in.CreatedDate, m.clock())
	if err != nil {
		return Book{}, err
	}
	canonical := identity.Canonical(code, display)
	prepared, err := m.prepareBook(in)
	if err != nil {
		return Book{}, err
	}
	prepared.Name = canonical
	if prepared.Name != current.Name {
		if other, gerr := m.getBookByNameTx(ctx, tx, prepared.Name); gerr == nil && other.ID != current.ID {
			return Book{}, apperr.Conflict(fmt.Sprintf("lorebook %q already exists", prepared.Name), other)
		} else if gerr != nil && !apperr.Is(gerr, apperr.CodeNotFound) {
			return Book{}, gerr
		}
	}
	now := m.clock().UnixMilli()
	tagsJSON, err := json.Marshal(prepared.Tags)
	if err != nil {
		return Book{}, apperr.Internal(err)
	}
	matched, err := storage.ExecCAS(ctx, tx, `UPDATE lorebook SET name = ?, display_name = ?, created_by = ?, version = ?, tags_json = ?, note = ?, updated_at = ?, revision = ?
		WHERE id = ? AND revision = ?`,
		prepared.Name, identity.DisplayName(prepared.Name), prepared.CreatedBy, prepared.Version, string(tagsJSON), prepared.Note, now, current.Revision+1, current.ID, expectedRevision)
	if err != nil {
		if errors.Is(err, storage.ErrConstraint) {
			return Book{}, apperr.Conflict(fmt.Sprintf("lorebook %q already exists", prepared.Name), nil)
		}
		return Book{}, err
	}
	if !matched {
		fresh, gerr := m.GetBookTx(ctx, tx, current.ID)
		if gerr != nil {
			return Book{}, gerr
		}
		return Book{}, apperr.Conflict("lorebook revision conflict", fresh)
	}
	updated := current
	updated.Name, updated.DisplayName = prepared.Name, identity.DisplayName(prepared.Name)
	updated.CreatedDate = identity.CreatedDate(prepared.Name)
	updated.CreatedBy, updated.Version, updated.Tags, updated.Note = prepared.CreatedBy, prepared.Version, prepared.Tags, prepared.Note
	updated.UpdatedAt, updated.Revision = now, current.Revision+1
	return updated, nil
}

// DeleteBook removes a book and cascades its entries by id with CAS after the
// inbound reference guard passes.
func (m *Manager) DeleteBook(ctx context.Context, id string, expectedRevision int64) error {
	check, release, err := library.PrepareDeleteReferenceCheck(ctx, m.deleteRefs, id)
	if err != nil {
		return err
	}
	if release != nil {
		defer release()
	}
	err = m.db.Write(ctx, func(tx storage.Tx) error {
		return m.deleteBookTx(ctx, tx, id, expectedRevision, check)
	})
	if err != nil {
		return err
	}
	m.PublishChange(strings.TrimSpace(id))
	return nil
}

func (m *Manager) deleteBookTx(ctx context.Context, tx storage.Tx, id string, expectedRevision int64, check library.ReferenceCheck) error {
	current, err := m.GetBookTx(ctx, tx, id)
	if err != nil {
		return err
	}
	if current.Revision != expectedRevision {
		return apperr.Conflict("lorebook revision conflict", current)
	}
	if check != nil {
		if err := check(ctx, tx); err != nil {
			return err
		}
	}
	if m.assets != nil {
		if err := m.assets(ctx, tx, kindName, current.ID); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(ctx, `DELETE FROM lorebook_entry WHERE book_id = ?`, current.ID); err != nil {
		return err
	}
	matched, err := storage.ExecCAS(ctx, tx, `DELETE FROM lorebook WHERE id = ? AND revision = ?`, current.ID, expectedRevision)
	if err != nil {
		return err
	}
	if !matched {
		fresh, gerr := m.GetBookTx(ctx, tx, current.ID)
		if gerr != nil {
			return gerr
		}
		return apperr.Conflict("lorebook revision conflict", fresh)
	}
	return nil
}

// ListEntries returns one book's entries ordered by position then key.
func (m *Manager) ListEntries(ctx context.Context, bookID string) ([]EntryRecord, error) {
	var out []EntryRecord
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		if _, err := m.GetBookTx(ctx, tx, bookID); err != nil {
			return err
		}
		var err error
		out, err = m.ListEntriesTx(ctx, tx, bookID)
		return err
	})
	return out, err
}

// ListEntriesTx returns a book's entries in order inside tx.
func (m *Manager) ListEntriesTx(ctx context.Context, tx storage.Tx, bookID string) ([]EntryRecord, error) {
	rows, err := tx.Query(ctx, entryColumns+` FROM lorebook_entry WHERE book_id = ? ORDER BY position, entry_key, id`, bookID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []EntryRecord{}
	for rows.Next() {
		record, err := scanEntryRecord(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, record)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// EntrySpecs returns the entry specs of every book, or only of bookID when it
// is set, by book id.
func (m *Manager) EntrySpecs(ctx context.Context, bookID string) (map[string][]json.RawMessage, error) {
	var out map[string][]json.RawMessage
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		var err error
		out, err = library.EntrySpecs(ctx, tx, `SELECT book_id, spec_json FROM lorebook_entry`, bookID)
		return err
	})
	return out, err
}

// CreateEntry adds one entry to a book.
func (m *Manager) CreateEntry(ctx context.Context, bookID string, in EntryInput) (EntryRecord, error) {
	var out EntryRecord
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.CreateEntryTx(ctx, tx, bookID, in)
		return err
	})
	if err != nil {
		return EntryRecord{}, err
	}
	m.PublishChange(strings.TrimSpace(bookID))
	return out, nil
}

// CreateEntryTx adds one entry inside tx.
func (m *Manager) CreateEntryTx(ctx context.Context, tx storage.Tx, bookID string, in EntryInput) (EntryRecord, error) {
	book, err := m.GetBookTx(ctx, tx, bookID)
	if err != nil {
		return EntryRecord{}, err
	}
	prepared, err := m.prepareEntry(in)
	if err != nil {
		return EntryRecord{}, err
	}
	if existing, gerr := m.getEntryByKeyTx(ctx, tx, book.ID, prepared.Key); gerr == nil {
		return EntryRecord{}, apperr.Conflict(fmt.Sprintf("lore entry %q already exists", prepared.Key), existing)
	} else if !apperr.Is(gerr, apperr.CodeNotFound) {
		return EntryRecord{}, gerr
	}
	position := 0
	if prepared.Position != nil {
		position = *prepared.Position
	} else {
		var maxPos int64
		if err := tx.QueryRow(ctx, `SELECT COALESCE(MAX(position), -1) FROM lorebook_entry WHERE book_id = ?`, book.ID).Scan(&maxPos); err != nil {
			return EntryRecord{}, err
		}
		position = int(maxPos) + 1
	}
	now := m.clock().UnixMilli()
	record := EntryRecord{
		ID: library.NewID(), BookID: book.ID, Key: prepared.Key, Position: position,
		Spec: prepared.Spec, CreatedAt: now, UpdatedAt: now, Revision: 1,
	}
	if err := m.insertEntryRowTx(ctx, tx, record); err != nil {
		return EntryRecord{}, err
	}
	return record, nil
}

func (m *Manager) insertEntryRowTx(ctx context.Context, tx storage.Tx, record EntryRecord) error {
	_, err := tx.Exec(ctx, `INSERT INTO lorebook_entry
		(id, book_id, entry_key, position, spec_json, created_at, updated_at, revision)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		record.ID, record.BookID, record.Key, record.Position, string(record.Spec),
		record.CreatedAt, record.UpdatedAt, record.Revision)
	if err != nil {
		if errors.Is(err, storage.ErrConstraint) {
			if current, gerr := m.getEntryByKeyTx(ctx, tx, record.BookID, record.Key); gerr == nil {
				return apperr.Conflict(fmt.Sprintf("lore entry %q already exists", record.Key), current)
			}
			return apperr.Conflict(fmt.Sprintf("lore entry %q already exists", record.Key), nil)
		}
		return err
	}
	return nil
}

// GetEntry returns one entry by book id and entry id.
func (m *Manager) GetEntry(ctx context.Context, bookID, entryID string) (EntryRecord, error) {
	var out EntryRecord
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.GetEntryTx(ctx, tx, bookID, entryID)
		return err
	})
	return out, err
}

// GetEntryTx returns one entry inside tx.
func (m *Manager) GetEntryTx(ctx context.Context, tx storage.Tx, bookID, entryID string) (EntryRecord, error) {
	row := tx.QueryRow(ctx, entryColumns+` FROM lorebook_entry WHERE id = ? AND book_id = ?`, strings.TrimSpace(entryID), strings.TrimSpace(bookID))
	record, err := scanEntryRecord(row)
	if errors.Is(err, storage.ErrNoRows) {
		return EntryRecord{}, apperr.NotFound("lore entry not found")
	}
	return record, err
}

func (m *Manager) getEntryByKeyTx(ctx context.Context, tx storage.Tx, bookID, key string) (EntryRecord, error) {
	row := tx.QueryRow(ctx, entryColumns+` FROM lorebook_entry WHERE book_id = ? AND entry_key = ?`, bookID, key)
	record, err := scanEntryRecord(row)
	if errors.Is(err, storage.ErrNoRows) {
		return EntryRecord{}, apperr.NotFound("lore entry not found")
	}
	return record, err
}

// UpdateEntry updates one entry with CAS on expectedRevision.
func (m *Manager) UpdateEntry(ctx context.Context, bookID, entryID string, expectedRevision int64, in EntryUpdate) (EntryRecord, error) {
	var out EntryRecord
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.UpdateEntryTx(ctx, tx, bookID, entryID, expectedRevision, in)
		return err
	})
	if err != nil {
		return EntryRecord{}, err
	}
	m.PublishChange(strings.TrimSpace(bookID))
	return out, nil
}

// UpdateEntryTx updates one entry inside tx.
func (m *Manager) UpdateEntryTx(ctx context.Context, tx storage.Tx, bookID, entryID string, expectedRevision int64, in EntryUpdate) (EntryRecord, error) {
	current, err := m.GetEntryTx(ctx, tx, bookID, entryID)
	if err != nil {
		return EntryRecord{}, err
	}
	if current.Revision != expectedRevision {
		return EntryRecord{}, apperr.Conflict("lore entry revision conflict", current)
	}
	key := current.Key
	if in.Key != nil {
		key = strings.TrimSpace(*in.Key)
		if key == "" {
			return EntryRecord{}, apperr.Validation("lore entry key is required", "key")
		}
	}
	position := current.Position
	if in.Position != nil {
		position = *in.Position
	}
	spec := current.Spec
	if len(bytes.TrimSpace(in.Spec)) > 0 {
		spec, err = m.hooks.normalizeLoreSpec(key, in.Spec)
		if err != nil {
			return EntryRecord{}, err
		}
	}
	if key != current.Key {
		if other, gerr := m.getEntryByKeyTx(ctx, tx, current.BookID, key); gerr == nil && other.ID != current.ID {
			return EntryRecord{}, apperr.Conflict(fmt.Sprintf("lore entry %q already exists", key), other)
		} else if gerr != nil && !apperr.Is(gerr, apperr.CodeNotFound) {
			return EntryRecord{}, gerr
		}
	}
	now := m.clock().UnixMilli()
	updated := current
	updated.Key, updated.Position, updated.Spec = key, position, spec
	updated.UpdatedAt, updated.Revision = now, current.Revision+1
	matched, err := storage.ExecCAS(ctx, tx, `UPDATE lorebook_entry SET entry_key = ?, position = ?, spec_json = ?, updated_at = ?, revision = ?
		WHERE id = ? AND revision = ?`,
		updated.Key, updated.Position, string(updated.Spec), updated.UpdatedAt, updated.Revision, updated.ID, expectedRevision)
	if err != nil {
		if errors.Is(err, storage.ErrConstraint) {
			return EntryRecord{}, apperr.Conflict(fmt.Sprintf("lore entry %q already exists", updated.Key), nil)
		}
		return EntryRecord{}, err
	}
	if !matched {
		fresh, gerr := m.GetEntryTx(ctx, tx, current.BookID, current.ID)
		if gerr != nil {
			return EntryRecord{}, gerr
		}
		return EntryRecord{}, apperr.Conflict("lore entry revision conflict", fresh)
	}
	return updated, nil
}

// DeleteEntry removes one entry with CAS on expectedRevision.
func (m *Manager) DeleteEntry(ctx context.Context, bookID, entryID string, expectedRevision int64) error {
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		return m.DeleteEntryTx(ctx, tx, bookID, entryID, expectedRevision)
	})
	if err != nil {
		return err
	}
	m.PublishChange(strings.TrimSpace(bookID))
	return nil
}

// DeleteEntryTx removes one entry inside tx.
func (m *Manager) DeleteEntryTx(ctx context.Context, tx storage.Tx, bookID, entryID string, expectedRevision int64) error {
	current, err := m.GetEntryTx(ctx, tx, bookID, entryID)
	if err != nil {
		return err
	}
	if current.Revision != expectedRevision {
		return apperr.Conflict("lore entry revision conflict", current)
	}
	matched, err := storage.ExecCAS(ctx, tx, `DELETE FROM lorebook_entry WHERE id = ? AND revision = ?`, current.ID, expectedRevision)
	if err != nil {
		return err
	}
	if !matched {
		fresh, gerr := m.GetEntryTx(ctx, tx, current.BookID, current.ID)
		if gerr != nil {
			return gerr
		}
		return apperr.Conflict("lore entry revision conflict", fresh)
	}
	return nil
}

// ReorderEntries applies ids order to a book's entries: listed ids come first
// in order, unlisted entries keep their relative order after. expectedRevision,
// when non-zero, must match the book revision. The book revision is bumped
// when positions change.
func (m *Manager) ReorderEntries(ctx context.Context, bookID string, ids []string, expectedRevision int64) ([]EntryRecord, error) {
	var out []EntryRecord
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.ReorderEntriesTx(ctx, tx, bookID, ids, expectedRevision)
		return err
	})
	if err != nil {
		return nil, err
	}
	m.PublishChange(strings.TrimSpace(bookID))
	return out, nil
}

// ReorderEntriesTx applies ids order inside tx.
func (m *Manager) ReorderEntriesTx(ctx context.Context, tx storage.Tx, bookID string, ids []string, expectedRevision int64) ([]EntryRecord, error) {
	book, err := m.GetBookTx(ctx, tx, bookID)
	if err != nil {
		return nil, err
	}
	if expectedRevision > 0 && book.Revision != expectedRevision {
		return nil, apperr.Conflict("lorebook revision conflict", book)
	}
	entries, err := m.ListEntriesTx(ctx, tx, book.ID)
	if err != nil {
		return nil, err
	}
	known := make(map[string]bool, len(entries))
	for _, entry := range entries {
		known[entry.ID] = true
	}
	ordered := make([]string, 0, len(entries))
	seen := make(map[string]bool, len(entries))
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if !known[id] || seen[id] {
			continue
		}
		seen[id] = true
		ordered = append(ordered, id)
	}
	for _, entry := range entries {
		if !seen[entry.ID] {
			ordered = append(ordered, entry.ID)
		}
	}
	byID := make(map[string]EntryRecord, len(entries))
	for _, entry := range entries {
		byID[entry.ID] = entry
	}
	now := m.clock().UnixMilli()
	changed := false
	for i, id := range ordered {
		entry := byID[id]
		if entry.Position == i {
			continue
		}
		changed = true
		if _, err := tx.Exec(ctx, `UPDATE lorebook_entry SET position = ?, updated_at = ?, revision = revision + 1 WHERE id = ?`, i, now, id); err != nil {
			return nil, err
		}
	}
	if changed {
		if _, err := tx.Exec(ctx, `UPDATE lorebook SET updated_at = ?, revision = revision + 1 WHERE id = ?`, now, book.ID); err != nil {
			return nil, err
		}
	}
	return m.ListEntriesTx(ctx, tx, book.ID)
}

// BookLoreEntries returns one book's entries as lore views (G4).
func (m *Manager) BookLoreEntries(ctx context.Context, bookID string) ([]LoreEntryView, error) {
	book, err := m.GetBook(ctx, bookID)
	if err != nil {
		return nil, err
	}
	entries, err := m.ListEntries(ctx, book.ID)
	if err != nil {
		return nil, err
	}
	return buildLoreViews(book, entries, 1), nil
}

// BookLoreEntriesByIds returns the entries of the attached user books in
// attachment ref order with sequential view ids (G4). Missing books are
// skipped so dangling chat attachment refs never break prompt assembly.
func (m *Manager) BookLoreEntriesByIds(ctx context.Context, bookIDs []string) ([]LoreEntryView, error) {
	out := []LoreEntryView{}
	nextID := int64(1)
	for _, rawID := range bookIDs {
		bookID := strings.TrimSpace(rawID)
		if bookID == "" {
			continue
		}
		book, err := m.GetBook(ctx, bookID)
		if err != nil {
			if apperr.Is(err, apperr.CodeNotFound) {
				continue
			}
			return nil, err
		}
		entries, err := m.ListEntries(ctx, book.ID)
		if err != nil {
			return nil, err
		}
		views := buildLoreViews(book, entries, nextID)
		out = append(out, views...)
		nextID += int64(len(views))
	}
	return out, nil
}

// LoreEntries returns all user lorebook entries across books (G4).
func (m *Manager) LoreEntries(ctx context.Context) ([]LoreEntryView, error) {
	books, err := m.ListBooks(ctx)
	if err != nil {
		return nil, err
	}
	out := []LoreEntryView{}
	nextID := int64(1)
	for _, book := range books {
		entries, err := m.ListEntries(ctx, book.ID)
		if err != nil {
			return nil, err
		}
		views := buildLoreViews(book, entries, nextID)
		out = append(out, views...)
		nextID += int64(len(views))
	}
	return out, nil
}

func buildLoreViews(book Book, entries []EntryRecord, startID int64) []LoreEntryView {
	out := make([]LoreEntryView, 0, len(entries))
	for i, entry := range entries {
		out = append(out, LoreEntryView{
			ID: startID + int64(i), Home: LoreHome, BookID: book.ID, BookName: book.Name,
			Key: entry.Key, Position: entry.Position, Spec: entry.Spec, Ref: "book:" + entry.ID,
		})
	}
	return out
}

const (
	bookColumns  = `SELECT id, name, display_name, home, created_by, version, tags_json, note, created_at, updated_at, revision`
	entryColumns = `SELECT id, book_id, entry_key, position, spec_json, created_at, updated_at, revision`
)

func scanBook(row storage.Row) (Book, error) {
	var (
		book     Book
		tagsJSON string
	)
	if err := row.Scan(&book.ID, &book.Name, &book.DisplayName, &book.Home, &book.CreatedBy, &book.Version,
		&tagsJSON, &book.Note, &book.CreatedAt, &book.UpdatedAt, &book.Revision); err != nil {
		return Book{}, err
	}
	if strings.TrimSpace(tagsJSON) != "" {
		if err := json.Unmarshal([]byte(tagsJSON), &book.Tags); err != nil {
			return Book{}, apperr.Internal(fmt.Errorf("lorebook tags: %w", err))
		}
	}
	if book.Tags == nil {
		book.Tags = []string{}
	}
	book.CreatedDate = identity.CreatedDate(book.Name)
	return book, nil
}

func scanEntryRecord(row storage.Row) (EntryRecord, error) {
	var (
		record   EntryRecord
		specJSON string
	)
	if err := row.Scan(&record.ID, &record.BookID, &record.Key, &record.Position, &specJSON,
		&record.CreatedAt, &record.UpdatedAt, &record.Revision); err != nil {
		return EntryRecord{}, err
	}
	record.Spec = json.RawMessage(append([]byte(nil), specJSON...))
	return record, nil
}
