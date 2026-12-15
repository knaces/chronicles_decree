// Lorebook homes: one adapter per storage home (user book, universe card,
// chat book). The manager resolves a target to a home once per operation, so
// the five read/write paths share one dispatch instead of a type switch.
package lorebookmgr

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/universe"
)

// home is the storage contract for one lorebook home.
type home interface {
	// name is the display name for the book detail.
	name(ctx context.Context) string
	// bookExists reports whether the book itself exists (user books have
	// separate metadata; chat/universe books exist with their owner).
	bookExists(ctx context.Context) (bool, error)
	// prepareCreate fails with ErrInUse when the book is already present
	// and creates the user-book metadata row when missing.
	prepareCreate(ctx context.Context) error
	// entries lists the normalized entries in the book.
	entries(ctx context.Context) ([]lorebooks.Entry, error)
	// replace writes the whole (already normalized) book. expected is the
	// book's compare token ("" = unconditional); homes without a token
	// column ignore it.
	replace(ctx context.Context, normalized map[string]lorebooks.Spec, expected string) error
	// clear removes the whole book.
	clear(ctx context.Context) error
	// putEntry writes one normalized entry and returns its stored form
	// with the home anchor id. expected is the entry's compare token
	// ("" = unconditional).
	putEntry(ctx context.Context, entry lorebooks.Entry, expected string) (lorebooks.Entry, error)
	// deleteEntry removes one entry by its canonical name.
	deleteEntry(ctx context.Context, name string) error
}

// homeFor selects the adapter for a validated target.
func (m *Manager) homeFor(t Target) (home, error) {
	switch t.Type {
	case TypeUser:
		return userHome{m: m, book: t.ID}, nil
	case TypeChat:
		id, err := strconv.ParseInt(t.ID, 10, 64)
		if err != nil || id <= 0 {
			return nil, fmt.Errorf("%w: chat id must be a positive integer", apperr.ErrValidation)
		}
		return chatHome{m: m, chatID: id, label: "Chat " + t.ID}, nil
	case TypeUniverse:
		if m.universes == nil {
			return nil, universe.ErrNotFound
		}
		return universeHome{m: m, book: t.ID}, nil
	default:
		return nil, fmt.Errorf("%w: unsupported lorebook type %q", apperr.ErrValidation, t.Type)
	}
}

// encodeSpec serializes one normalized spec for a storage row.
func encodeSpec(name string, spec lorebooks.Spec) (string, error) {
	raw, err := json.Marshal(spec)
	if err != nil {
		return "", fmt.Errorf("lorebookmgr: encode %q: %w", name, err)
	}
	return string(raw), nil
}

// entriesFromRows maps stored rows to normalized entries, skipping broken
// configs (a bad row never fails the whole book). tokens is the per-row
// compare token list ("" for homes without a token column).
func entriesFromRows(homeName string, ids []int64, names []string, configs []string, enabled []bool, tokens []string) []lorebooks.Entry {
	out := make([]lorebooks.Entry, 0, len(names))
	for i := range names {
		token := ""
		if i < len(tokens) {
			token = tokens[i]
		}
		entry, err := entryFromRecord(homeName, ids[i], names[i], configs[i], enabled[i], token)
		if err != nil {
			continue
		}
		out = append(out, entry)
	}
	return out
}

// --- user books (App_Core.db) ---

type userHome struct {
	m    *Manager
	book string
}

func (h userHome) name(context.Context) string { return h.book }

