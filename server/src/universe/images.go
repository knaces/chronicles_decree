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

// AddImage stores one uploaded cover and appends it to the gallery.
func (m *Manager) AddImage(name string, data []byte, ext, note string, tags []string) (Universe, error) {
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
	updated := current
	updated.Images = append(append([]imageasset.Asset{}, current.Images...),
		imageasset.Asset{File: file, Tags: tags, Note: note})
	saved, err := m.save(updated, true, false)
	if err != nil {
		_ = imageasset.Remove(dir, file)
		return Universe{}, err
	}
	return saved, nil
}

// UpdateImage replaces one asset's tags/note.
func (m *Manager) UpdateImage(name, file, note string, tags []string) (Universe, error) {
	current, ok := m.Get(name)
	if !ok {
		return Universe{}, ErrNotFound
	}
	updated := current
	found := false
	for i := range updated.Images {
		if updated.Images[i].File != file {
			continue
		}
		updated.Images[i].Tags = tags
		updated.Images[i].Note = note
		found = true
	}
	if !found {
		return Universe{}, fmt.Errorf("universe %q image %q: %w", name, file, ErrNotFound)
	}
	return m.save(updated, true, false)
}

// DeleteImage removes one asset row and its file.
func (m *Manager) DeleteImage(name, file string) (Universe, error) {
	current, ok := m.Get(name)
	if !ok {
		return Universe{}, ErrNotFound
	}
	dir, err := m.ImageDir(name)
	if err != nil {
		return Universe{}, err
	}
	updated := current
	kept := make([]imageasset.Asset, 0, len(current.Images))
	found := false
	for _, asset := range current.Images {
		if asset.File == file {
			found = true
			continue
		}
		kept = append(kept, asset)
	}
	if !found {
		return Universe{}, fmt.Errorf("universe %q image %q: %w", name, file, ErrNotFound)
	}
	updated.Images = kept
	saved, err := m.save(updated, true, false)
	if err != nil {
		return Universe{}, err
	}
	_ = imageasset.Remove(dir, file)
	return saved, nil
}

// SetPrimaryImage moves one asset to the front (default cover).
func (m *Manager) SetPrimaryImage(name, file string) (Universe, error) {
	current, ok := m.Get(name)
	if !ok {
		return Universe{}, ErrNotFound
	}
	primary, ok := imageasset.Find(current.Images, file)
	if !ok {
		return Universe{}, fmt.Errorf("universe %q image %q: %w", name, file, ErrNotFound)
	}
	reordered := make([]imageasset.Asset, 0, len(current.Images))
	reordered = append(reordered, primary)
	for _, asset := range current.Images {
		if asset.File != file {
			reordered = append(reordered, asset)
		}
	}
	updated := current
	updated.Images = reordered
	return m.save(updated, true, false)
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
