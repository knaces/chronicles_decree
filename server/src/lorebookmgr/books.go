package lorebookmgr

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/notify"
	"chronicles-decree/server/src/refs"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/universe"
)

// BookQuery filters the book list. ChatID > 0 restricts the result to
// books attached to that chat (chat book + universe book + user refs).
type BookQuery struct {
	Type   Type
	ID     string
	Return Return
	Query  string
	ChatID int64
}

// Book is one book summary. Entries is []string for ReturnEntries and
// map[string]lorebooks.Spec for ReturnComplete; omitted for ReturnBooks.
// Book is one book summary. Entries is []string for ReturnEntries and
// map[string]lorebooks.Spec for ReturnComplete; omitted for ReturnBooks.
type Book struct {
	Type  Type   `json:"type"`
	ID    string `json:"id"`
	Name  string `json:"name"`
	Count int    `json:"count"`
	// User books only: sharing metadata (blank until set by an import).
	CreatedBy string `json:"created_by,omitempty"`
	Version   string `json:"version,omitempty"`
	// UpdatedAtToken is the book's compare token (user books only; other
	// homes have no token column).
	UpdatedAtToken string `json:"updated_at_token,omitempty"`

	names []string
	specs map[string]lorebooks.Spec
}

// MarshalJSON emits the union `entries` field selected by return mode.
func (b Book) MarshalJSON() ([]byte, error) {
	type bookJSON struct {
		Type           Type   `json:"type"`
		ID             string `json:"id"`
		Name           string `json:"name"`
		Count          int    `json:"count"`
		CreatedBy      string `json:"created_by,omitempty"`
		Version        string `json:"version,omitempty"`
		UpdatedAtToken string `json:"updated_at_token,omitempty"`
		Entries        any    `json:"entries,omitempty"`
	}
	var entries any
	switch {
	case b.specs != nil:
		entries = b.specs
	case b.names != nil:
		entries = b.names
	}
	return json.Marshal(bookJSON{
		Type: b.Type, ID: b.ID, Name: b.Name, Count: b.Count,
		CreatedBy: b.CreatedBy, Version: b.Version, UpdatedAtToken: b.UpdatedAtToken,
		Entries: entries,
	})
}

// EntryNames returns the entry names when return=entries was used.
func (b Book) EntryNames() []string {
	return append([]string(nil), b.names...)
}

// EntrySpecs returns full specs when return=complete was used.
func (b Book) EntrySpecs() map[string]lorebooks.Spec {
	if b.specs == nil {
		return nil
	}
	out := make(map[string]lorebooks.Spec, len(b.specs))
	for name, spec := range b.specs {
		out[name] = spec
	}
	return out
}

// BookDetail is the whole book (all specs keyed by entry name).
// BookDetail is the whole book (all specs keyed by entry name).
type BookDetail struct {
	Type      Type                      `json:"type"`
	ID        string                    `json:"id"`
	Name      string                    `json:"name"`
	CreatedBy string                    `json:"created_by,omitempty"`
	Version   string                    `json:"version,omitempty"`
	// UpdatedAtToken is the book's compare token (user books only; other
	// homes have no token column). A whole-book PUT sends it back as
	// expected_updated_at.
	UpdatedAtToken string                    `json:"updated_at_token,omitempty"`
	Entries        map[string]lorebooks.Spec `json:"entries"`
}

// Compressor previews a compressed candidate for one lore entry. It must not
// write anything; the caller decides whether to accept the result.
// Books lists book summaries. Type/id narrow the list; ChatID restricts
// to books attached to one chat; return selects books, entry names, or
// the complete dataset.
func (m *Manager) Books(ctx context.Context, q BookQuery) ([]Book, error) {
	typ, err := ParseType(string(q.Type))
	if err != nil {
		return nil, err
	}
	mode, err := ParseReturn(string(q.Return))
	if err != nil {
		return nil, err
	}
	id := strings.TrimSpace(q.ID)
	if id != "" && typ == "" {
		return nil, fmt.Errorf("%w: type is required when id is provided", apperr.ErrValidation)
	}
	var out []Book
	if q.ChatID > 0 {
		out, err = m.chatBooks(ctx, q.ChatID, typ, id, mode)
	} else {
		out, err = m.allBooks(ctx, typ, id, mode)
	}
	if err != nil {
		return nil, err
	}
	if needle := strings.ToLower(strings.TrimSpace(q.Query)); needle != "" {
		filtered := out[:0]
		for _, book := range out {
			if bookMatches(book, needle) {
				filtered = append(filtered, book)
			}
		}
		out = filtered
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Type != out[j].Type {
			return typeRank(out[i].Type) < typeRank(out[j].Type)
		}
		return out[i].Name < out[j].Name
	})
	return out, nil
}

