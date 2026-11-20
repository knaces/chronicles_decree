package universe

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/library"
	"chronicles-decree/server/src/lorebooks"
)

// Character cards are folder assets: <folder>/characters/<key>.json, one
// sheet per file, key = file stem. Authoring through the app writes those
// files directly instead of touching universe.json, so hand-authored cards
// and app-authored cards are the same thing on disk.
//
// Identity rules match the rest of the app:
//   - the card name is canonical (<date code>_<display>) for cards created
//     here; the display name is validated and unique within the folder;
//   - the key is the stable card id: allocated from the display name on
//     create and never renamed, so a library import stays linked to the card
//     (source+key) while the display name changes;
//   - a duplicate is a new entity: it takes today's code and the next
//     identity slot, exactly like a copied universe.

// characterKeyRe is the accepted card file stem. Keys are an opaque id, but
// they become file names, so they stay ASCII and conservative.
var characterKeyRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)

// windowsReserved are device names a file stem cannot be on Windows.
var windowsReserved = map[string]bool{
	"con": true, "prn": true, "aux": true, "nul": true,
	"com1": true, "com2": true, "com3": true, "com4": true,
	"com5": true, "com6": true, "com7": true, "com8": true, "com9": true,
	"lpt1": true, "lpt2": true, "lpt3": true, "lpt4": true,
	"lpt5": true, "lpt6": true, "lpt7": true, "lpt8": true, "lpt9": true,
}

// CreateCharacter writes a new card into the universe folder's characters
// directory and reloads. Only private (writable) universes accept cards.
func (m *Manager) CreateCharacter(universeName string, card CharacterCard) (Universe, CharacterCard, error) {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	dir, current, err := m.charactersDirLocked(universeName)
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
	key, err := allocateCharacterKey(dir, display)
	if err != nil {
		return Universe{}, CharacterCard{}, err
	}
	card.Key = key
	if err := prepareCharacterCard(&card, display); err != nil {
		return Universe{}, CharacterCard{}, err
	}
	if err := writeCharacterFile(dir, card); err != nil {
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
	dir, current, err := m.charactersDirLocked(universeName)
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
	if err := writeCharacterFile(dir, card); err != nil {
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
	dir, current, err := m.charactersDirLocked(universeName)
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
	copiedKey, err := allocateCharacterKey(dir, display)
	if err != nil {
		return Universe{}, CharacterCard{}, err
	}
	copied.Key = copiedKey
	if err := prepareCharacterCard(&copied, display); err != nil {
		return Universe{}, CharacterCard{}, err
	}
	if err := writeCharacterFile(dir, copied); err != nil {
		return Universe{}, CharacterCard{}, err
	}
	return m.reloadCharacterLocked(universeName, copiedKey)
}

// DeleteCharacter removes one card file and reloads. The universe card
// itself is untouched.
func (m *Manager) DeleteCharacter(universeName, key string) (Universe, error) {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	key = strings.TrimSpace(key)
	if !validCharacterKey(key) {
		return Universe{}, vf("invalid character key %q", key)
	}
	dir, current, err := m.charactersDirLocked(universeName)
	if err != nil {
		return Universe{}, err
	}
	if _, ok := current.Character(key); !ok {
		return Universe{}, characterNotFound(key, universeName)
	}
	if err := os.Remove(characterPath(dir, key)); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return Universe{}, fmt.Errorf("universe: delete character %q: %w", key, err)
	}
	return m.reloadCharactersLocked(universeName)
}

// charactersDirLocked resolves the writable characters directory and the
// currently loaded card. The caller holds writeMu.
func (m *Manager) charactersDirLocked(universeName string) (string, Universe, error) {
	universeName = strings.TrimSpace(universeName)
	m.mu.RLock()
	folder, ok := m.folders[universeName]
	private := m.private[universeName]
	m.mu.RUnlock()
	if !ok {
		return "", Universe{}, ErrNotFound
	}
	if !private || folder == "" {
		return "", Universe{}, fmt.Errorf(
			"%w: template universe %q is read-only; copy it first", apperr.ErrValidation, universeName)
	}
	current, ok := m.Get(universeName)
	if !ok {
		return "", Universe{}, ErrNotFound
	}
	return filepath.Join(m.root, folder, charactersDir), current, nil
}

// reloadCharacterLocked reloads the folder and returns the written card.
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

// reloadCharactersLocked rescans the roots (unrelated folder warnings must
// not fail the write) and announces the change.
func (m *Manager) reloadCharactersLocked(universeName string) (Universe, error) {
	_ = m.loadLocked()
	card, ok := m.Get(universeName)
	if !ok {
		return Universe{}, fmt.Errorf("universe: %q did not load after character write", universeName)
	}
	m.emitChanged()
	return card, nil
}

// prepareCharacterCard applies the shared sheet contract to the prose
// blocks and extra lore entries before the file is written.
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
	for name, spec := range card.Entries {
		key := strings.TrimSpace(name)
		if key == "" {
			return vf("character entry name is required")
		}
		if spec.Keyword == nil {
			spec.Keyword = &lorebooks.Keyword{}
		}
		if strings.TrimSpace(spec.Description) == "" {
			return vf("entry %q: description is required", key)
		}
		if _, err := spec.Normalize(key); err != nil {
			return vf("entry %q: %v", key, err)
		}
		if key != name {
			delete(card.Entries, name)
		}
		card.Entries[key] = spec
	}
	return nil
}

// writeCharacterFile writes one card as indented JSON.
func writeCharacterFile(dir string, card CharacterCard) error {
	raw, err := json.MarshalIndent(card, "", "  ")
	if err != nil {
		return fmt.Errorf("universe: encode character %q: %w", card.Key, err)
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("universe: create characters dir: %w", err)
	}
	if err := os.WriteFile(characterPath(dir, card.Key), raw, 0o644); err != nil {
		return fmt.Errorf("universe: write character %q: %w", card.Key, err)
	}
	return nil
}

// allocateCharacterKey derives a free file stem from the display name.
func allocateCharacterKey(dir, display string) (string, error) {
	base := library.Slug(display, "character")
	taken := map[string]bool{}
	entries, err := os.ReadDir(dir)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return "", fmt.Errorf("universe: read characters dir: %w", err)
	}
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		taken[strings.ToLower(strings.TrimSuffix(e.Name(), ".json"))] = true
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

// validCharacterKey reports whether a caller-supplied key is safe to use as
// a file stem.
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

// characterPath resolves <dir>/<key>.json.
func characterPath(dir, key string) string {
	return filepath.Join(dir, key+".json")
}

func characterNotFound(key, universeName string) error {
	return fmt.Errorf("%w: character card %q in universe %q", ErrNotFound, key, universeName)
}

func characterNameTaken(name, universeName string) error {
	return fmt.Errorf("%w: character %q already exists in universe %q", ErrExists, name, universeName)
}
