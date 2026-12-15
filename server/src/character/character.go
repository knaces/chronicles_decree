package character

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/entitymedia"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/library"
	"chronicles-decree/server/src/notify"
	"chronicles-decree/server/src/refs"
	"chronicles-decree/server/src/storage"
)

// Manager owns global character definitions. mu serializes sheet writes so
// a gallery upload cannot clobber a concurrent sheet update (and vice versa).
type Manager struct {
	store        *storage.Manager
	media        *entitymedia.Manager
	clock        func() time.Time
	templateRoot string
	mu           sync.Mutex
	notify.Publisher
}

// New wraps a storage manager.
func New(store *storage.Manager) *Manager {
	return &Manager{store: store, media: entitymedia.New(store), clock: time.Now}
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

// List returns every sheet ordered by name.
func (m *Manager) List(ctx context.Context) ([]Character, error) {
	recs, err := m.store.ListCharacters(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]Character, 0, len(recs))
	for _, rec := range recs {
		c, err := fromRecord(rec)
		if err != nil {
			return nil, err
		}
		out = append(out, m.withImages(ctx, c))
	}
	return out, nil
}

// Get returns one sheet by id; missing -> storage.ErrNotFound.
func (m *Manager) Get(ctx context.Context, id int64) (Character, error) {
	rec, err := m.store.GetCharacter(ctx, id)
	if err != nil {
		return Character{}, err
	}
	c, err := fromRecord(rec)
	if err != nil {
		return Character{}, err
	}
	return m.withImages(ctx, c), nil
}

// GetByName returns one sheet by name; missing -> storage.ErrNotFound.
func (m *Manager) GetByName(ctx context.Context, name string) (Character, error) {
	rec, err := m.store.GetCharacterByName(ctx, strings.TrimSpace(name))
	if err != nil {
		return Character{}, err
	}
	c, err := fromRecord(rec)
	if err != nil {
		return Character{}, err
	}
	return m.withImages(ctx, c), nil
}

// withImages overlays the media-index gallery. Legacy rows that still carry
// the JSON gallery keep it until the one-time media migration runs.
func (m *Manager) withImages(ctx context.Context, c Character) Character {
	if c.ID == 0 || m.media == nil {
		return c
	}
	images, err := m.media.List(ctx, entitymedia.KindCharacter, c.ID)
	if err != nil {
		return c
	}
	if len(images) > 0 || len(c.Images) == 0 {
		c.Images = images
	}
	return c
}

