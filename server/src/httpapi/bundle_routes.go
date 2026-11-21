// Optional tar.zst sharing bundles (universe/character). JSON
// export/import stays the primary path; these routes package a folder,
// assets included, for external sharing.
package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/bundle"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/library"
)

const (
	bundleContentType = "application/zstd"
	bundleBodyMax     = 64 << 20 // compressed request cap
)

// bundleExportRequest resolves the optional name filter.
type bundleItem struct {
	Kind   string `json:"kind"`
	Name   string `json:"name"`
	Action string `json:"action"`
}

// exportBundleArchive writes a zstd-compressed tar of one entity or all
// entities of a kind.
func (h *handlers) exportBundleArchive(w http.ResponseWriter, r *http.Request) {
	kind := strings.TrimSpace(r.URL.Query().Get("kind"))
	name := strings.TrimSpace(r.URL.Query().Get("name"))
	files, err := h.collectBundleFiles(r.Context(), kind, name)
	if err != nil {
		writeError(w, err)
		return
	}
	if len(files) == 0 {
		writeJSON(w, http.StatusNotFound, errorBody{Error: "nothing to export"})
		return
	}
	manifest := bundle.Manifest{
		Kind:       kind,
		Name:       name,
		ExportedAt: time.Now().UTC().Format(time.RFC3339),
	}
	filename := bundleFilePrefix(kind) + "_"
	if name != "" {
		filename += archiveSegment(name)
	} else {
		filename += "all"
	}
	filename += ".tar.zst"
	w.Header().Set("Content-Type", bundleContentType)
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", filename))
	w.WriteHeader(http.StatusOK)
	if err := bundle.Write(w, manifest, files); err != nil {
		// Headers are already sent; the truncated stream signals failure.
		return
	}
}

func bundleFilePrefix(kind string) string {
	if kind == "" {
		return "bundle"
	}
	return kind
}

// archiveSegment sanitizes one archive path segment (spaces are fine in
// tar entries; separators and platform-hostile characters are not).
func archiveSegment(name string) string {
	var b strings.Builder
	for _, r := range strings.TrimSpace(name) {
		if r < 0x20 || strings.ContainsRune(`/\\:*?"<>|`, r) {
			b.WriteRune('_')
			continue
		}
		b.WriteRune(r)
	}
	out := strings.TrimSpace(b.String())
	if out == "" {
		return "bundle"
	}
	return out
}

// collectBundleFiles gathers archive entries for a kind. Empty name means
// every entity of that kind.
func (h *handlers) collectBundleFiles(ctx context.Context, kind, name string) ([]bundle.File, error) {
	switch kind {
	case "universe":
		return h.collectUniverseFiles(name)
	case "character":
		return h.collectCharacterFiles(ctx, name)
	default:
		return nil, fmt.Errorf("%w: unsupported bundle kind %q", apperr.ErrValidation, kind)
	}
}

func (h *handlers) collectUniverseFiles(name string) ([]bundle.File, error) {
	names := []string{name}
	if name == "" {
		for _, card := range h.deps.Universes.List() {
			names = append(names, card.Name)
		}
	}
	var files []bundle.File
	for _, universeName := range names {
		folder, ok := h.deps.Universes.ExportFolder(universeName)
		if !ok {
			return nil, fmt.Errorf("%w: universe %q not found", apperr.ErrValidation, universeName)
		}
		prefix := "universe_" + archiveSegment(universeName)
		err := filepath.WalkDir(folder, func(p string, d os.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if d.IsDir() {
				return nil
			}
			rel, err := filepath.Rel(folder, p)
			if err != nil {
				return err
			}
			data, err := os.ReadFile(p)
			if err != nil {
				return err
			}
			files = append(files, bundle.File{
				Path: path.Join(prefix, filepath.ToSlash(rel)), Data: data,
			})
			return nil
		})
		if err != nil {
			return nil, fmt.Errorf("bundle: read universe %q: %w", universeName, err)
		}
	}
	return files, nil
}

