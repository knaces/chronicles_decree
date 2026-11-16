// Package lorebookmgr owns lorebook books and entries across the three
// public scopes: user (G4), universe (G2), and chat (G1).
//
// A "book" is the whole entry collection for one type+id:
//   - user: id = profile name (one local user)
//   - universe: id = universe name
//   - chat: id = numeric chat id
//
// `/lorebooks` lists books and manages whole books or single entries
// through `scope`, `lorebook`, `entry`, and `chat` query arguments. The
// trigger engine stays in lorebooks; this package owns storage mapping
// and target validation.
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
	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/universe"
)

// Type is one public lorebook scope.
type Type string

const (
	TypeUser     Type = "user"
	TypeUniverse Type = "universe"
	TypeChat     Type = "chat"
)

// Target identifies one book.
type Target struct {
	Type Type
	ID   string
}

// Return selects how much of each book the list includes.
type Return string

const (
	ReturnBooks    Return = "books"
	ReturnEntries  Return = "entries"
	ReturnComplete Return = "complete"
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
type Book struct {
	Type  Type   `json:"type"`
	ID    string `json:"id"`
	Name  string `json:"name"`
	Count int    `json:"count"`

	names []string
	specs map[string]lorebooks.Spec
}

// MarshalJSON emits the union `entries` field selected by return mode.
func (b Book) MarshalJSON() ([]byte, error) {
	type bookJSON struct {
		Type    Type   `json:"type"`
		ID      string `json:"id"`
		Name    string `json:"name"`
		Count   int    `json:"count"`
		Entries any    `json:"entries,omitempty"`
	}
	var entries any
	switch {
	case b.specs != nil:
		entries = b.specs
	case b.names != nil:
		entries = b.names
	}
	return json.Marshal(bookJSON{
		Type: b.Type, ID: b.ID, Name: b.Name, Count: b.Count, Entries: entries,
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
type BookDetail struct {
	Type    Type                      `json:"type"`
	ID      string                    `json:"id"`
	Name    string                    `json:"name"`
	Entries map[string]lorebooks.Spec `json:"entries"`
}

// Manager owns cross-scope lorebook books.
type Manager struct {
	store     *storage.Manager
	universes *universe.Manager
}

// New builds the unified manager.
func New(store *storage.Manager, universes *universe.Manager) *Manager {
	return &Manager{store: store, universes: universes}
}

// ParseType normalizes a public type. Empty means "all" for list calls.
func ParseType(raw string) (Type, error) {
	switch Type(strings.ToLower(strings.TrimSpace(raw))) {
	case "":
		return "", nil
	case TypeUser:
		return TypeUser, nil
	case TypeUniverse:
		return TypeUniverse, nil
	case TypeChat:
		return TypeChat, nil
	default:
		return "", fmt.Errorf("%w: lorebook type %q must be user|universe|chat", apperr.ErrValidation, raw)
	}
}

// ParseReturn normalizes a list-return mode. Empty means ReturnBooks.
func ParseReturn(raw string) (Return, error) {
	switch Return(strings.ToLower(strings.TrimSpace(raw))) {
	case "", ReturnBooks:
		return ReturnBooks, nil
	case ReturnEntries:
		return ReturnEntries, nil
	case ReturnComplete:
		return ReturnComplete, nil
	default:
		return "", fmt.Errorf("%w: lorebook return %q must be books|entries|complete", apperr.ErrValidation, raw)
	}
}

const settingLorebookRefs = "lorebook.refs"

// validateTarget normalizes type+id and verifies the referenced object.
func (m *Manager) validateTarget(ctx context.Context, t Target) (Target, error) {
	typ, err := ParseType(string(t.Type))
	if err != nil {
		return Target{}, err
	}
	if typ == "" {
		return Target{}, fmt.Errorf("%w: lorebook type is required", apperr.ErrValidation)
	}
	id := strings.TrimSpace(t.ID)
	switch typ {
	case TypeUser:
		if id == "" {
			return Target{}, fmt.Errorf("%w: user lorebook name is required", apperr.ErrValidation)
		}
		return Target{Type: TypeUser, ID: id}, nil
	case TypeUniverse:
		if id == "" {
			return Target{}, fmt.Errorf("%w: universe id (name) is required", apperr.ErrValidation)
		}
		if m.universes == nil {
			return Target{}, storage.ErrNotFound
		}
		card, ok := m.universes.Get(id)
		if !ok {
			return Target{}, universe.ErrNotFound
		}
		return Target{Type: TypeUniverse, ID: card.Name}, nil
	case TypeChat:
		if id == "" {
			return Target{}, fmt.Errorf("%w: chat id is required", apperr.ErrValidation)
		}
		chatID, err := strconv.ParseInt(id, 10, 64)
		if err != nil || chatID <= 0 {
			return Target{}, fmt.Errorf("%w: chat id must be a positive integer", apperr.ErrValidation)
		}
		ok, err := m.store.ChatExists(ctx, chatID)
		if err != nil {
			return Target{}, err
		}
		if !ok {
			return Target{}, storage.ErrChatNotFound
		}
		return Target{Type: TypeChat, ID: strconv.FormatInt(chatID, 10)}, nil
	}
	return Target{}, fmt.Errorf("%w: unsupported lorebook type %q", apperr.ErrValidation, typ)
}

func (m *Manager) bookName(ctx context.Context, t Target) string {
	switch t.Type {
	case TypeUser:
		return t.ID
	case TypeUniverse:
		if card, ok := m.universes.Get(t.ID); ok {
			return card.Name
		}
		return t.ID
	default:
		return "Chat " + t.ID
	}
}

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
			if id != "" && !strings.EqualFold(id, rec.Name) {
				continue
			}
			matched = true
			entries, err := m.entriesFor(ctx, Target{Type: TypeUser, ID: rec.Name})
			if err != nil {
				return nil, err
			}
			out = append(out, bookFromEntries(TypeUser, rec.Name, rec.Name, entries, mode))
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
	entries, err := m.entriesFor(ctx, target)
	if err != nil {
		return Book{}, err
	}
	return bookFromEntries(target.Type, target.ID, m.bookName(ctx, target), entries, mode), nil
}

// chatAttachments returns the chat's universe and attached user books.
func (m *Manager) chatAttachments(ctx context.Context, chatID int64) (string, []string, error) {
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return "", nil, err
	}
	universeName := strings.TrimSpace(settings["universe.name"])
	var refs []string
	if raw := strings.TrimSpace(settings[settingLorebookRefs]); raw != "" {
		_ = json.Unmarshal([]byte(raw), &refs)
	}
	seen := map[string]bool{}
	out := make([]string, 0, len(refs))
	for _, raw := range refs {
		name := strings.TrimSpace(raw)
		if name == "" || seen[strings.ToLower(name)] {
			continue
		}
		seen[strings.ToLower(name)] = true
		out = append(out, name)
	}
	return universeName, out, nil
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
	target, err := m.validateTarget(ctx, t)
	if err != nil {
		return BookDetail{}, err
	}
	if target.Type == TypeUser {
		if _, err := m.store.GetLorebookBook(ctx, string(TypeUser), target.ID); err != nil {
			return BookDetail{}, err
		}
	}
	entries, err := m.entriesFor(ctx, target)
	if err != nil {
		return BookDetail{}, err
	}
	specs := make(map[string]lorebooks.Spec, len(entries))
	for _, entry := range entries {
		specs[entry.Name] = entry.Spec()
	}
	return BookDetail{
		Type: target.Type, ID: target.ID, Name: m.bookName(ctx, target), Entries: specs,
	}, nil
}

// CreateBook creates a book with the supplied entries. It returns
// ErrInUse when the book already exists or already has entries.
func (m *Manager) CreateBook(ctx context.Context, t Target, entries map[string]lorebooks.Spec) (BookDetail, error) {
	target, err := m.validateTarget(ctx, t)
	if err != nil {
		return BookDetail{}, err
	}
	if target.Type == TypeUser {
		if _, err := m.store.GetLorebookBook(ctx, string(TypeUser), target.ID); err == nil {
			return BookDetail{}, storage.ErrInUse
		} else if !errors.Is(err, storage.ErrNotFound) {
			return BookDetail{}, err
		}
		if _, err := m.store.PutLorebookBook(ctx, storage.LorebookBookRecord{
			Scope: string(TypeUser), Name: target.ID,
		}); err != nil {
			return BookDetail{}, err
		}
		return m.PutBook(ctx, target, entries)
	}
	existing, err := m.entriesFor(ctx, target)
	if err != nil {
		return BookDetail{}, err
	}
	if len(existing) > 0 {
		return BookDetail{}, storage.ErrInUse
	}
	return m.PutBook(ctx, target, entries)
}

// PutBook replaces the whole book.
func (m *Manager) PutBook(ctx context.Context, t Target, entries map[string]lorebooks.Spec) (BookDetail, error) {
	target, err := m.validateTarget(ctx, t)
	if err != nil {
		return BookDetail{}, err
	}
	normalized := make(map[string]lorebooks.Spec, len(entries))
	for name, spec := range entries {
		entry, err := spec.Normalize(name)
		if err != nil {
			return BookDetail{}, fmt.Errorf("%w: %v", apperr.ErrValidation, err)
		}
		normalized[entry.Name] = entry.Spec()
	}
	switch target.Type {
	case TypeUser:
		if _, err := m.store.PutLorebookBook(ctx, storage.LorebookBookRecord{
			Scope: string(TypeUser), Name: target.ID,
		}); err != nil {
			return BookDetail{}, err
		}
		rows := make([]storage.LorebookRecord, 0, len(normalized))
		for name, spec := range normalized {
			raw, err := json.Marshal(spec)
			if err != nil {
				return BookDetail{}, fmt.Errorf("lorebookmgr: encode %q: %w", name, err)
			}
			rows = append(rows, storage.LorebookRecord{
				Scope: string(TypeUser), Book: target.ID,
				Name: name, Config: string(raw), Enabled: enabledOf(spec),
			})
		}
		if err := m.store.ReplaceCoreLorebooks(ctx, string(TypeUser), target.ID, rows); err != nil {
			return BookDetail{}, err
		}
	case TypeChat:
		chatID, _ := strconv.ParseInt(target.ID, 10, 64)
		rows := make([]storage.ChatLorebook, 0, len(normalized))
		for name, spec := range normalized {
			raw, err := json.Marshal(spec)
			if err != nil {
				return BookDetail{}, fmt.Errorf("lorebookmgr: encode %q: %w", name, err)
			}
			rows = append(rows, storage.ChatLorebook{
				Name: name, Config: string(raw), Enabled: enabledOf(spec),
			})
		}
		if err := m.store.ReplaceChatLorebooks(ctx, chatID, rows); err != nil {
			return BookDetail{}, err
		}
	case TypeUniverse:
		if err := m.universes.ReplaceLorebook(target.ID, normalized); err != nil {
			return BookDetail{}, err
		}
	}
	return m.Book(ctx, target)
}

// DeleteBook clears the whole book.
func (m *Manager) DeleteBook(ctx context.Context, t Target) error {
	target, err := m.validateTarget(ctx, t)
	if err != nil {
		return err
	}
	switch target.Type {
	case TypeUser:
		return m.store.DeleteLorebookBook(ctx, string(TypeUser), target.ID)
	case TypeChat:
		chatID, _ := strconv.ParseInt(target.ID, 10, 64)
		return m.store.ReplaceChatLorebooks(ctx, chatID, nil)
	case TypeUniverse:
		return m.universes.ReplaceLorebook(target.ID, nil)
	}
	return fmt.Errorf("%w: unsupported lorebook type %q", apperr.ErrValidation, target.Type)
}

// GetEntry returns one entry by name.
func (m *Manager) GetEntry(ctx context.Context, t Target, name string) (lorebooks.Entry, bool, error) {
	target, err := m.validateTarget(ctx, t)
	if err != nil {
		return lorebooks.Entry{}, false, err
	}
	name = strings.TrimSpace(name)
	if name == "" {
		return lorebooks.Entry{}, false, fmt.Errorf("%w: entry name is required", apperr.ErrValidation)
	}
	entries, err := m.entriesFor(ctx, target)
	if err != nil {
		return lorebooks.Entry{}, false, err
	}
	for _, entry := range entries {
		if strings.EqualFold(entry.Name, name) {
			return entry, true, nil
		}
	}
	return lorebooks.Entry{}, false, nil
}

// CreateEntry adds one entry; existing names return ErrInUse.
func (m *Manager) CreateEntry(ctx context.Context, t Target, name string, spec lorebooks.Spec) (lorebooks.Entry, error) {
	target, err := m.validateTarget(ctx, t)
	if err != nil {
		return lorebooks.Entry{}, err
	}
	if _, exists, err := m.GetEntry(ctx, target, name); err != nil {
		return lorebooks.Entry{}, err
	} else if exists {
		return lorebooks.Entry{}, storage.ErrInUse
	}
	return m.putEntry(ctx, target, name, spec)
}

// UpdateEntry replaces an existing entry; missing names return ErrNotFound.
func (m *Manager) UpdateEntry(ctx context.Context, t Target, name string, spec lorebooks.Spec) (lorebooks.Entry, error) {
	target, err := m.validateTarget(ctx, t)
	if err != nil {
		return lorebooks.Entry{}, err
	}
	existing, exists, err := m.GetEntry(ctx, target, name)
	if err != nil {
		return lorebooks.Entry{}, err
	}
	if !exists {
		return lorebooks.Entry{}, storage.ErrNotFound
	}
	return m.putEntry(ctx, target, existing.Name, spec)
}

// DeleteEntry removes one entry; missing names return ErrNotFound.
func (m *Manager) DeleteEntry(ctx context.Context, t Target, name string) error {
	target, err := m.validateTarget(ctx, t)
	if err != nil {
		return err
	}
	entry, exists, err := m.GetEntry(ctx, target, name)
	if err != nil {
		return err
	}
	if !exists {
		return storage.ErrNotFound
	}
	switch target.Type {
	case TypeUser:
		return m.store.DeleteCoreLorebook(ctx, string(TypeUser), target.ID, entry.Name)
	case TypeChat:
		chatID, _ := strconv.ParseInt(target.ID, 10, 64)
		return m.store.DeleteChatLorebookByName(ctx, chatID, entry.Name)
	case TypeUniverse:
		return m.universes.DeleteLorebook(target.ID, entry.Name)
	}
	return fmt.Errorf("%w: unsupported lorebook type %q", apperr.ErrValidation, target.Type)
}

// ResolveChat returns user + universe + chat entries for the scroll
// engine, in G1 (chat) → G2 (universe) → G4 (user) order. Only attached
// user books are included.
func (m *Manager) ResolveChat(ctx context.Context, chatID int64) ([]lorebooks.Entry, error) {
	out := []lorebooks.Entry{}
	chatTarget := Target{Type: TypeChat, ID: strconv.FormatInt(chatID, 10)}
	if entries, err := m.entriesFor(ctx, chatTarget); err == nil {
		out = append(out, entries...)
	}
	universeName, users, err := m.chatAttachments(ctx, chatID)
	if err != nil {
		return nil, err
	}
	if universeName != "" {
		if entries, err := m.entriesFor(ctx, Target{Type: TypeUniverse, ID: universeName}); err == nil {
			out = append(out, entries...)
		}
	}
	for _, name := range users {
		if entries, err := m.entriesFor(ctx, Target{Type: TypeUser, ID: name}); err == nil {
			out = append(out, entries...)
		}
	}
	return out, nil
}

func (m *Manager) putEntry(ctx context.Context, target Target, name string, spec lorebooks.Spec) (lorebooks.Entry, error) {
	normalized, err := spec.Normalize(name)
	if err != nil {
		return lorebooks.Entry{}, fmt.Errorf("%w: %v", apperr.ErrValidation, err)
	}
	raw, err := json.Marshal(normalized.Spec())
	if err != nil {
		return lorebooks.Entry{}, fmt.Errorf("lorebookmgr: encode %q: %w", normalized.Name, err)
	}
	switch target.Type {
	case TypeUser:
		if _, err := m.store.PutLorebookBook(ctx, storage.LorebookBookRecord{
			Scope: string(TypeUser), Name: target.ID,
		}); err != nil {
			return lorebooks.Entry{}, err
		}
		rec, err := m.store.PutCoreLorebook(ctx, storage.LorebookRecord{
			Scope: string(TypeUser), Book: target.ID,
			Name: normalized.Name, Config: string(raw), Enabled: normalized.Enabled,
		})
		if err != nil {
			return lorebooks.Entry{}, err
		}
		return entryFromRecord(lorebooks.HomeUser, rec.ID, rec.Name, rec.Config, rec.Enabled)
	case TypeChat:
		chatID, _ := strconv.ParseInt(target.ID, 10, 64)
		rec, err := m.store.PutChatLorebook(ctx, chatID, storage.ChatLorebook{
			Name: normalized.Name, Config: string(raw), Enabled: normalized.Enabled,
		})
		if err != nil {
			return lorebooks.Entry{}, err
		}
		return entryFromRecord(lorebooks.HomeChat, rec.ID, rec.Name, rec.Config, rec.Enabled)
	case TypeUniverse:
		if err := m.universes.PutLorebook(target.ID, normalized.Name, normalized.Spec()); err != nil {
			return lorebooks.Entry{}, err
		}
		entry, ok, err := m.GetEntry(ctx, target, normalized.Name)
		if err != nil {
			return lorebooks.Entry{}, err
		}
		if !ok {
			return lorebooks.Entry{}, fmt.Errorf("lorebookmgr: universe %q did not return saved entry", target.ID)
		}
		return entry, nil
	}
	return lorebooks.Entry{}, fmt.Errorf("%w: unsupported lorebook type %q", apperr.ErrValidation, target.Type)
}

func (m *Manager) entriesFor(ctx context.Context, target Target) ([]lorebooks.Entry, error) {
	switch target.Type {
	case TypeUser:
		rows, err := m.store.ListCoreLorebooks(ctx, string(TypeUser), target.ID)
		if err != nil {
			return nil, err
		}
		out := make([]lorebooks.Entry, 0, len(rows))
		for _, rec := range rows {
			entry, err := entryFromRecord(lorebooks.HomeUser, rec.ID, rec.Name, rec.Config, rec.Enabled)
			if err != nil {
				continue
			}
			out = append(out, entry)
		}
		return out, nil
	case TypeChat:
		chatID, _ := strconv.ParseInt(target.ID, 10, 64)
		rows, err := m.store.ListChatLorebook(ctx, chatID)
		if err != nil {
			return nil, err
		}
		out := make([]lorebooks.Entry, 0, len(rows))
		for _, rec := range rows {
			entry, err := entryFromRecord(lorebooks.HomeChat, rec.ID, rec.Name, rec.Config, rec.Enabled)
			if err != nil {
				continue
			}
			out = append(out, entry)
		}
		return out, nil
	case TypeUniverse:
		if m.universes == nil {
			return nil, universe.ErrNotFound
		}
		entries, ok, err := m.universes.LorebookEntries(target.ID)
		if err != nil {
			return nil, err
		}
		if !ok {
			return nil, universe.ErrNotFound
		}
		return entries, nil
	}
	return nil, fmt.Errorf("%w: unsupported lorebook type %q", apperr.ErrValidation, target.Type)
}

func entryFromRecord(home string, id int64, name, config string, rowEnabled bool) (lorebooks.Entry, error) {
	var spec lorebooks.Spec
	if strings.TrimSpace(config) != "" {
		if err := json.Unmarshal([]byte(config), &spec); err != nil {
			return lorebooks.Entry{}, fmt.Errorf("lorebook %q config: %w", name, err)
		}
	}
	entry, err := spec.Normalize(name)
	if err != nil {
		return lorebooks.Entry{}, fmt.Errorf("%w: %v", apperr.ErrValidation, err)
	}
	entry.Home = home
	entry.ID = id
	entry.Enabled = entry.Enabled && rowEnabled
	return entry, nil
}

func enabledOf(spec lorebooks.Spec) bool {
	if spec.Enabled == nil {
		return true
	}
	return *spec.Enabled
}
