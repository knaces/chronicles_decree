package character

import (
	"context"
	"errors"
	"fmt"
	"os"

	"chronicles-decree/server/src/entitymedia"
	"chronicles-decree/server/src/imageasset"
	"chronicles-decree/server/src/storage"
)

// ImageDir is the legacy on-disk gallery directory for one sheet (used only
// by the one-time media migration).
func (m *Manager) ImageDir(c Character) string { return m.AssetDir(c.Name) }

// AddImage stores one uploaded image and appends it to the gallery.
func (m *Manager) AddImage(ctx context.Context, id int64, data []byte, ext, note string, tags []string) (Character, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, err := m.Get(ctx, id); err != nil {
		return Character{}, err
	}
	if _, err := m.media.Add(ctx, entitymedia.KindCharacter, id, data, ext, note, tags); err != nil {
		return Character{}, err
	}
	m.emitChanged()
	return m.Get(ctx, id)
}

// UpdateImage replaces one asset's tags/note.
func (m *Manager) UpdateImage(ctx context.Context, id int64, file string, note string, tags []string) (Character, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, err := m.Get(ctx, id); err != nil {
		return Character{}, err
	}
	if _, err := m.media.Update(ctx, entitymedia.KindCharacter, id, file, note, tags); err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return Character{}, fmt.Errorf("character %d image %q: %w", id, file, storage.ErrNotFound)
		}
		return Character{}, err
	}
	m.emitChanged()
	return m.Get(ctx, id)
}

// DeleteImage removes one asset row and its file.
func (m *Manager) DeleteImage(ctx context.Context, id int64, file string) (Character, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, err := m.Get(ctx, id); err != nil {
		return Character{}, err
	}
	if _, err := m.media.Delete(ctx, entitymedia.KindCharacter, id, file); err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return Character{}, fmt.Errorf("character %d image %q: %w", id, file, storage.ErrNotFound)
		}
		return Character{}, err
	}
	m.emitChanged()
	return m.Get(ctx, id)
}

// SetPrimaryImage moves one asset to the front of the gallery (default).
func (m *Manager) SetPrimaryImage(ctx context.Context, id int64, file string) (Character, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, err := m.Get(ctx, id); err != nil {
		return Character{}, err
	}
	if _, err := m.media.Promote(ctx, entitymedia.KindCharacter, id, file); err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return Character{}, fmt.Errorf("character %d image %q: %w", id, file, storage.ErrNotFound)
		}
		return Character{}, err
	}
	m.emitChanged()
	return m.Get(ctx, id)
}

// ImageFile resolves one stored asset for serving.
func (m *Manager) ImageFile(ctx context.Context, id int64, file string) (string, error) {
	c, err := m.Get(ctx, id)
	if err != nil {
		return "", err
	}
	if _, ok := imageasset.Find(c.Images, file); !ok {
		return "", fmt.Errorf("character %d image %q: %w", id, file, storage.ErrNotFound)
	}
	return m.media.Resolve(ctx, entitymedia.KindCharacter, id, file)
}

// ImportImages indexes gallery files extracted from a bundle.
func (m *Manager) ImportImages(ctx context.Context, id int64, dir string, assets []imageasset.Asset) error {
	if err := m.media.ImportFiles(ctx, entitymedia.KindCharacter, id, dir, assets); err != nil {
		return err
	}
	m.emitChanged()
	return nil
}

// ExportImages projects one sheet's gallery into bundle files.
func (m *Manager) ExportImages(ctx context.Context, id int64) ([]entitymedia.File, error) {
	return m.media.ExportFiles(ctx, entitymedia.KindCharacter, id)
}

// MigrateImages moves pre-index gallery files into the media store and clears
// the legacy JSON column. It is a one-time migration.
func (m *Manager) MigrateImages(ctx context.Context) (int, error) {
	recs, err := m.store.ListCharacters(ctx)
	if err != nil {
		return 0, err
	}
	migrated := 0
	var errs []error
	for _, rec := range recs {
		c, err := fromRecord(rec)
		if err != nil {
			errs = append(errs, err)
			continue
		}
		if len(c.Images) == 0 {
			continue
		}
		dir := m.ImageDir(c)
		if err := m.media.ImportFiles(ctx, entitymedia.KindCharacter, c.ID, dir, c.Images); err != nil {
			errs = append(errs, fmt.Errorf("character %s images: %w", c.Name, err))
			continue
		}
		rec.Images = ""
		if _, err := m.store.UpdateCharacter(ctx, rec, 0); err != nil {
			errs = append(errs, err)
			continue
		}
		_ = os.RemoveAll(dir)
		migrated++
	}
	if migrated > 0 {
		m.emitChanged()
	}
	return migrated, errors.Join(errs...)
}
