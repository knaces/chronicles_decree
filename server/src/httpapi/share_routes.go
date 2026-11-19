package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/library"
	"chronicles-decree/server/src/lorebookmgr"
	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/promptbook"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/universe"
)

const bundleFormat = "chronicles-decree"

type jsonBundle struct {
	Format     string            `json:"format"`
	Version    int               `json:"version"`
	Kind       string            `json:"kind"`
	ExportedAt string            `json:"exported_at"`
	Items      []json.RawMessage `json:"items"`
}

type lorebookBundle struct {
	Name    string                    `json:"name"`
	Entries map[string]lorebooks.Spec `json:"entries"`
}

func (h *handlers) exportBundle(w http.ResponseWriter, r *http.Request) {
	kind := strings.TrimSpace(r.URL.Query().Get("kind"))
	name := strings.TrimSpace(r.URL.Query().Get("name"))
	items, err := h.exportItems(r, kind, name)
	if err != nil {
		writeError(w, err)
		return
	}
	out := jsonBundle{
		Format: bundleFormat, Version: 1, Kind: kind,
		ExportedAt: time.Now().UTC().Format(time.RFC3339),
	}
	for _, item := range items {
		raw, err := json.Marshal(item)
		if err != nil {
			writeError(w, err)
			return
		}
		out.Items = append(out.Items, raw)
	}
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", bundleFileName(kind, name)))
	writeJSON(w, http.StatusOK, out)
}

func (h *handlers) exportItems(r *http.Request, kind, name string) ([]any, error) {
	ctx := r.Context()
	switch kind {
	case "promptbook":
		if name != "" {
			entry, err := h.deps.Promptbook.Get(ctx, name)
			if err != nil {
				return nil, err
			}
			return []any{entry}, nil
		}
		entries, err := h.deps.Promptbook.List(ctx)
		if err != nil {
			return nil, err
		}
		out := make([]any, 0, len(entries))
		for _, entry := range entries {
			out = append(out, entry)
		}
		return out, nil
	case "character":
		if name != "" {
			entry, err := h.deps.Characters.GetByName(ctx, name)
			if err != nil {
				return nil, err
			}
			return []any{entry}, nil
		}
		entries, err := h.deps.Characters.List(ctx)
		if err != nil {
			return nil, err
		}
		out := make([]any, 0, len(entries))
		for _, entry := range entries {
			out = append(out, entry)
		}
		return out, nil
	case "lorebook":
		if name == "" {
			return nil, fmt.Errorf("lorebook name is required")
		}
		book, err := h.deps.Lorebooks.Book(ctx, lorebookmgr.Target{Type: lorebookmgr.TypeUser, ID: name})
		if err != nil {
			return nil, err
		}
		return []any{lorebookBundle{Name: name, Entries: book.Entries}}, nil
	case "universe":
		if name == "" {
			return nil, fmt.Errorf("universe name is required")
		}
		card, ok := h.deps.Universes.Get(name)
		if !ok {
			return nil, universe.ErrNotFound
		}
		return []any{card}, nil
	default:
		return nil, fmt.Errorf("unsupported export kind %q", kind)
	}
}

func (h *handlers) importBundle(w http.ResponseWriter, r *http.Request) {
	var req jsonBundle
	if !decodeBody(w, r, &req) {
		return
	}
	if req.Format != bundleFormat || req.Version != 1 {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "unsupported bundle format"})
		return
	}
	mode, err := library.ParseMode(r.URL.Query().Get("mode"))
	if err != nil {
		writeError(w, err)
		return
	}
	var tally library.Tally
	for _, raw := range req.Items {
		action, err := h.importItem(r, req.Kind, mode, raw)
		if err != nil {
			writeError(w, err)
			return
		}
		tally.Add(action)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"imported": tally.Imported(), "skipped": tally.Skipped, "renamed": tally.Renamed,
		"duplicates": tally.Duplicate, "updated": tally.Updated,
	})
}

// importItem stores one JSON bundle item and reports the action taken.
func (h *handlers) importItem(r *http.Request, kind string, mode library.Mode, raw json.RawMessage) (library.Action, error) {
	ctx := r.Context()
	switch kind {
	case "promptbook":
		var entry promptbook.Entry
		if err := json.Unmarshal(raw, &entry); err != nil {
			return "", err
		}
		entry.Name = strings.TrimSpace(entry.Name)
		exists := false
		if _, err := h.deps.Promptbook.Get(ctx, entry.Name); err == nil {
			exists = true
		} else if !errors.Is(err, storage.ErrNotFound) {
			return "", err
		}
		decision, err := library.Resolve(exists, false, false, mode, func() (string, error) {
			return library.Unique(entry.Name, func(candidate string) bool {
				_, err := h.deps.Promptbook.Get(ctx, candidate)
				return err == nil
			}), nil
		})
		if err != nil {
			return "", err
		}
		if decision.Action == library.ActionSkipped {
			return decision.Action, nil
		}
		if decision.Action == library.ActionRenamed {
			entry.Name = decision.Name
		}
		if _, err := h.deps.Promptbook.Upsert(ctx, entry); err != nil {
			return "", err
		}
		return decision.Action, nil
	case "character":
		var entry character.Character
		if err := json.Unmarshal(raw, &entry); err != nil {
			return "", err
		}
		_, action, err := h.deps.Characters.ImportSheet(ctx, entry, mode)
		return action, err
	case "lorebook":
		var entry lorebookBundle
		if err := json.Unmarshal(raw, &entry); err != nil {
			return "", err
		}
		entry.Name = strings.TrimSpace(entry.Name)
		if entry.Name == "" {
			return "", fmt.Errorf("lorebook name is required")
		}
		exists := false
		if _, err := h.deps.Lorebooks.Book(ctx, lorebookmgr.Target{Type: lorebookmgr.TypeUser, ID: entry.Name}); err == nil {
			exists = true
		} else if !errors.Is(err, storage.ErrNotFound) {
			return "", err
		}
		decision, err := library.Resolve(exists, false, false, mode, func() (string, error) {
			return library.Unique(entry.Name, func(candidate string) bool {
				_, err := h.deps.Lorebooks.Book(ctx, lorebookmgr.Target{Type: lorebookmgr.TypeUser, ID: candidate})
				return err == nil
			}), nil
		})
		if err != nil {
			return "", err
		}
		if decision.Action == library.ActionSkipped {
			return decision.Action, nil
		}
		target := lorebookmgr.Target{Type: lorebookmgr.TypeUser, ID: entry.Name}
		if decision.Action == library.ActionRenamed {
			target.ID = decision.Name
		}
		if _, err := h.deps.Lorebooks.PutBook(ctx, target, entry.Entries); err != nil {
			return "", err
		}
		return decision.Action, nil
	case "universe":
		card, err := universe.ParseUniverse(raw)
		if err != nil {
			return "", err
		}
		_, action, err := h.deps.Universes.ImportCard(*card, mode)
		return action, err
	default:
		return "", fmt.Errorf("unsupported import kind %q", kind)
	}
}

func bundleFileName(kind, name string) string {
	if kind == "" {
		kind = "bundle"
	}
	if name == "" {
		return "chronicles-" + kind + ".json"
	}
	safe := strings.NewReplacer("/", "_", `\`, "_", " ", "_").Replace(name)
	return "chronicles-" + kind + "-" + safe + ".json"
}
