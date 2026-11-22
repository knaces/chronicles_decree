package universe

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/library"
	"chronicles-decree/server/src/storage"
)

// Character cards are universe-local rows in `universe_character`, one sheet
// per key. Authoring through the app writes those rows; the universe card is
// untouched.
//
// Identity rules match the rest of the app:
//   - the card name is canonical (<date code>_<display>) for cards created
//     here; the display name is validated and unique within the universe;
//   - the key is the stable card id: allocated from the display name on
//     create and never renamed, so a library import stays linked to the card
//     (source+key) while the display name changes;
//   - a duplicate is a new entity: it takes today's code and the next
//     identity slot, exactly like a copied universe.

// characterKeyRe is the accepted card key. Keys become identifiers in the
// database but stay ASCII and conservative.
var characterKeyRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)

// windowsReserved are device names a key cannot be.
var windowsReserved = map[string]bool{
	"con": true, "prn": true, "aux": true, "nul": true,
	"com1": true, "com2": true, "com3": true, "com4": true,
	"com5": true, "com6": true, "com7": true, "com8": true, "com9": true,
	"lpt1": true, "lpt2": true, "lpt3": true, "lpt4": true,
	"lpt5": true, "lpt6": true, "lpt7": true, "lpt8": true, "lpt9": true,
}

// CreateCharacter adds a new card to one universe.
func (m *Manager) CreateCharacter(universeName string, card CharacterCard) (Universe, CharacterCard, error) {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	current, rec, err := m.cardLocked(universeName)
	if err != nil {
		return Universe{}, CharacterCard{}, err
	}
	display := strings.TrimSpace(identity.DisplayName(card.Name))
	if err := identity.ValidateDisplay(display); err != nil {
		return Universe{}, CharacterCard{}, err
	}
	card.Name = identity.Canonical(identity.Prefix(m.now()), display)
	if _, taken := characterNamed(current, card.Name); taken {
		return Universe{}, CharacterCard{}, characterNameTaken(card.Name, universeName)
	}
	key, err := m.allocateCharacterKey(rec.ID, display)
	if err != nil {
		return Universe{}, CharacterCard{}, err
	}
	card.Key = key
	if err := prepareCharacterCard(&card, display); err != nil {
		return Universe{}, CharacterCard{}, err
	}
	if err := m.writeCharacter(rec.ID, card); err != nil {
		return Universe{}, CharacterCard{}, err
	}
	return m.reloadCharacterLocked(universeName, key)
}

// UpdateCharacter rewrites one existing card. The key and identity code are
// stable; the display name may change. Saving bumps a dotted version when
// the author left it at the stored revision, so a host's re-import upgrades
// instead of treating the edit as a duplicate.
func (m *Manager) UpdateCharacter(universeName, key string, card CharacterCard) (Universe, CharacterCard, error) {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	key = strings.TrimSpace(key)
	if !validCharacterKey(key) {
		return Universe{}, CharacterCard{}, vf("invalid character key %q", key)
	}
	current, rec, err := m.cardLocked(universeName)
	if err != nil {
		return Universe{}, CharacterCard{}, err
	}
	existing, ok := current.Character(key)
	if !ok {
		return Universe{}, CharacterCard{}, characterNotFound(key, universeName)
	}
	display := strings.TrimSpace(identity.DisplayName(card.Name))
	if err := identity.ValidateDisplay(display); err != nil {
		return Universe{}, CharacterCard{}, err
	}
	card.Name = identity.Canonical(identity.CodeOf(existing.Name), display)
	for _, other := range current.Characters {
		if other.Key != key && other.Name == card.Name {
			return Universe{}, CharacterCard{}, characterNameTaken(card.Name, universeName)
		}
	}
	incoming := strings.TrimSpace(card.Version)
	if next, bumped := identity.NextVersion(existing.Version); bumped &&
		(incoming == "" || incoming == existing.Version) {
		card.Version = next
	} else {
		card.Version = incoming
	}
	card.Key = key
	if err := prepareCharacterCard(&card, display); err != nil {
		return Universe{}, CharacterCard{}, err
	}
	if err := m.writeCharacter(rec.ID, card); err != nil {
		return Universe{}, CharacterCard{}, err
	}
	return m.reloadCharacterLocked(universeName, key)
}

// CopyCharacter duplicates one card as a new entity: today's identity code
// plus the next free slot (or an explicit display name, which still takes
// today's code). Content and version carry over.
func (m *Manager) CopyCharacter(universeName, key, newName string) (Universe, CharacterCard, error) {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	key = strings.TrimSpace(key)
	if !validCharacterKey(key) {
		return Universe{}, CharacterCard{}, vf("invalid character key %q", key)
	}
	current, rec, err := m.cardLocked(universeName)
	if err != nil {
		return Universe{}, CharacterCard{}, err
	}
	source, ok := current.Character(key)
	if !ok {
		return Universe{}, CharacterCard{}, characterNotFound(key, universeName)
	}
	var canonical string
	if display := strings.TrimSpace(newName); display != "" {
		if err := identity.ValidateDisplay(display); err != nil {
			return Universe{}, CharacterCard{}, err
		}
		canonical = identity.Canonical(identity.Prefix(m.now()), display)
		if _, taken := characterNamed(current, canonical); taken {
			return Universe{}, CharacterCard{}, characterNameTaken(canonical, universeName)
		}
	} else {
		canonical, err = identity.Allocate(identity.Prefix(m.now()),
			identity.DisplayName(source.Name), func(candidate string) bool {
				_, taken := characterNamed(current, candidate)
				return taken
			})
		if err != nil {
			return Universe{}, CharacterCard{}, err
		}
	}
	copied := source
	copied.Key = ""
	copied.Name = canonical
	display := identity.DisplayName(canonical)
	copiedKey, err := m.allocateCharacterKey(rec.ID, display)
	if err != nil {
		return Universe{}, CharacterCard{}, err
	}
	copied.Key = copiedKey
	if err := prepareCharacterCard(&copied, display); err != nil {
		return Universe{}, CharacterCard{}, err
	}
	if err := m.writeCharacter(rec.ID, copied); err != nil {
		return Universe{}, CharacterCard{}, err
	}
	return m.reloadCharacterLocked(universeName, copiedKey)
}