// allBooks lists every book across all public scopes.
func (m *Manager) allBooks(ctx context.Context, typ Type, id string, mode Return) ([]Book, error) {
	var out []Book
	var err error
	if typ == "" || typ == TypeUser {
		books, err := m.store.ListLorebookBooks(ctx, string(TypeUser))
		if err != nil {
			return nil, err
		}
		matched := false
		for _, rec := range books {
			if id != "" && !strings.EqualFold(id, rec.Name) &&
				!strings.EqualFold(id, identity.DisplayName(rec.Name)) {
				continue
			}
			matched = true
			entries, err := m.entriesFor(ctx, Target{Type: TypeUser, ID: rec.Name})
			if err != nil {
				return nil, err
			}
			book := bookFromEntries(TypeUser, rec.Name, rec.Name, entries, mode)
			book.CreatedBy, book.Version = rec.CreatedBy, rec.Version
			book.UpdatedAtToken = rec.UpdatedAtToken
			out = append(out, book)
		}
		if typ == TypeUser && id != "" && !matched {
			return nil, storage.ErrNotFound
		}
	}
	if typ == "" || typ == TypeUniverse {
		names := []string{}
		if id != "" {
			if m.universes == nil {
				return nil, universe.ErrNotFound
			}
			if _, ok := m.universes.Get(id); !ok {
				return nil, universe.ErrNotFound
			}
			names = []string{id}
		} else if m.universes != nil {
			names = m.universes.Names()
		}
		for _, name := range names {
			entries, err := m.entriesFor(ctx, Target{Type: TypeUniverse, ID: name})
			if err != nil {
				if errors.Is(err, universe.ErrNotFound) {
					continue
				}
				return nil, err
			}
			out = append(out, bookFromEntries(TypeUniverse, name, name, entries, mode))
		}
	}
	if typ == "" || typ == TypeChat {
		var ids []int64
		if id != "" {
			chatID, err := strconv.ParseInt(id, 10, 64)
			if err != nil || chatID <= 0 {
				return nil, fmt.Errorf("%w: chat id must be a positive integer", apperr.ErrValidation)
			}
			ok, err := m.store.ChatExists(ctx, chatID)
			if err != nil {
				return nil, err
			}
			if !ok {
				return nil, storage.ErrChatNotFound
			}
			ids = []int64{chatID}
		} else {
			ids, err = m.store.ChatIDs(ctx)
			if err != nil {
				return nil, err
			}
		}
		for _, chatID := range ids {
			idStr := strconv.FormatInt(chatID, 10)
			entries, err := m.entriesFor(ctx, Target{Type: TypeChat, ID: idStr})
			if err != nil {
				return nil, err
			}
			out = append(out, bookFromEntries(TypeChat, idStr, "Chat "+idStr, entries, mode))
		}
	}
	return out, nil
}

