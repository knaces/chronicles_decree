package universe

import (
	"context"
	"errors"
	"fmt"

	"chronicles-decree/server/src/entitymedia"
	"chronicles-decree/server/src/imageasset"
	"chronicles-decree/server/src/storage"
)

// ImageDir is kept for legacy bundle/migration callers; new writes go through
// the media index and no longer live in a per-universe folder.
func (m *Manager) ImageDir(name string) (string, error) {
	if _, ok := m.Get(name); !ok {
		return "", ErrNotFound
	}
	return m.galleryRoot(name), nil
}

// AddImage stores one uploaded cover and appends it to the gallery.
func (m *Manager) AddImage(name string, data []byte, ext, note string, tags []string) (Universe, error) {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	if _, ok := m.Get(name); !ok {
		return Universe{}, ErrNotFound
	}
	rec, err := m.store.GetUniverse(context.Background(), name)
	if err != nil {
		return Universe{}, err
	}
	if _, err := m.media.Add(context.Background(), entitymedia.KindUniverse, rec.ID, data, ext, note, tags); err != nil {
		return Universe{}, err
	}
	m.emitChanged()
	return m.imageCard(name)
}

// UpdateImage replaces one asset's tags/note.
func (m *Manager) UpdateImage(name, file, note string, tags []string) (Universe, error) {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	if _, ok := m.Get(name); !ok {
		return Universe{}, ErrNotFound
	}
	rec, err := m.store.GetUniverse(context.Background(), name)
	if err != nil {
		return Universe{}, err
	}
	if _, err := m.media.Update(context.Background(), entitymedia.KindUniverse, rec.ID, file, note, tags); err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return Universe{}, fmt.Errorf("universe %q image %q: %w", name, file, ErrNotFound)
		}
		return Universe{}, err
	}
	m.emitChanged()
	return m.imageCard(name)
}

// DeleteImage removes one asset row and its file.
func (m *Manager) DeleteImage(name, file string) (Universe, error) {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	if _, ok := m.Get(name); !ok {
		return Universe{}, ErrNotFound
	}
	rec, err := m.store.GetUniverse(context.Background(), name)
	if err != nil {
		return Universe{}, err
	}
	if _, err := m.media.Delete(context.Background(), entitymedia.KindUniverse, rec.ID, file); err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return Universe{}, fmt.Errorf("universe %q image %q: %w", name, file, ErrNotFound)
		}
		return Universe{}, err
	}
	m.emitChanged()
	return m.imageCard(name)
}

// SetPrimaryImage moves one asset to the front (default cover).
func (m *Manager) SetPrimaryImage(name, file string) (Universe, error) {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	if _, ok := m.Get(name); !ok {
		return Universe{}, ErrNotFound
	}
	rec, err := m.store.GetUniverse(context.Background(), name)
	if err != nil {
		return Universe{}, err
	}
	if _, err := m.media.Promote(context.Background(), entitymedia.KindUniverse, rec.ID, file); err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return Universe{}, fmt.Errorf("universe %q image %q: %w", name, file, ErrNotFound)
		}
		return Universe{}, err
	}
	m.emitChanged()
	return m.imageCard(name)
}

// ImageFile resolves one stored asset for serving.
func (m *Manager) ImageFile(name, file string) (string, error) {
	card, ok := m.Get(name)
	if !ok {
		return "", ErrNotFound
	}
	if _, ok := imageasset.Find(card.Images, file); !ok {
		return "", fmt.Errorf("universe %q image %q: %w", name, file, ErrNotFound)
	}
	row, err := m.store.GetUniverse(context.Background(), name)
	if err != nil {
		return "", err
	}
	return m.media.Resolve(context.Background(), entitymedia.KindUniverse, row.ID, file)
}

func (m *Manager) imageCard(name string) (Universe, error) {
	card, ok := m.Get(name)
	if !ok {
		return Universe{}, ErrNotFound
	}
	return card, nil
}
