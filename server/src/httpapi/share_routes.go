package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"chronicles-decree/server/src/character"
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
	mode := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("mode")))
	if mode == "" {
		mode = "skip"
	}
	if mode != "skip" && mode != "overwrite" && mode != "copy" {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "mode must be skip, overwrite, or copy"})
		return
	}
	imported, skipped, renamed, duplicates, updated := 0, 0, 0, 0, 0
	for _, raw := range req.Items {
		action, err := h.importItem(r, req.Kind, mode, raw)
		if err != nil {
			writeError(w, err)
			return
		}
		switch action {
		case "skipped":
			skipped++
		case "renamed":
			renamed++
			imported++
		case "duplicate":
			duplicates++
		case "updated":
			updated++
			imported++
		default:
			imported++
		}
	}
	h.deps.Chats.InvalidateAll()
	writeJSON(w, http.StatusOK, map[string]any{
		"imported": imported, "skipped": skipped, "renamed": renamed,
		"duplicates": duplicates, "updated": updated,
	})
}

// importItem stores one JSON bundle item and reports the action taken
// (added|overwritten|renamed|skipped|duplicate|updated).
func (h *handlers) importItem(r *http.Request, kind, mode string, raw json.RawMessage) (string, error) {
	ctx := r.Context()
	switch kind {
	case "promptbook":
		var entry promptbook.Entry
		if err := json.Unmarshal(raw, &entry); err != nil {
			return "", err
		}
		action := "added"
		if _, err := h.deps.Promptbook.Get(ctx, entry.Name); err == nil {
			switch mode {
			case "overwrite":
				action = "overwritten"
			case "copy":
				entry.Name = h.uniquePromptbookName(ctx, entry.Name)
				action = "renamed"
			default:
				return "skipped", nil
			}
		} else if !errors.Is(err, storage.ErrNotFound) {
			return "", err
		}
		entry.Name = strings.TrimSpace(entry.Name)
		if _, err := h.deps.Promptbook.Upsert(ctx, entry); err != nil {
			return "", err
		}
		return action, nil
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
		if strings.TrimSpace(entry.Name) == "" {
			return "", fmt.Errorf("lorebook name is required")
		}
		target := lorebookmgr.Target{Type: lorebookmgr.TypeUser, ID: entry.Name}
		action := "added"
		if _, err := h.deps.Lorebooks.Book(ctx, target); err == nil {
			switch mode {
			case "overwrite":
				action = "overwritten"
			case "copy":
				target.ID = h.uniqueLorebookName(ctx, entry.Name)
				action = "renamed"
			default:
				return "skipped", nil
			}
		} else if !errors.Is(err, storage.ErrNotFound) {
			return "", err
		}
		if _, err := h.deps.Lorebooks.PutBook(ctx, target, entry.Entries); err != nil {
			return "", err
		}
		return action, nil
	case "universe":
		var card universe.Universe
		if err := json.Unmarshal(raw, &card); err != nil {
			return "", err
		}
		_, action, err := h.deps.Universes.ImportCard(card, mode)
		return action, err
	default:
		return "", fmt.Errorf("unsupported import kind %q", kind)
	}
}

func (h *handlers) uniquePromptbookName(ctx context.Context, base string) string {
	for i := 2; i < 1000; i++ {
		candidate := fmt.Sprintf("%s (%d)", base, i)
		if _, err := h.deps.Promptbook.Get(ctx, candidate); errors.Is(err, storage.ErrNotFound) {
			return candidate
		}
	}
	return base + " (copy)"
}

func (h *handlers) uniqueLorebookName(ctx context.Context, base string) string {
	for i := 2; i < 1000; i++ {
		candidate := fmt.Sprintf("%s (%d)", base, i)
		_, err := h.deps.Lorebooks.Book(ctx, lorebookmgr.Target{Type: lorebookmgr.TypeUser, ID: candidate})
		if errors.Is(err, storage.ErrNotFound) {
			return candidate
		}
	}
	return base + " (copy)"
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