// chatBooks lists only the books attached to one chat: its own book, its
// universe book, and explicitly attached user lorebooks.
func (m *Manager) chatBooks(ctx context.Context, chatID int64, typ Type, id string, mode Return) ([]Book, error) {
	ok, err := m.store.ChatExists(ctx, chatID)
	if err != nil {
		return nil, err
	}
	if !ok {
		return nil, storage.ErrChatNotFound
	}
	universeName, users, err := m.chatAttachments(ctx, chatID)
	if err != nil {
		return nil, err
	}
	targets := []Target{{Type: TypeChat, ID: strconv.FormatInt(chatID, 10)}}
	if universeName != "" {
		targets = append(targets, Target{Type: TypeUniverse, ID: universeName})
	}
	for _, name := range users {
		if _, err := m.store.GetLorebookBook(ctx, string(TypeUser), name); err != nil {
			continue
		}
		targets = append(targets, Target{Type: TypeUser, ID: name})
	}
	var out []Book
	for _, target := range targets {
		if typ != "" && target.Type != typ {
			continue
		}
		if id != "" && !strings.EqualFold(target.ID, id) {
			continue
		}
		book, err := m.bookForTarget(ctx, target, mode)
		if err != nil {
			if errors.Is(err, storage.ErrNotFound) || errors.Is(err, universe.ErrNotFound) {
				continue
			}
			return nil, err
		}
		out = append(out, book)
	}
	return out, nil
}

func (m *Manager) bookForTarget(ctx context.Context, target Target, mode Return) (Book, error) {
	h, err := m.homeFor(target)
	if err != nil {
		return Book{}, err
	}
	entries, err := h.entries(ctx)
	if err != nil {
		return Book{}, err
	}
	book := bookFromEntries(target.Type, target.ID, h.name(ctx), entries, mode)
	if target.Type == TypeUser {
		if rec, err := m.store.GetLorebookBook(ctx, string(TypeUser), target.ID); err == nil {
			book.CreatedBy, book.Version = rec.CreatedBy, rec.Version
			book.UpdatedAtToken = rec.UpdatedAtToken
		}
	}
	return book, nil
}

// chatAttachments returns the chat's universe and attached user books.
func (m *Manager) chatAttachments(ctx context.Context, chatID int64) (string, []string, error) {
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return "", nil, err
	}
	universeName := strings.TrimSpace(settings[chatsettings.Universe])
	var list []string
	if raw := strings.TrimSpace(settings[chatsettings.LorebookRefs]); raw != "" {
		_ = json.Unmarshal([]byte(raw), &list)
	}
	// Refs may predate the identity migration or be display names; resolve
	// them to canonical book names for lookup.
	for i, ref := range list {
		if canonical, err := m.canonicalBookName(ctx, ref); err == nil {
			list[i] = canonical
		}
	}
	return universeName, refs.NormalizeFold(list), nil
}

func typeRank(t Type) int {
	switch t {
	case TypeUser:
		return 0
	case TypeUniverse:
		return 1
	default:
		return 2
	}
}

func bookFromEntries(typ Type, id, name string, entries []lorebooks.Entry, mode Return) Book {
	book := Book{Type: typ, ID: id, Name: name, Count: len(entries)}
	switch mode {
	case ReturnEntries:
		names := make([]string, 0, len(entries))
		for _, entry := range entries {
			names = append(names, entry.Name)
		}
		sort.Strings(names)
		book.names = names
	case ReturnComplete:
		specs := make(map[string]lorebooks.Spec, len(entries))
		for _, entry := range entries {
			specs[entry.Name] = entry.Spec()
		}
		book.specs = specs
	}
	return book
}

// bookMatches filters a book by name/id and, when entry data was
// requested, by entry name too.
func bookMatches(book Book, needle string) bool {
	if strings.Contains(strings.ToLower(book.Name), needle) ||
		strings.Contains(strings.ToLower(book.ID), needle) {
		return true
	}
	for _, name := range book.names {
		if strings.Contains(strings.ToLower(name), needle) {
			return true
		}
	}
	for name := range book.specs {
		if strings.Contains(strings.ToLower(name), needle) {
			return true
		}
	}
	return false
}