func (h *handlers) collectCharacterFiles(ctx context.Context, name string) ([]bundle.File, error) {
	sheets := make([]character.Character, 0, 1)
	if name != "" {
		sheet, err := h.deps.Characters.GetByName(ctx, name)
		if err != nil {
			return nil, err
		}
		sheets = append(sheets, sheet)
	} else {
		list, err := h.deps.Characters.List(ctx)
		if err != nil {
			return nil, err
		}
		sheets = append(sheets, list...)
	}
	var files []bundle.File
	for _, sheet := range sheets {
		exported := sheet
		exported.ID = 0
		exported.Source = ""
		exported.SourceKey = ""
		exported.CreatedAt = 0
		exported.UpdatedAt = 0
		prefix := "character_" + archiveSegment(sheet.Name)
		entry, err := bundle.JSONFile(path.Join(prefix, "character.json"), exported)
		if err != nil {
			return nil, err
		}
		files = append(files, entry)
		// Reserved associated-image folder (no producer yet).
		assetDir := h.deps.Characters.AssetDir(sheet.Name)
		if info, err := os.Stat(assetDir); err == nil && info.IsDir() {
			_ = filepath.WalkDir(assetDir, func(p string, d os.DirEntry, walkErr error) error {
				if walkErr != nil || d.IsDir() {
					return nil
				}
				rel, relErr := filepath.Rel(assetDir, p)
				if relErr != nil {
					return nil
				}
				data, readErr := os.ReadFile(p)
				if readErr != nil {
					return nil
				}
				files = append(files, bundle.File{
					Path: path.Join(prefix, "images", filepath.ToSlash(rel)), Data: data,
				})
				return nil
			})
		}
	}
	return files, nil
}

// importBundleArchive installs tar.zst entities with skip|overwrite|copy.
func (h *handlers) importBundleArchive(w http.ResponseWriter, r *http.Request) {
	mode, err := library.ParseMode(r.URL.Query().Get("mode"))
	if err != nil {
		writeError(w, err)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, bundleBodyMax)
	raw, err := io.ReadAll(r.Body)
	if err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			writeJSON(w, http.StatusRequestEntityTooLarge, errorBody{Error: "bundle too large"})
			return
		}
		writeError(w, err)
		return
	}
	manifest, files, err := bundle.Read(bytes.NewReader(raw), bundle.DefaultLimits())
	if err != nil {
		writeError(w, err)
		return
	}
	tempDir, err := os.MkdirTemp(h.deps.Store.DataDir(), ".bundle-*")
	if err != nil {
		writeError(w, err)
		return
	}
	defer func() { _ = os.RemoveAll(tempDir) }()
	if err := bundle.Extract(tempDir, files); err != nil {
		writeError(w, err)
		return
	}

	var imported []bundleItem
	switch manifest.Kind {
	case "universe":
		imported, err = h.importUniverseArchive(r, tempDir, mode)
	case "character":
		imported, err = h.importCharacterArchive(r, tempDir, mode)
	default:
		err = fmt.Errorf("%w: unsupported bundle kind %q", apperr.ErrValidation, manifest.Kind)
	}
	if err != nil {
		writeError(w, err)
		return
	}
	var tally library.Tally
	for _, item := range imported {
		tally.Add(library.Action(item.Action))
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"kind": manifest.Kind, "items": imported,
		"added": tally.Added, "renamed": tally.Renamed, "overwritten": tally.Overwritten,
		"skipped": tally.Skipped, "duplicates": tally.Duplicate, "updated": tally.Updated,
	})
}

func (h *handlers) importUniverseArchive(r *http.Request, tempDir string, mode library.Mode) ([]bundleItem, error) {
	dirs, err := universeDirs(tempDir)
	if err != nil {
		return nil, err
	}
	if len(dirs) == 0 {
		return nil, fmt.Errorf("%w: archive has no universe card file", apperr.ErrValidation)
	}
	items := make([]bundleItem, 0, len(dirs))
	for _, dir := range dirs {
		card, action, err := h.deps.Universes.Import(filepath.Join(tempDir, dir), mode)
		if err != nil {
			return nil, err
		}
		items = append(items, bundleItem{Kind: "universe", Name: card.Name, Action: string(action)})
	}
	return items, nil
}

