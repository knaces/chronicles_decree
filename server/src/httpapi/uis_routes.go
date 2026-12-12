package httpapi

import (
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"chronicles-decree/server/src/themeid"
)

// uiInfo is one served UI folder as the switcher sees it. apiVersion is a
// pointer so an absent metadata value is omitted instead of reported as zero.
type uiInfo struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Version     string `json:"version"`
	APIVersion  *int   `json:"apiVersion,omitempty"`
	Entry       string `json:"entry"`
	HasMetadata bool   `json:"hasMetadata"`
}

// listUIs lists every servable UI folder: valid, unreserved, and containing an
// index.html. Metadata is cosmetic, so a broken ui.json never hides a folder.
func (h *handlers) listUIs(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-cache")
	writeJSON(w, http.StatusOK, h.uiList())
}

func (h *handlers) uiList() []uiInfo {
	out := []uiInfo{}
	if h.deps.StaticRoot == "" {
		return out
	}
	entries, err := os.ReadDir(h.deps.StaticRoot)
	if err != nil {
		logError("list uis", err)
		return out
	}
	for _, entry := range entries {
		id := entry.Name()
		if !entry.IsDir() || !themeid.Valid(id) || themeid.Reserved(id) {
			continue
		}
		dir := filepath.Join(h.deps.StaticRoot, id)
		if info, err := os.Stat(filepath.Join(dir, "index.html")); err != nil || info.IsDir() {
			continue
		}
		out = append(out, readUIMetadata(id, filepath.Join(dir, "ui.json")))
	}
	sort.Slice(out, func(i, j int) bool {
		if (out[i].ID == "default") != (out[j].ID == "default") {
			return out[i].ID == "default"
		}
		return out[i].ID < out[j].ID
	})
	return out
}

// readUIMetadata decodes ui.json leniently: unknown keys are ignored,
// wrong-typed known keys are ignored, and a parse failure is logged so the
// folder is reported without metadata.
func readUIMetadata(id, metadataPath string) uiInfo {
	out := uiInfo{ID: id, Entry: "index.html"}
	raw, err := os.ReadFile(metadataPath)
	if err != nil {
		if !errors.Is(err, fs.ErrNotExist) {
			logError("read "+metadataPath, err)
		}
		return out
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		logError("parse "+metadataPath, err)
		return out
	}
	out.HasMetadata = true
	if v, ok := fields["name"]; ok {
		var name string
		if json.Unmarshal(v, &name) == nil {
			out.Name = name
		}
	}
	if v, ok := fields["version"]; ok {
		var version string
		if json.Unmarshal(v, &version) == nil {
			out.Version = version
		}
	}
	if v, ok := fields["apiVersion"]; ok {
		var apiVersion int
		if json.Unmarshal(v, &apiVersion) == nil {
			out.APIVersion = &apiVersion
		}
	}
	if v, ok := fields["entry"]; ok {
		var entry string
		if json.Unmarshal(v, &entry) == nil && strings.TrimSpace(entry) != "" {
			out.Entry = entry
		}
	}
	return out
}