// Book returns the full book for one target.
func (m *Manager) Book(ctx context.Context, t Target) (BookDetail, error) {
	if typ, err := ParseType(string(t.Type)); err == nil && typ == TypeUser {
		name, nameErr := m.canonicalBookName(ctx, t.ID)
		if nameErr != nil {
			return BookDetail{}, nameErr
		}
		t.ID = name
	}
	target, err := m.validateTarget(ctx, t)
	if err != nil {
		return BookDetail{}, err
	}
	h, err := m.homeFor(target)
	if err != nil {
		return BookDetail{}, err
	}
	exists, err := h.bookExists(ctx)
	if err != nil {
		return BookDetail{}, err
	}
	if !exists {
		return BookDetail{}, storage.ErrNotFound
	}
	entries, err := h.entries(ctx)
	if err != nil {
		return BookDetail{}, err
	}
	specs := make(map[string]lorebooks.Spec, len(entries))
	for _, entry := range entries {
		specs[entry.Name] = entry.Spec()
	}
	detail := BookDetail{
		Type: target.Type, ID: target.ID, Name: h.name(ctx), Entries: specs,
	}
	if target.Type == TypeUser {
		if rec, err := m.store.GetLorebookBook(ctx, string(TypeUser), target.ID); err == nil {
			detail.CreatedBy, detail.Version = rec.CreatedBy, rec.Version
			detail.UpdatedAtToken = rec.UpdatedAtToken
		}
	}
	return detail, nil
}

// CreateBook creates a book with the supplied entries. It returns
// ErrInUse when the book already exists or already has entries.
func (m *Manager) CreateBook(ctx context.Context, t Target, entries map[string]lorebooks.Spec) (BookDetail, error) {
	if typ, err := ParseType(string(t.Type)); err == nil && typ == TypeUser {
		name, nameErr := m.newBookName(ctx, t.ID)
		if nameErr != nil {
			return BookDetail{}, nameErr
		}
		t.ID = name
	}
	target, err := m.validateTarget(ctx, t)
	if err != nil {
		return BookDetail{}, err
	}
	h, err := m.homeFor(target)
	if err != nil {
		return BookDetail{}, err
	}
	if err := h.prepareCreate(ctx); err != nil {
		return BookDetail{}, err
	}
	return m.putBook(ctx, target, entries, "")
}

// PutBook replaces the whole book. expected is the book's updated_at_token
// from GET /lorebook: a non-empty value is compared inside the write
// transaction, so a stale whole-book write cannot clobber a newer one.
func (m *Manager) PutBook(ctx context.Context, t Target, entries map[string]lorebooks.Spec, expected string) (BookDetail, error) {
	if typ, err := ParseType(string(t.Type)); err == nil && typ == TypeUser {
		name, nameErr := m.canonicalBookName(ctx, t.ID)
		if nameErr != nil {
			return BookDetail{}, nameErr
		}
		t.ID = name
	}
	target, err := m.validateTarget(ctx, t)
	if err != nil {
		return BookDetail{}, err
	}
	detail, err := m.putBook(ctx, target, entries, expected)
	if err != nil {
		if errors.Is(err, storage.ErrConflict) {
			conflict := &apperr.ConflictError{Entity: "lorebook"}
			if current, getErr := m.Book(ctx, target); getErr == nil {
				conflict.Current = current
			}
			return BookDetail{}, conflict
		}
		return BookDetail{}, err
	}
	return detail, nil
}

// putBook writes normalized entries for an already-resolved target.
func (m *Manager) putBook(ctx context.Context, target Target, entries map[string]lorebooks.Spec, expected string) (BookDetail, error) {
	normalized := make(map[string]lorebooks.Spec, len(entries))
	for name, spec := range entries {
		entry, err := spec.Normalize(name)
		if err != nil {
			return BookDetail{}, fmt.Errorf("%w: %v", apperr.ErrValidation, err)
		}
		normalized[entry.Name] = entry.Spec()
	}
	h, err := m.homeFor(target)
	if err != nil {
		return BookDetail{}, err
	}
	if err := h.replace(ctx, normalized, expected); err != nil {
		return BookDetail{}, err
	}
	// A whole-book write is not an append-only edit: open sessions rebuild.
	m.emit(target, notify.ActionReplaced, 0)
	return m.Book(ctx, target)
}

// DeleteBook clears the whole book.
func (m *Manager) DeleteBook(ctx context.Context, t Target) error {
	target, err := m.validateTarget(ctx, t)
	if err != nil {
		return err
	}
	h, err := m.homeFor(target)
	if err != nil {
		return err
	}
	if err := h.clear(ctx); err != nil {
		return err
	}
	m.emit(target, notify.ActionDeleted, 0)
	return nil
}
