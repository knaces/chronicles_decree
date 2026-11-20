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
	// Hand-made sheets may lack the prefix: stamp the import day.
	if identity.HasPrefix(name) {
		if err := identity.ValidateDisplay(identity.DisplayName(name)); err != nil {
			return Character{}, "", err
		}
	} else {
		if err := identity.ValidateDisplay(name); err != nil {
			return Character{}, "", err
		}
		name = identity.Canonical(identity.Prefix(m.now()), name)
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
// content compares equal.
func sheetForFingerprint(c Character) Character {
	c.ID = 0
	c.Source = ""
	c.SourceKey = ""
	c.CreatedAt = 0
	c.UpdatedAt = 0
	return c
}

// AssetDir is the per-character asset directory for gallery images
// (<data>/characters/<slug>). Uploads and bundles both use it; a rename
// moves it with the sheet.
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
		code := identity.CodeOf(existing.Name)
		if code == "" {
			code = identity.Prefix(m.now())
		}
		c.Name = identity.Canonical(code, display)
	case errors.Is(err, storage.ErrNotFound):
		// A card that already carries an identity code keeps it, so an
		// app-authored universe card imports under the same identity it was
		// created with (and two cards sharing a display keep distinct slots).
		// A hand-authored plain name is stamped with today's code.
		code := identity.CodeOf(c.Name)
		if code == "" {
			code = identity.Prefix(m.now())
		}
		c.Name = identity.Canonical(code, display)
		if other, nameErr := m.store.GetCharacterByName(ctx, c.Name); nameErr == nil {
			return Character{}, fmt.Errorf("character %q already exists (id %d): %w",
				c.Name, other.ID, storage.ErrInUse)
		} else if !errors.Is(nameErr, storage.ErrNotFound) {
			return Character{}, nameErr
		}
	default:
		return Character{}, err
	}
	if err := validate(c); err != nil {
		return Character{}, err
	}

	rec, err := toRecord(c)
	if err != nil {
		return Character{}, err
	}
	if c.ID > 0 {
		saved, err := m.store.UpdateCharacter(ctx, rec)
		if err != nil {
			return Character{}, err
		}
		out, err := fromRecord(saved)
		if err != nil {
			return Character{}, err
		}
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
	m.emitChanged()
	return out, nil
}
