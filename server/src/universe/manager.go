// Package universe owns the universe manager: the scenario-based point of
// entry (spec: "think character cards in SillyTavern but universe scenario
// based as point of entry including instructions").
//
// The universe IS the main card and instructor. A chat hangs off a universe;
// the chat system pulls instructions from it.
//
// Cards live in profile.db (`universe` + `universe_character`); the shipped
// catalog under defaults/universe is read only for explicit imports. Chats
// reference universes by Name (globally unique). Scenarios are single-select
// adjustments expanding the card (one active per chat); instruction sets are
// multi-toggle. Metadata is deliberately flat at the top level — a nested
// "metadata" object bought nothing over Note.
package universe

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/entitymedia"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/jsonc"
	"chronicles-decree/server/src/notify"
	"chronicles-decree/server/src/storage"
)

// ErrExists reports a duplicate universe name.
var ErrExists = errors.New("universe: already exists")

// ErrNotFound reports a missing universe name.
var ErrNotFound = errors.New("universe: not found")

func vf(format string, args ...any) error {
	return fmt.Errorf("%w: "+format, append([]any{apperr.ErrValidation}, args...)...)
}

// Manager owns universe cards for one profile.
type Manager struct {
	store        *storage.Manager
	media        *entitymedia.Manager
	templateRoot string // shipped catalog (read-only import source)
	imageRoot    string // <data>/universes/<name>/images (legacy migration only)

	clock func() time.Time // creation-time source for name prefixes

	// writeMu serializes filesystem writes and card mutations so a gallery
	// upload and a card save cannot interleave.
	writeMu sync.Mutex

	mu              sync.RWMutex
	templateFolders map[string]string // shipped name -> folder

	notify.Publisher
}

// DefaultRoot is the shipped universe catalog, resolved relative to the
// executable (the build copies defaults/ next to the binary).
func DefaultRoot() string {
	exe, err := os.Executable()
	if err != nil {
		return filepath.Join(".", "defaults", "universe")
	}
	return filepath.Join(filepath.Dir(exe), "defaults", "universe")
}

// New creates a manager over one profile database. The shipped catalog is
// scanned only for the starter/reload picker and imports.
func New(store *storage.Manager, templateRoot string) *Manager {
	m := &Manager{
		store:        store,
		media:        entitymedia.New(store),
		templateRoot: strings.TrimSpace(templateRoot),
		clock:        time.Now,
	}
	if store != nil {
		m.imageRoot = filepath.Join(store.DataDir(), "universes")
	}
	m.templateFolders = map[string]string{}
	if err := m.Load(); err != nil {
		log.Printf("universe: template catalog: %v", err)
	}
	return m
}

// SetClock overrides the creation-time source (tests pin the date code).
func (m *Manager) SetClock(fn func() time.Time) {
	if fn != nil {
		m.clock = fn
	}
}

func (m *Manager) now() time.Time {
	if m.clock != nil {
		return m.clock()
	}
	return time.Now()
}

// Root reports the image root (kept for callers that walk assets).
func (m *Manager) Root() string { return m.imageRoot }

// TemplateRoot reports the read-only template root.
func (m *Manager) TemplateRoot() string { return m.templateRoot }

// Load refreshes the shipped template catalog. Cards themselves live in the
// database, so there is no folder scan of user data.
func (m *Manager) Load() error {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	return m.scanTemplatesLocked()
}

// Reload re-scans the shipped catalog (same as Load).
func (m *Manager) Reload() error { return m.Load() }

