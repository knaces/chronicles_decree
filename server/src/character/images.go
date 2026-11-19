package character

import (
	"context"
	"fmt"
	"os"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/imageasset"
	"chronicles-decree/server/src/storage"
)

// ImageDir is the on-disk gallery directory for one sheet, resolved from
// its name. Bundles use the same directory for exported images.
func (m *Manager) ImageDir(c Character) string { return m.AssetDir(c.Name) }

// AddImage stores one uploaded image and appends it to the gallery. The
// first asset is the default avatar; a fresh sheet therefore defaults to
// its first upload.
func (m *Manager) AddImage(ctx context.Context, id int64, data []byte, ext, note string, tags []string) (Character, error) {
	current, err := m.Get(ctx, id)
	if err != nil {
		return Character{}, err
	}
	dir := m.ImageDir(current)
	file, err := imageasset.Save(dir, data, ext)
	if err != nil {
		return Character{}, fmt.Errorf("%w: %v", apperr.ErrValidation, err)
	}
	updated := current
	updated.Images = append(append([]imageasset.Asset{}, current.Images...),
		imageasset.Asset{File: file, Tags: tags, Note: note})
	out, err := m.update(ctx, updated, current)
	if err != nil {
		_ = imageasset.Remove(dir, file)
		return Character{}, err
	}
	return out, nil
}

// UpdateImage replaces one asset's tags/note.
func (m *Manager) UpdateImage(ctx context.Context, id int64, file string, note string, tags []string) (Character, error) {
	current, err := m.Get(ctx, id)
	if err != nil {
		return Character{}, err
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
		return Character{}, fmt.Errorf("character %d image %q: %w", id, file, storage.ErrNotFound)
	}
	return m.update(ctx, updated, current)
}

// DeleteImage removes one asset row and its file.
func (m *Manager) DeleteImage(ctx context.Context, id int64, file string) (Character, error) {
	current, err := m.Get(ctx, id)
	if err != nil {
		return Character{}, err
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
		return Character{}, fmt.Errorf("character %d image %q: %w", id, file, storage.ErrNotFound)
	}
	updated.Images = kept
	out, err := m.update(ctx, updated, current)
	if err != nil {
		return Character{}, err
	}
	_ = imageasset.Remove(m.ImageDir(out), file)
	return out, nil
}

// SetPrimaryImage moves one asset to the front of the gallery (default).
func (m *Manager) SetPrimaryImage(ctx context.Context, id int64, file string) (Character, error) {
	current, err := m.Get(ctx, id)
	if err != nil {
		return Character{}, err
	}
	primary, ok := imageasset.Find(current.Images, file)
	if !ok {
		return Character{}, fmt.Errorf("character %d image %q: %w", id, file, storage.ErrNotFound)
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
	return m.update(ctx, updated, current)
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
	return imageasset.Resolve(m.ImageDir(c), file)
}

// moveAssetDir follows a rename so gallery files stay attached to the
// sheet. It returns a rollback closure for a failed write.
func (m *Manager) moveAssetDir(from, to string) func() {
	if from == to {
		return func() {}
	}
	if _, err := os.Stat(from); err != nil {
		return func() {}
	}
	if _, err := os.Stat(to); err == nil {
		// A directory already exists under the new name; leave both in
		// place rather than merging silently.
		return func() {}
	}
	if err := os.Rename(from, to); err != nil {
		return func() {}
	}
	return func() { _ = os.Rename(to, from) }
}
