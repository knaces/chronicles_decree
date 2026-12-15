package character

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/library"
	"chronicles-decree/server/src/storage"
)

// ImportSheet installs one shared sheet into the library. mode is
// skip|overwrite|copy; copy renames with a numeric suffix. Imported
// sheets lose any universe provenance (source/source_key).
func (m *Manager) ImportSheet(ctx context.Context, c Character, mode library.Mode) (Character, library.Action, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	c.ID = 0
	c.Source = ""
	c.SourceKey = ""
	name := strings.TrimSpace(c.Name)
	if name == "" {
		return Character{}, "", fmt.Errorf("%w: character name is required", apperr.ErrValidation)
	}
	// Hand-made sheets may lack the prefix: stamp the import day, keep an
	// existing identity code.
	name, display := identity.EnsureCanonical(m.now(), name)
	if err := identity.ValidateDisplay(display); err != nil {
		return Character{}, "", err
	}
	c.Name = name
	if err := normalizeCharacter(&c); err != nil {
		return Character{}, "", err
	}

	existing, err := m.GetByName(ctx, name)
	if err != nil && !errors.Is(err, storage.ErrNotFound) {
		return Character{}, "", err
	}
	if err == nil {
		same, ferr := identity.Same(sheetForFingerprint(c), sheetForFingerprint(existing))
		if ferr != nil {
			return Character{}, "", ferr
		}
		decision, derr := library.Resolve(true, same,
			identity.CanUpgrade(c.CreatedBy, c.Version, existing.CreatedBy, existing.Version),
			mode, func() (string, error) {
				code := identity.CodeOf(name)
				if len(code) > 3 {
					code = code[:3]
				}
				if len(code) < 3 {
					code = identity.Prefix(m.now())
				}
				return identity.Allocate(code, identity.DisplayName(name), m.nameTaken(ctx))
			})
		if derr != nil {
			return Character{}, "", derr
		}
		switch decision.Action {
		case library.ActionDuplicate, library.ActionSkipped:
			return existing, decision.Action, nil
		case library.ActionUpdated, library.ActionOverwritten:
			c.ID = existing.ID
			// JSON imports carry no files; keep the stored gallery and let a
			// bundle import replace it explicitly.
			c.Images = nil
			saved, uerr := m.update(ctx, c, existing)
			return saved, decision.Action, uerr
		case library.ActionRenamed:
			c.Name = decision.Name
			saved, cerr := m.create(ctx, c)
			return saved, decision.Action, cerr
		default:
			return Character{}, "", fmt.Errorf("character %q: %w", name, storage.ErrInUse)
		}
	}
	saved, err := m.create(ctx, c)
	return saved, library.ActionAdded, err
}

// nameTaken reports whether a canonical name exists (copy allocation).
func (m *Manager) nameTaken(ctx context.Context) func(string) bool {
	return func(candidate string) bool {
		_, err := m.store.GetCharacterByName(ctx, candidate)
		return err == nil
	}
}

// sheetForFingerprint drops volatile fields so a re-import of the same
// content compares equal. The write token is one of them: it is envelope
// metadata, not content.
func sheetForFingerprint(c Character) Character {
	c.ID = 0
	c.Source = ""
	c.SourceKey = ""
	c.CreatedAt = 0
	c.UpdatedAt = 0
	c.UpdatedAtToken = ""
	c.Created = ""
	c.Images = nil
	return c
}

// AssetDir is the legacy per-character asset directory for gallery images
// (<data>/characters/<slug>). Only the one-time media migration reads it; new
// galleries live in the media index.
// Import upserts a universe card into the global library. Re-importing
// the same source+key updates in place (idempotent); a name collision
// with a different row returns storage.ErrInUse.
func (m *Manager) Import(ctx context.Context, source, key string, c Character) (Character, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	source = strings.TrimSpace(source)
	key = strings.TrimSpace(key)
	if source == "" || key == "" {
		return Character{}, fmt.Errorf("%w: import source and key are required", apperr.ErrValidation)
	}
	c.ID = 0
	c.Name = strings.TrimSpace(c.Name)
	c.Source = source
	c.SourceKey = key
	display := identity.DisplayName(c.Name)
	if err := identity.ValidateDisplay(display); err != nil {
		return Character{}, err
	}

	existing, err := m.store.GetCharacterBySource(ctx, source, key)
	switch {
	case err == nil:
		c.ID = existing.ID
		c.CreatedAt = existing.CreatedAt
		// Keep the original creation code; the card may rename the display.
		c.Name = identity.Canonical(identity.KeepCode(identity.CodeOf(existing.Name), m.now()), display)
	case errors.Is(err, storage.ErrNotFound):
		// A card that already carries an identity code keeps it, so an
		// app-authored universe card imports under the same identity it was
		// created with (and two cards sharing a display keep distinct slots).
		// A hand-authored plain name is stamped with today's code.
		c.Name = identity.Canonical(identity.KeepCode(identity.CodeOf(c.Name), m.now()), display)
		if other, nameErr := m.store.GetCharacterByName(ctx, c.Name); nameErr == nil {
			detail := ""
			if created, ok := identity.CreatedAt(c.Name); ok {
				detail = fmt.Sprintf(" (created %s)", created.Format("2006-01-02"))
			}
			return Character{}, fmt.Errorf("character %q already exists (id %d)%s: %w",
				c.Name, other.ID, detail, storage.ErrInUse)
		} else if !errors.Is(nameErr, storage.ErrNotFound) {
			return Character{}, nameErr
		}
	default:
		return Character{}, err
	}
	// Universe-card imports carry no gallery files.
	c.Images = nil
	if err := validate(c); err != nil {
		return Character{}, err
	}

	rec, err := toRecord(c)
	if err != nil {
		return Character{}, err
	}
	if c.ID > 0 {
		saved, err := m.store.UpdateCharacter(ctx, rec, 0)
		if err != nil {
			return Character{}, err
		}
		out, err := fromRecord(saved)
		if err != nil {
			return Character{}, err
		}
		out = m.withImages(ctx, out)
		m.emitChanged()
		return out, nil
	}
	saved, err := m.store.InsertCharacter(ctx, rec)
	if err != nil {
		return Character{}, err
	}
	out, err := fromRecord(saved)
	if err != nil {
		return Character{}, err
	}
	out = m.withImages(ctx, out)
	m.emitChanged()
	return out, nil
}