// scanTemplatesLocked lists the shipped universe folders. The caller holds
// writeMu.
func (m *Manager) scanTemplatesLocked() error {
	folders := map[string]string{}
	var errs []error
	if m.templateRoot == "" {
		m.mu.Lock()
		m.templateFolders = folders
		m.mu.Unlock()
		return nil
	}
	entries, err := os.ReadDir(m.templateRoot)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			m.mu.Lock()
			m.templateFolders = folders
			m.mu.Unlock()
			return nil
		}
		return fmt.Errorf("universe: scan %q: %w", m.templateRoot, err)
	}
	seen := map[string]string{}
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		folder := e.Name()
		u, charErrs, err := loadFolder(m.templateRoot, folder)
		errs = append(errs, charErrs...)
		if err != nil {
			errs = append(errs, err)
			continue
		}
		if prev, ok := seen[u.Name]; ok {
			errs = append(errs, fmt.Errorf(
				"universe: %s: name %q already defined by %s", folder, u.Name, prev))
			continue
		}
		seen[u.Name] = folder
		folders[u.Name] = folder
	}
	m.mu.Lock()
	m.templateFolders = folders
	m.mu.Unlock()
	return errors.Join(errs...)
}

// Source reports "user" for profile cards and "template" for rows imported
// from the shipped catalog. Every card is writable; the source only feeds the
// library filter and reload provenance.
func (m *Manager) Source(name string) string {
	rec, err := m.store.GetUniverse(context.Background(), name)
	if err != nil {
		return ""
	}
	if rec.Source == "" {
		return "user"
	}
	return rec.Source
}

// Get returns one universe by name (characters included).
func (m *Manager) Get(name string) (Universe, bool) {
	name = strings.TrimSpace(name)
	if name == "" || m.store == nil {
		return Universe{}, false
	}
	rec, err := m.store.GetUniverse(context.Background(), name)
	if err != nil {
		return Universe{}, false
	}
	u, err := m.decodeRecord(context.Background(), rec)
	if err != nil {
		log.Printf("universe: %s: %v", name, err)
		return Universe{}, false
	}
	return *u, true
}

