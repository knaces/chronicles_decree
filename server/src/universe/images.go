package universe

import (
	"fmt"
	"path/filepath"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/imageasset"
)

// imagesDirName is the per-universe gallery folder (travels with the
// universe folder through Copy and bundle export/import).
const imagesDirName = "images"

// ImageDir resolves the writable gallery directory for a universe.
// Templates are read-only, so uploads require a private copy.
func (m *Manager) ImageDir(name string) (string, error) {
	return m.galleryDir(name, true)
}

func (m *Manager) galleryDir(name string, writable bool) (string, error) {
	m.mu.RLock()
	folder, ok := m.folders[name]
	isPrivate := m.private[name]
	m.mu.RUnlock()
	if !ok {
		return "", ErrNotFound
	}
	if writable && !isPrivate {
		return "", fmt.Errorf("%w: template universe %q is read-only; copy it first", apperr.ErrValidation, name)
	}
	root := m.root
	if !isPrivate && m.templateRoot != "" {
		root = m.templateRoot
	}
	return filepath.Join(root, folder, imagesDirName), nil
}

// AddImage stores one uploaded cover and appends it to the gallery. The write
// lock makes read-modify-write one critical section, so concurrent uploads
// cannot drop each other's asset.
func (m *Manager) AddImage(name string, data []byte, ext, note string, tags []string) (Universe, error) {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	current, ok := m.Get(name)
	if !ok {
		return Universe{}, ErrNotFound
	}
	dir, err := m.ImageDir(name)
	if err != nil {
		return Universe{}, err
	}
	file, err := imageasset.Save(dir, data, ext)
	if err != nil {
		return Universe{}, fmt.Errorf("%w: %v", apperr.ErrValidation, err)
	}
	images, err := imageasset.Add(current.Images, imageasset.Asset{File: file, Tags: tags, Note: note})
	if err != nil {
		_ = imageasset.Remove(dir, file)
		return Universe{}, fmt.Errorf("%w: %v", apperr.ErrValidation, err)
	}
	updated := current
	updated.Images = images
	saved, err := m.saveLocked(updated, true, false)
	if err != nil {
		_ = imageasset.Remove(dir, file)
		return Universe{}, err
	}
	return saved, nil
}

// UpdateImage replaces one asset's tags/note.
func (m *Manager) UpdateImage(name, file, note string, tags []string) (Universe, error) {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	current, ok := m.Get(name)
	if !ok {
		return Universe{}, ErrNotFound
	}
	images, found, err := imageasset.Update(current.Images, file, note, tags)
	if err != nil {
		return Universe{}, fmt.Errorf("%w: %v", apperr.ErrValidation, err)
	}
	if !found {
		return Universe{}, fmt.Errorf("universe %q image %q: %w", name, file, ErrNotFound)
	}
	updated := current
	updated.Images = images
	return m.saveLocked(updated, true, false)
}

// DeleteImage removes one asset row and its file.
func (m *Manager) DeleteImage(name, file string) (Universe, error) {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	current, ok := m.Get(name)
	if !ok {
		return Universe{}, ErrNotFound
	}
	dir, err := m.ImageDir(name)
	if err != nil {
		return Universe{}, err
	}
	images, found, err := imageasset.Delete(current.Images, file)
	if err != nil {
		return Universe{}, fmt.Errorf("%w: %v", apperr.ErrValidation, err)
	}
	if !found {
		return Universe{}, fmt.Errorf("universe %q image %q: %w", name, file, ErrNotFound)
	}
	updated := current
	updated.Images = images
	saved, err := m.saveLocked(updated, true, false)
	if err != nil {
		return Universe{}, err
	}
	_ = imageasset.Remove(dir, file)
	return saved, nil
}

// SetPrimaryImage moves one asset to the front (default cover).
func (m *Manager) SetPrimaryImage(name, file string) (Universe, error) {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	current, ok := m.Get(name)
	if !ok {
		return Universe{}, ErrNotFound
	}
	images, found, err := imageasset.Promote(current.Images, file)
	if err != nil {
		return Universe{}, fmt.Errorf("%w: %v", apperr.ErrValidation, err)
	}
	if !found {
		return Universe{}, fmt.Errorf("universe %q image %q: %w", name, file, ErrNotFound)
	}
	updated := current
	updated.Images = images
	return m.saveLocked(updated, true, false)
}

// ImageFile resolves one stored asset for serving.
func (m *Manager) ImageFile(name, file string) (string, error) {
	current, ok := m.Get(name)
	if !ok {
		return "", ErrNotFound
	}
	if _, ok := imageasset.Find(current.Images, file); !ok {
		return "", fmt.Errorf("universe %q image %q: %w", name, file, ErrNotFound)
	}
	dir, err := m.galleryDir(name, false)
	if err != nil {
		return "", err
	}
	return imageasset.Resolve(dir, file)
}