// DeleteCharacter removes one card row; the universe card is untouched.
func (m *Manager) DeleteCharacter(universeName, key string) (Universe, error) {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	key = strings.TrimSpace(key)
	if !validCharacterKey(key) {
		return Universe{}, vf("invalid character key %q", key)
	}
	current, rec, err := m.cardLocked(universeName)
	if err != nil {
		return Universe{}, err
	}
	if _, ok := current.Character(key); !ok {
		return Universe{}, characterNotFound(key, universeName)
	}
	if err := m.store.DeleteUniverseCharacter(context.Background(), rec.ID, key); err != nil {
		return Universe{}, fmt.Errorf("universe: delete character %q: %w", key, err)
	}
	return m.reloadCharactersLocked(universeName)
}

// cardLocked resolves the universe card and its storage row. The caller holds
// writeMu.
func (m *Manager) cardLocked(universeName string) (Universe, storage.UniverseRecord, error) {
	universeName = strings.TrimSpace(universeName)
	rec, err := m.store.GetUniverse(context.Background(), universeName)
	if err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return Universe{}, storage.UniverseRecord{}, ErrNotFound
		}
		return Universe{}, storage.UniverseRecord{}, err
	}
	current, err := m.decodeRecord(context.Background(), rec)
	if err != nil {
		return Universe{}, storage.UniverseRecord{}, err
	}
	return *current, rec, nil
}

// writeCharacter persists one card row as JSON.
func (m *Manager) writeCharacter(universeID int64, card CharacterCard) error {
	raw, err := json.MarshalIndent(card, "", "  ")
	if err != nil {
		return fmt.Errorf("universe: encode character %q: %w", card.Key, err)
	}
	if err := m.store.PutUniverseCharacter(context.Background(), universeID, card.Key, string(raw)); err != nil {
		return fmt.Errorf("universe: write character %q: %w", card.Key, err)
	}
	return nil
}

// reloadCharacterLocked returns the written card and announces the change.
func (m *Manager) reloadCharacterLocked(universeName, key string) (Universe, CharacterCard, error) {
	card, err := m.reloadCharactersLocked(universeName)
	if err != nil {
		return Universe{}, CharacterCard{}, err
	}
	saved, ok := card.Character(key)
	if !ok {
		return Universe{}, CharacterCard{}, fmt.Errorf("universe: character %q did not load after save", key)
	}
	return card, saved, nil
}

// reloadCharactersLocked re-reads the card and announces the change.
func (m *Manager) reloadCharactersLocked(universeName string) (Universe, error) {
	card, ok := m.Get(universeName)
	if !ok {
		return Universe{}, fmt.Errorf("universe: %q did not load after character write", universeName)
	}
	m.emitChanged()
	return card, nil
}

// prepareCharacterCard applies the shared sheet contract to the prose
// blocks and extra lore entries before the row is written.
func prepareCharacterCard(card *CharacterCard, display string) error {
	if strings.TrimSpace(card.Name) == "" {
		return vf("character name is required")
	}
	if err := character.NormalizeEntry(&card.Description, character.EntryDescription, display); err != nil {
		return err
	}
	if err := character.NormalizeEntry(&card.Notes, character.EntryNotes, display); err != nil {
		return err
	}
	return character.NormalizeEntries(card.Entries)
}

// allocateCharacterKey derives a free key from the display name.
func (m *Manager) allocateCharacterKey(universeID int64, display string) (string, error) {
	base := library.Slug(display, "character")
	rows, err := m.store.ListUniverseCharacters(context.Background(), universeID)
	if err != nil {
		return "", fmt.Errorf("universe: read characters: %w", err)
	}
	taken := map[string]bool{}
	for _, row := range rows {
		taken[strings.ToLower(row.Key)] = true
	}
	for i := 1; i < 1000; i++ {
		candidate := base
		if i > 1 {
			candidate = fmt.Sprintf("%s-%d", base, i)
		}
		if !taken[strings.ToLower(candidate)] {
			return candidate, nil
		}
	}
	return "", fmt.Errorf("%w: no free character key for %q", apperr.ErrConflict, display)
}

// validCharacterKey reports whether a caller-supplied key is safe.
func validCharacterKey(key string) bool {
	key = strings.TrimSpace(key)
	if !characterKeyRe.MatchString(key) {
		return false
	}
	return !windowsReserved[strings.ToLower(key)]
}

// characterNamed finds a card by its canonical (or plain) display name.
func characterNamed(u Universe, name string) (CharacterCard, bool) {
	for _, card := range u.Characters {
		if card.Name == name {
			return card, true
		}
	}
	return CharacterCard{}, false
}

func characterNotFound(key, universeName string) error {
	return fmt.Errorf("%w: character card %q in universe %q", ErrNotFound, key, universeName)
}

func characterNameTaken(name, universeName string) error {
	return fmt.Errorf("%w: character %q already exists in universe %q", ErrExists, name, universeName)
}