// List returns all profile universes sorted by name.
func (m *Manager) List() []Universe {
	if m.store == nil {
		return nil
	}
	recs, err := m.store.ListUniverses(context.Background())
	if err != nil {
		log.Printf("universe: list: %v", err)
		return nil
	}
	out := make([]Universe, 0, len(recs))
	for _, rec := range recs {
		u, err := m.decodeRecord(context.Background(), rec)
		if err != nil {
			log.Printf("universe: %s: %v", rec.Name, err)
			continue
		}
		out = append(out, *u)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// Names returns profile universe names sorted.
func (m *Manager) Names() []string {
	if m.store == nil {
		return nil
	}
	recs, err := m.store.ListUniverses(context.Background())
	if err != nil {
		return nil
	}
	out := make([]string, 0, len(recs))
	for _, rec := range recs {
		out = append(out, rec.Name)
	}
	sort.Strings(out)
	return out
}

// Save validates and writes one universe card. Existing names require
// overwrite. expected is the card envelope's updated_at token the caller last
// read: a non-empty value must still match (empty = unconditional). Character
// rows are written through CreateCharacter/UpdateCharacter.
func (m *Manager) Save(u Universe, overwrite bool, expected string) (Universe, error) {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	return m.saveLocked(u, overwrite, true, expected)
}

// saveLocked writes a card. announce controls change-bus publication:
// lorebook writes persist the card too but publish a precise `KindLorebook`
// change from lorebookmgr instead of a whole-card invalidation. expected is
// the conditional write token ("" = unconditional; internal card rewrites
// pass ""). The compare sits inside writeMu, which serializes every card
// write in this process; the token itself lives in the card JSON envelope, so
// it cannot be compared by a single column UPDATE. The caller holds writeMu.
func (m *Manager) saveLocked(u Universe, overwrite, announce bool, expected string) (Universe, error) {
	name := strings.TrimSpace(u.Name)
	if strings.ContainsAny(name, `/\`) || name == "." || name == ".." {
		return Universe{}, vf("universe: invalid name %q", name)
	}
	existing, exists, err := m.lookupLocked(name)
	if err != nil {
		return Universe{}, err
	}
	if !exists {
		// Creation takes a display name and stamps the day code. An
		// already-canonical name here would be ambiguous, so reject it.
		if err := identity.ValidateDisplay(name); err != nil {
			return Universe{}, err
		}
		name = identity.Canonical(identity.Prefix(m.now()), name)
		if existing, exists, err = m.lookupLocked(name); err != nil {
			return Universe{}, err
		}
	}
	if expected != "" {
		if !exists {
			// The card was deleted elsewhere: the caller's token cannot match.
			return Universe{}, &apperr.ConflictError{Entity: "universe"}
		}
		if err := storage.CompareToken(existing.UpdatedAt, expected); err != nil {
			return Universe{}, &apperr.ConflictError{Entity: "universe", Current: existing}
		}
	}
	if exists && !overwrite {
		return Universe{}, duplicateUniverseError(name)
	}
	u.Name = name
	// An omitted images field keeps the stored gallery; an explicit []
	// clears it. Uploads use the per-image routes.
	if u.Images == nil && exists {
		u.Images = existing.Images
	}
	if err := u.Validate(); err != nil {
		return Universe{}, err
	}
	rec := storage.UniverseRecord{Name: name, EditedAt: m.now().Unix()}
	if exists {
		if prev, err := m.store.GetUniverse(context.Background(), name); err == nil {
			rec.Source = prev.Source
			rec.SourceKey = prev.SourceKey
			rec.OriginVersion = prev.OriginVersion
		}
	}
	config, err := encodeCard(u)
	if err != nil {
		return Universe{}, err
	}
	rec.Config = config
	stored, err := m.store.SaveUniverse(context.Background(), rec)
	if err != nil {
		return Universe{}, err
	}
	if u.Images != nil {
		if err := m.media.ReplaceMetadata(context.Background(), entitymedia.KindUniverse, stored.ID, u.Images); err != nil {
			return Universe{}, err
		}
	}
	card, ok := m.Get(name)
	if !ok {
		return Universe{}, fmt.Errorf("universe: saved %q but reload failed", name)
	}
	if announce {
		m.emitChanged()
	}
	return card, nil
}

// lookupLocked parses any stored card with this exact canonical name.
func (m *Manager) lookupLocked(name string) (Universe, bool, error) {
	if m.store == nil {
		return Universe{}, false, nil
	}
	rec, err := m.store.GetUniverse(context.Background(), name)
	if errors.Is(err, storage.ErrNotFound) {
		return Universe{}, false, nil
	}
	if err != nil {
		return Universe{}, false, err
	}
	u, err := m.decodeRecord(context.Background(), rec)
	if err != nil {
		return Universe{}, false, err
	}
	return *u, true, nil
}

// duplicateUniverseError wraps ErrExists with the conflicting name and its
// decoded creation date so the UI can say which entity blocked the create.
func duplicateUniverseError(name string) error {
	detail := ""
	if created, ok := identity.CreatedAt(name); ok {
		detail = fmt.Sprintf(" (created %s)", created.Format("2006-01-02"))
	}
	return fmt.Errorf("%w: %s%s", ErrExists, name, detail)
}

// Delete removes one universe card, its local character cards, and its image
// gallery.
func (m *Manager) Delete(name string) error {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	name = strings.TrimSpace(name)
	if _, ok, err := m.lookupLocked(name); err != nil {
		return err
	} else if !ok {
		return ErrNotFound
	}
	rec, err := m.store.GetUniverse(context.Background(), name)
	if err != nil {
		return err
	}
	// Clear the gallery first so a failed file delete leaves the card (and its
	// index) intact instead of an orphaned gallery with no owner row.
	if err := m.media.Clear(context.Background(), entitymedia.KindUniverse, rec.ID); err != nil {
		return fmt.Errorf("universe: delete %q images: %w", name, err)
	}
	if err := m.store.DeleteUniverse(context.Background(), name); err != nil {
		return err
	}
	m.emitChanged()
	return nil
}

// Rename moves a universe card to a new display name. The creation code is
// preserved (renaming is not a new entity) and the image gallery moves with
// it. Reference migration is the caller's next step (see
// storage.RenameUniverseReferences); it runs after this returns the new card.
func (m *Manager) Rename(oldName, newDisplay string) (Universe, error) {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	oldName = strings.TrimSpace(oldName)
	newDisplay = strings.TrimSpace(newDisplay)
	if err := identity.ValidateDisplay(newDisplay); err != nil {
		return Universe{}, err
	}
	if strings.ContainsAny(newDisplay, `/\`) || newDisplay == "." || newDisplay == ".." {
		return Universe{}, vf("universe: invalid name %q", newDisplay)
	}
	card, ok, err := m.lookupLocked(oldName)
	if err != nil {
		return Universe{}, err
	}
	if !ok {
		return Universe{}, ErrNotFound
	}
	code := identity.KeepCode(identity.CodeOf(oldName), m.now())
	newName := identity.Canonical(code, newDisplay)
	if newName == oldName {
		return card, nil
	}
	if _, taken, err := m.lookupLocked(newName); err != nil {
		return Universe{}, err
	} else if taken {
		return Universe{}, ErrExists
	}
	card.Name = newName
	card.Characters = nil
	config, err := encodeCard(card)
	if err != nil {
		return Universe{}, err
	}
	if err := m.store.RenameUniverse(context.Background(), oldName, newName, config); err != nil {
		return Universe{}, err
	}
	renamed, ok := m.Get(newName)
	if !ok {
		return Universe{}, fmt.Errorf("universe: renamed %q but reload failed", newName)
	}
	m.emitChanged()
	return renamed, nil
}

// galleryRoot is the per-universe asset folder.
func (m *Manager) galleryRoot(name string) string {
	return filepath.Join(m.imageRoot, name)
}

func (m *Manager) emitChanged() {
	m.Emit(notify.Change{Kind: notify.KindUniverses})
}

// nameTaken reports whether a canonical name is already stored.
func (m *Manager) nameTaken(name string) bool {
	if m.store == nil {
		return false
	}
	_, err := m.store.GetUniverse(context.Background(), name)
	return err == nil
}

// decodeRecord parses one stored row plus its local character cards.
func (m *Manager) decodeRecord(ctx context.Context, rec storage.UniverseRecord) (*Universe, error) {
	u, err := ParseUniverse([]byte(rec.Config))
	if err != nil {
		return nil, err
	}
	u.Name = rec.Name
	if images, err := m.media.List(ctx, entitymedia.KindUniverse, rec.ID); err != nil {
		log.Printf("universe: %s: images: %v", rec.Name, err)
	} else {
		u.Images = images
	}
	chars, err := m.store.ListUniverseCharacters(ctx, rec.ID)
	if err != nil {
		return nil, err
	}
	for _, row := range chars {
		expanded, err := jsonc.Expand([]byte(row.Config))
		if err != nil {
			log.Printf("universe: %s: character %s: %v", rec.Name, row.Key, err)
			continue
		}
		var card CharacterCard
		if err := json.Unmarshal(expanded, &card); err != nil {
			log.Printf("universe: %s: character %s: %v", rec.Name, row.Key, err)
			continue
		}
		card.Key = row.Key
		if strings.TrimSpace(card.Name) == "" {
			continue
		}
		u.Characters = append(u.Characters, card)
	}
	sort.SliceStable(u.Characters, func(i, j int) bool { return u.Characters[i].Key < u.Characters[j].Key })
	return u, nil
}

// encodeCard marshals a card without its loaded character rows or gallery
// (media rows own images). It is the only writer of a persisted card envelope,
// so it stamps the RFC3339Nano write token here: an envelope without one saves
// with one unconditionally.
func encodeCard(card Universe) (string, error) {
	card.Characters = nil
	card.Images = nil
	card.UpdatedAt = storage.WriteToken()
	raw, err := json.MarshalIndent(card, "", "  ")
	if err != nil {
		return "", fmt.Errorf("universe: encode %q: %w", card.Name, err)
	}
	return string(raw), nil
}