// Resolve maps names to sheets in order, skipping missing names.
func (m *Manager) Resolve(ctx context.Context, names []string) ([]Character, error) {
	out := make([]Character, 0, len(names))
	for _, name := range refs.Normalize(names) {
		c, err := m.GetByName(ctx, name)
		if errors.Is(err, storage.ErrNotFound) {
			continue
		}
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, nil
}

// Create validates and stores a new sheet. The incoming name is a
// display name; the creation-day prefix is stamped here.
func (m *Manager) Create(ctx context.Context, c Character) (Character, error) {
	display := strings.TrimSpace(c.Name)
	if err := identity.ValidateDisplay(display); err != nil {
		return Character{}, err
	}
	c.Name = identity.Canonical(identity.Prefix(m.now()), display)
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.create(ctx, c)
}

// create inserts an already-canonical sheet.
func (m *Manager) create(ctx context.Context, c Character) (Character, error) {
	if err := validate(c); err != nil {
		return Character{}, err
	}
	if _, err := m.store.GetCharacterByName(ctx, c.Name); err == nil {
		detail := ""
		if created, ok := identity.CreatedAt(c.Name); ok {
			detail = fmt.Sprintf(" (created %s)", created.Format("2006-01-02"))
		}
		return Character{}, fmt.Errorf("character %q already exists%s: %w", c.Name, detail, storage.ErrInUse)
	} else if !errors.Is(err, storage.ErrNotFound) {
		return Character{}, err
	}
	rec, err := toRecord(c)
	if err != nil {
		return Character{}, err
	}
	saved, err := m.store.InsertCharacter(ctx, rec)
	if err != nil {
		return Character{}, err
	}
	out, err := fromRecord(saved)
	if err != nil {
		return Character{}, err
	}
	if c.Images != nil {
		_ = m.media.ReplaceMetadata(ctx, entitymedia.KindCharacter, saved.ID, c.Images)
	}
	out = m.withImages(ctx, out)
	m.emitChanged()
	return out, nil
}

// Update replaces an existing sheet by id. The prefix is immutable: the
// incoming name is a display name and keeps the stored creation code.
func (m *Manager) Update(ctx context.Context, c Character) (Character, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	current, err := m.store.GetCharacter(ctx, c.ID)
	if err != nil {
		return Character{}, err
	}
	currentSheet, err := fromRecord(current)
	if err != nil {
		return Character{}, err
	}
	display := identity.DisplayName(strings.TrimSpace(c.Name))
	if err := identity.ValidateDisplay(display); err != nil {
		return Character{}, err
	}
	code := identity.KeepCode(identity.CodeOf(currentSheet.Name), m.now())
	c.Name = identity.Canonical(code, display)
	return m.update(ctx, c, currentSheet)
}

func (m *Manager) update(ctx context.Context, c, current Character) (Character, error) {
	if err := validate(c); err != nil {
		return Character{}, err
	}
	if c.Name != current.Name {
		if other, err := m.store.GetCharacterByName(ctx, c.Name); err == nil && other.ID != c.ID {
			return Character{}, fmt.Errorf("character %q: %w", c.Name, storage.ErrInUse)
		} else if err != nil && !errors.Is(err, storage.ErrNotFound) {
			return Character{}, err
		}
	}
	c.Source = current.Source
	c.SourceKey = current.SourceKey
	// Bump the dotted version when the author left it at the stored revision,
	// matching universe-card edits so a re-export imports as an update.
	incoming := strings.TrimSpace(c.Version)
	if next, bumped := identity.NextVersion(current.Version); bumped &&
		(incoming == "" || incoming == current.Version) {
		c.Version = next
	} else {
		c.Version = incoming
	}
	// A sheet write that omits images (nil) keeps the gallery; the
	// per-image routes own changes, and an explicit [] clears it.
	imagesProvided := c.Images != nil
	if !imagesProvided {
		c.Images = current.Images
	}
	rec, err := toRecord(c)
	if err != nil {
		return Character{}, err
	}
	rec.ID = c.ID
	rec.CreatedAt = current.CreatedAt
	expected, err := storage.ParseRevision(c.ExpectedUpdatedAt)
	if err != nil {
		return Character{}, fmt.Errorf("%w: %v", apperr.ErrValidation, err)
	}
	saved, err := m.store.UpdateCharacter(ctx, rec, expected)
	if err != nil {
		if errors.Is(err, storage.ErrConflict) {
			conflict := &apperr.ConflictError{Entity: "character"}
			if fresh, getErr := m.Get(ctx, c.ID); getErr == nil {
				conflict.Current = fresh
			}
			return Character{}, conflict
		}
		return Character{}, err
	}
	if imagesProvided {
		if err := m.media.ReplaceMetadata(ctx, entitymedia.KindCharacter, saved.ID, c.Images); err != nil {
			return Character{}, err
		}
	}
	out, err := fromRecord(saved)
	if err != nil {
		return Character{}, err
	}
	out = m.withImages(ctx, out)
	m.emitChanged()
	return out, nil
}

// Delete removes a sheet by id and its gallery directory. Dangling
// party/card references are tolerated and skipped at use time.
func (m *Manager) Delete(ctx context.Context, id int64) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	sheet, err := m.Get(ctx, id)
	if err != nil {
		return err
	}
	if err := m.store.DeleteCharacter(ctx, id); err != nil {
		return err
	}
	if err := m.media.Clear(ctx, entitymedia.KindCharacter, id); err != nil {
		return err
	}
	_ = os.RemoveAll(m.ImageDir(sheet))
	m.emitChanged()
	return nil
}

// emitChanged reports a library write. Character sheets feed the G5
// lorebook references and the party cast, so every write rebuilds open
// sessions.
func (m *Manager) emitChanged() {
	m.Emit(notify.Change{Kind: notify.KindCharacters})
}

// AssetDir is the legacy per-character asset directory for gallery images
// (<data>/characters/<slug>). Only the one-time media migration reads it.
func (m *Manager) AssetDir(name string) string {
	return filepath.Join(m.store.DataDir(), "characters", library.Slug(name, "character"))
}