// universeDirs lists directories (at most two levels deep) holding a universe
// card file, mirroring the archive layout. The card is <folder>.json
// (preferred) or universe.json; archives wrap the folder as universe_<name>,
// so the original folder name's file is accepted there too.
func universeDirs(root string) ([]string, error) {
	var dirs []string
	err := filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !d.IsDir() {
			return nil
		}
		rel, relErr := filepath.Rel(root, p)
		if relErr != nil {
			return relErr
		}
		if rel == "." {
			return nil
		}
		if strings.Count(filepath.ToSlash(rel), "/") > 1 {
			return filepath.SkipDir
		}
		if universeCardDir(p) {
			dirs = append(dirs, filepath.ToSlash(rel))
			return filepath.SkipDir
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	sort.Strings(dirs)
	return dirs, nil
}

// universeCardDir reports whether dir holds a universe card file.
func universeCardDir(dir string) bool {
	base := filepath.Base(dir)
	names := []string{"universe.json", base + ".json"}
	if stripped := strings.TrimPrefix(base, "universe_"); stripped != base {
		names = append(names, stripped+".json")
	}
	for _, name := range names {
		if info, err := os.Stat(filepath.Join(dir, name)); err == nil && !info.IsDir() {
			return true
		}
	}
	return false
}

func (h *handlers) importCharacterArchive(r *http.Request, tempDir string, mode library.Mode) ([]bundleItem, error) {
	sheets, err := characterSheets(tempDir)
	if err != nil {
		return nil, err
	}
	if len(sheets) == 0 {
		return nil, fmt.Errorf("%w: archive has no character.json", apperr.ErrValidation)
	}
	items := make([]bundleItem, 0, len(sheets))
	for _, sheet := range sheets {
		saved, action, err := h.deps.Characters.ImportSheet(r.Context(), sheet.sheet, mode)
		if err != nil {
			return nil, err
		}
		if sheet.imagesDir != "" {
			if err := installCharacterImages(sheet.imagesDir, h.deps.Characters.AssetDir(saved.Name)); err != nil {
				return nil, err
			}
		}
		items = append(items, bundleItem{Kind: "character", Name: saved.Name, Action: string(action)})
	}
	return items, nil
}

type archivedSheet struct {
	sheet     character.Character
	imagesDir string
}

// characterSheets reads every character.json (max two levels) plus its
// sibling images folder.
func characterSheets(root string) ([]archivedSheet, error) {
	var out []archivedSheet
	err := filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			rel, relErr := filepath.Rel(root, p)
			if relErr != nil {
				return relErr
			}
			if rel != "." && strings.Count(filepath.ToSlash(rel), "/") > 1 {
				return filepath.SkipDir
			}
			return nil
		}
		if d.Name() != "character.json" {
			return nil
		}
		raw, readErr := os.ReadFile(p)
		if readErr != nil {
			return readErr
		}
		var sheet character.Character
		if decodeErr := json.Unmarshal(raw, &sheet); decodeErr != nil {
			return fmt.Errorf("bundle: decode %s: %w", p, decodeErr)
		}
		dir := filepath.Dir(p)
		imagesDir := ""
		if info, statErr := os.Stat(filepath.Join(dir, "images")); statErr == nil && info.IsDir() {
			imagesDir = filepath.Join(dir, "images")
		}
		out = append(out, archivedSheet{sheet: sheet, imagesDir: imagesDir})
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// installCharacterImages copies bundle images into the reserved asset dir.
func installCharacterImages(srcDir, dstDir string) error {
	return filepath.WalkDir(srcDir, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		rel, relErr := filepath.Rel(srcDir, p)
		if relErr != nil {
			return relErr
		}
		data, readErr := os.ReadFile(p)
		if readErr != nil {
			return readErr
		}
		target := filepath.Join(dstDir, rel)
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		return os.WriteFile(target, data, 0o644)
	})
}