func (h userHome) bookExists(ctx context.Context) (bool, error) {
	_, err := h.m.store.GetLorebookBook(ctx, string(TypeUser), h.book)
	if errors.Is(err, storage.ErrNotFound) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

func (h userHome) prepareCreate(ctx context.Context) error {
	exists, err := h.bookExists(ctx)
	if err != nil {
		return err
	}
	if exists {
		return storage.ErrInUse
	}
	return h.ensureBook(ctx)
}

func (h userHome) ensureBook(ctx context.Context) error {
	if _, err := h.m.store.GetLorebookBook(ctx, string(TypeUser), h.book); err == nil {
		return nil
	} else if !errors.Is(err, storage.ErrNotFound) {
		return err
	}
	_, err := h.m.store.PutLorebookBook(ctx, storage.LorebookBookRecord{
		Scope: string(TypeUser), Name: h.book,
	})
	return err
}

func (h userHome) entries(ctx context.Context) ([]lorebooks.Entry, error) {
	rows, err := h.m.store.ListCoreLorebooks(ctx, string(TypeUser), h.book)
	if err != nil {
		return nil, err
	}
	ids := make([]int64, len(rows))
	names := make([]string, len(rows))
	configs := make([]string, len(rows))
	enabled := make([]bool, len(rows))
	tokens := make([]string, len(rows))
	for i, rec := range rows {
		ids[i], names[i], configs[i], enabled[i], tokens[i] = rec.ID, rec.Name, rec.Config, rec.Enabled, rec.UpdatedAtToken
	}
	return entriesFromRows(lorebooks.HomeUser, ids, names, configs, enabled, tokens), nil
}

func (h userHome) replace(ctx context.Context, normalized map[string]lorebooks.Spec, expected string) error {
	exists, err := h.bookExists(ctx)
	if err != nil {
		return err
	}
	if !exists && expected != "" {
		// The book was deleted elsewhere: the caller's token cannot match.
		return storage.ErrConflict
	}
	if err := h.ensureBook(ctx); err != nil {
		return err
	}
	rows := make([]storage.LorebookRecord, 0, len(normalized))
	for name, spec := range normalized {
		raw, err := encodeSpec(name, spec)
		if err != nil {
			return err
		}
		rows = append(rows, storage.LorebookRecord{
			Scope: string(TypeUser), Book: h.book,
			Name: name, Config: raw, Enabled: enabledOf(spec),
		})
	}
	return h.m.store.ReplaceCoreLorebooks(ctx, string(TypeUser), h.book, rows, expected)
}

func (h userHome) clear(ctx context.Context) error {
	return h.m.store.DeleteLorebookBook(ctx, string(TypeUser), h.book)
}

func (h userHome) putEntry(ctx context.Context, entry lorebooks.Entry, expected string) (lorebooks.Entry, error) {
	if err := h.ensureBook(ctx); err != nil {
		return lorebooks.Entry{}, err
	}
	raw, err := encodeSpec(entry.Name, entry.Spec())
	if err != nil {
		return lorebooks.Entry{}, err
	}
	rec, err := h.m.store.PutCoreLorebook(ctx, storage.LorebookRecord{
		Scope: string(TypeUser), Book: h.book,
		Name: entry.Name, Config: raw, Enabled: entry.Enabled,
	}, expected)
	if err != nil {
		return lorebooks.Entry{}, err
	}
	return entryFromRecord(lorebooks.HomeUser, rec.ID, rec.Name, rec.Config, rec.Enabled, rec.UpdatedAtToken)
}

func (h userHome) deleteEntry(ctx context.Context, name string) error {
	return h.m.store.DeleteCoreLorebook(ctx, string(TypeUser), h.book, name)
}

// --- chat books (Chat_[ID].db) ---

type chatHome struct {
	m      *Manager
	chatID int64
	label  string
}

func (h chatHome) name(context.Context) string { return h.label }

func (h chatHome) bookExists(context.Context) (bool, error) { return true, nil }

func (h chatHome) prepareCreate(ctx context.Context) error {
	entries, err := h.entries(ctx)
	if err != nil {
		return err
	}
	if len(entries) > 0 {
		return storage.ErrInUse
	}
	return nil
}

func (h chatHome) entries(ctx context.Context) ([]lorebooks.Entry, error) {
	rows, err := h.m.store.ListChatLorebook(ctx, h.chatID)
	if err != nil {
		return nil, err
	}
	ids := make([]int64, len(rows))
	names := make([]string, len(rows))
	configs := make([]string, len(rows))
	enabled := make([]bool, len(rows))
	for i, rec := range rows {
		ids[i], names[i], configs[i], enabled[i] = rec.ID, rec.Name, rec.Config, rec.Enabled
	}
	return entriesFromRows(lorebooks.HomeChat, ids, names, configs, enabled, nil), nil
}

// replace writes a chat book; a chat row has no editor token column, so the
// expected token is not applicable and the write stays unconditional.
func (h chatHome) replace(ctx context.Context, normalized map[string]lorebooks.Spec, _ string) error {
	rows := make([]storage.ChatLorebook, 0, len(normalized))
	for name, spec := range normalized {
		raw, err := encodeSpec(name, spec)
		if err != nil {
			return err
		}
		rows = append(rows, storage.ChatLorebook{
			Name: name, Config: raw, Enabled: enabledOf(spec),
		})
	}
	return h.m.store.ReplaceChatLorebooks(ctx, h.chatID, rows)
}

func (h chatHome) clear(ctx context.Context) error {
	return h.m.store.ReplaceChatLorebooks(ctx, h.chatID, nil)
}

func (h chatHome) putEntry(ctx context.Context, entry lorebooks.Entry, _ string) (lorebooks.Entry, error) {
	raw, err := encodeSpec(entry.Name, entry.Spec())
	if err != nil {
		return lorebooks.Entry{}, err
	}
	rec, err := h.m.store.PutChatLorebook(ctx, h.chatID, storage.ChatLorebook{
		Name: entry.Name, Config: raw, Enabled: entry.Enabled,
	})
	if err != nil {
		return lorebooks.Entry{}, err
	}
	return entryFromRecord(lorebooks.HomeChat, rec.ID, rec.Name, rec.Config, rec.Enabled, "")
}

func (h chatHome) deleteEntry(ctx context.Context, name string) error {
	return h.m.store.DeleteChatLorebookByName(ctx, h.chatID, name)
}

// --- universe books (card map on disk) ---

type universeHome struct {
	m    *Manager
	book string
}

func (h universeHome) name(context.Context) string {
	if card, ok := h.m.universes.Get(h.book); ok {
		return card.Name
	}
	return h.book
}

func (h universeHome) bookExists(context.Context) (bool, error) { return true, nil }

func (h universeHome) prepareCreate(ctx context.Context) error {
	entries, err := h.entries(ctx)
	if err != nil {
		return err
	}
	if len(entries) > 0 {
		return storage.ErrInUse
	}
	return nil
}

func (h universeHome) entries(context.Context) ([]lorebooks.Entry, error) {
	entries, ok, err := h.m.universes.LorebookEntries(h.book)
	if err != nil {
		return nil, err
	}
	if !ok {
		return nil, universe.ErrNotFound
	}
	return entries, nil
}

// replace writes a universe card's lorebook; the card envelope token is
// guarded by the universe routes, not the lorebook routes.
func (h universeHome) replace(_ context.Context, normalized map[string]lorebooks.Spec, _ string) error {
	return h.m.universes.ReplaceLorebook(h.book, normalized)
}

func (h universeHome) clear(context.Context) error {
	return h.m.universes.ReplaceLorebook(h.book, nil)
}

func (h universeHome) putEntry(ctx context.Context, entry lorebooks.Entry, _ string) (lorebooks.Entry, error) {
	if err := h.m.universes.PutLorebook(h.book, entry.Name, entry.Spec()); err != nil {
		return lorebooks.Entry{}, err
	}
	saved, ok, err := h.m.GetEntry(ctx, Target{Type: TypeUniverse, ID: h.book}, entry.Name)
	if err != nil {
		return lorebooks.Entry{}, err
	}
	if !ok {
		return lorebooks.Entry{}, fmt.Errorf("lorebookmgr: universe %q did not return saved entry", h.book)
	}
	return saved, nil
}

func (h universeHome) deleteEntry(_ context.Context, name string) error {
	return h.m.universes.DeleteLorebook(h.book, name)
}
