package httpapi

import (
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

const sharedMaxBytes = 32 << 20

type sharedFile struct {
	Name     string `json:"name"`
	Size     int64  `json:"size"`
	Modified int64  `json:"modified"`
}

// Public shared folder (all profiles).
func (h *handlers) listShared(w http.ResponseWriter, r *http.Request) {
	h.listSharedDir(w, h.deps.SharedDir)
}

func (h *handlers) putShared(w http.ResponseWriter, r *http.Request) {
	h.putSharedDir(w, r, h.deps.SharedDir)
}

func (h *handlers) getShared(w http.ResponseWriter, r *http.Request) {
	h.getSharedDir(w, r, h.deps.SharedDir)
}

func (h *handlers) deleteShared(w http.ResponseWriter, r *http.Request) {
	h.deleteSharedDir(w, r, h.deps.SharedDir)
}

// Profile-private shared folder (same rules, isolated per profile).
func (h *handlers) listProfileShared(w http.ResponseWriter, r *http.Request) {
	h.listSharedDir(w, h.deps.ProfileSharedDir)
}

func (h *handlers) putProfileShared(w http.ResponseWriter, r *http.Request) {
	h.putSharedDir(w, r, h.deps.ProfileSharedDir)
}

func (h *handlers) getProfileShared(w http.ResponseWriter, r *http.Request) {
	h.getSharedDir(w, r, h.deps.ProfileSharedDir)
}

func (h *handlers) deleteProfileShared(w http.ResponseWriter, r *http.Request) {
	h.deleteSharedDir(w, r, h.deps.ProfileSharedDir)
}

func (h *handlers) listSharedDir(w http.ResponseWriter, dir string) {
	if dir == "" {
		writeJSON(w, http.StatusOK, map[string]any{"files": []sharedFile{}})
		return
	}
	_ = os.MkdirAll(dir, 0o755)
	entries, err := os.ReadDir(dir)
	if handleErr(w, err) {
		return
	}
	files := make([]sharedFile, 0, len(entries))
	for _, entry := range entries {
		if entry.IsDir() || !sharedExtension(entry.Name()) {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		files = append(files, sharedFile{
			Name: entry.Name(), Size: info.Size(), Modified: info.ModTime().Unix(),
		})
	}
	sort.Slice(files, func(i, j int) bool { return files[i].Name < files[j].Name })
	writeJSON(w, http.StatusOK, map[string]any{"files": files})
}

func (h *handlers) putSharedDir(w http.ResponseWriter, r *http.Request, dir string) {
	name := sharedName(r.URL.Query().Get("name"))
	if name == "" {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "valid file name is required"})
		return
	}
	if dir == "" {
		writeJSON(w, http.StatusServiceUnavailable, errorBody{Error: "shared folder unavailable"})
		return
	}
	if err := os.MkdirAll(dir, 0o755); handleErr(w, err) {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, sharedMaxBytes)
	target := filepath.Join(dir, name)
	tmp, err := os.CreateTemp(dir, ".upload-*")
	if handleErr(w, err) {
		return
	}
	tmpName := tmp.Name()
	defer func() {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
	}()
	if _, err := io.Copy(tmp, r.Body); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			writeJSON(w, http.StatusRequestEntityTooLarge, errorBody{Error: "shared file too large"})
			return
		}
		if handleErr(w, err) {
			return
		}
	}
	if handleErr(w, tmp.Close()) {
		return
	}
	if handleErr(w, os.Rename(tmpName, target)) {
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"name": name})
}

func (h *handlers) getSharedDir(w http.ResponseWriter, r *http.Request, dir string) {
	name := sharedName(r.PathValue("name"))
	if name == "" || dir == "" {
		writeJSON(w, http.StatusNotFound, errorBody{Error: "not found"})
		return
	}
	path := filepath.Join(dir, name)
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		writeJSON(w, http.StatusNotFound, errorBody{Error: "not found"})
		return
	}
	switch strings.ToLower(filepath.Ext(name)) {
	case ".json":
		w.Header().Set("Content-Type", "application/json")
	case ".md":
		w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
	default:
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	}
	file, err := os.Open(path)
	if err != nil {
		writeJSON(w, http.StatusNotFound, errorBody{Error: "not found"})
		return
	}
	defer func() { _ = file.Close() }()
	http.ServeContent(w, r, name, info.ModTime(), file)
}

func (h *handlers) deleteSharedDir(w http.ResponseWriter, r *http.Request, dir string) {
	name := sharedName(r.PathValue("name"))
	if name == "" || dir == "" {
		writeJSON(w, http.StatusNotFound, errorBody{Error: "not found"})
		return
	}
	if err := os.Remove(filepath.Join(dir, name)); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			writeJSON(w, http.StatusNotFound, errorBody{Error: "not found"})
			return
		}
		if handleErr(w, err) {
			return
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

func sharedName(raw string) string {
	name := filepath.Base(strings.TrimSpace(raw))
	if name == "." || name == ".." || name == "" || strings.ContainsAny(name, `/\`) {
		return ""
	}
	if !sharedExtension(name) {
		return ""
	}
	return name
}

func sharedExtension(name string) bool {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".json", ".md", ".txt", ".zst":
		return true
	default:
		return false
	}
}
