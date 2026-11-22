package lorebookmgr

import (
	"context"
	"fmt"
	"strconv"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/notify"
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
// Target identifies one book.
type Target struct {
	Type Type
	ID   string
}

// Return selects how much of each book the list includes.
// Return selects how much of each book the list includes.
type Return string

const (
	ReturnBooks    Return = "books"
	ReturnEntries  Return = "entries"
	ReturnComplete Return = "complete"
)

// BookQuery filters the book list. ChatID > 0 restricts the result to
// books attached to that chat (chat book + universe book + user refs).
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
		name, err := m.canonicalBookName(ctx, id)
		if err != nil {
			return Target{}, err
		}
		return Target{Type: TypeUser, ID: name}, nil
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

// Books lists book summaries. Type/id narrow the list; ChatID restricts
// to books attached to one chat; return selects books, entry names, or
// the complete dataset.
// notifyScope maps a public target to its bus scope (chat targets also
// carry the numeric chat id).
func notifyScope(t Target) (notify.Scope, int64, bool) {
	switch t.Type {
	case TypeUser:
		return notify.ScopeUser, 0, true
	case TypeUniverse:
		return notify.ScopeUniverse, 0, true
	case TypeChat:
		id, err := strconv.ParseInt(t.ID, 10, 64)
		if err != nil || id <= 0 {
			return "", 0, false
		}
		return notify.ScopeChat, id, true
	}
	return "", 0, false
}
