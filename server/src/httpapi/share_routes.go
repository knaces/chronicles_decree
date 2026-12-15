package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/library"
	"chronicles-decree/server/src/lorebookmgr"
	"chronicles-decree/server/src/promptbook"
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
			entry.UpdatedAtToken = exportToken()
			return []any{entry}, nil
		}
		entries, err := h.deps.Promptbook.List(ctx)
		if err != nil {
			return nil, err
		}
		out := make([]any, 0, len(entries))
		for _, entry := range entries {
			entry.UpdatedAtToken = exportToken()
			out = append(out, entry)
		}
		return out, nil
	case "character":
		if name != "" {
			entry, err := h.deps.Characters.GetByName(ctx, name)
			if err != nil {
				return nil, err
			}
			entry.UpdatedAtToken = exportToken()
			return []any{entry}, nil
		}
		entries, err := h.deps.Characters.List(ctx)
		if err != nil {
			return nil, err
		}
		out := make([]any, 0, len(entries))
		for _, entry := range entries {
			entry.UpdatedAtToken = exportToken()
			out = append(out, entry)
		}
		return out, nil
	case "lorebook":
		if name == "" {
			return nil, fmt.Errorf("%w: lorebook name is required", apperr.ErrValidation)
		}
		bundle, err := h.deps.Lorebooks.ExportBook(ctx, name)
		if err != nil {
			return nil, err
		}
		return []any{bundle}, nil
	case "universe":
		if name == "" {
			return nil, fmt.Errorf("%w: universe name is required", apperr.ErrValidation)
		}
		card, ok := h.deps.Universes.Get(name)
		if !ok {
			return nil, universe.ErrNotFound
		}
		return []any{card}, nil
	default:
		return nil, fmt.Errorf("%w: unsupported export kind %q", apperr.ErrValidation, kind)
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
	// Validate every item before writing anything, so a malformed entry cannot
	// leave an earlier item half-applied. Runtime failures still report how
	// many items landed.
	prepared := make([]func(context.Context) (library.Action, error), 0, len(req.Items))
	for i, raw := range req.Items {
		apply, err := h.prepareImport(req.Kind, mode, raw)
		if err != nil {
			writeError(w, fmt.Errorf("%w (item %d)", err, i+1))
			return
		}
		prepared = append(prepared, apply)
	}
	var tally library.Tally
	for i, apply := range prepared {
		action, err := apply(r.Context())
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{
				"error": err.Error(), "code": apperr.Code(err), "failed_item": i + 1,
				"imported": tally.Imported(), "skipped": tally.Skipped, "renamed": tally.Renamed,
				"duplicates": tally.Duplicate, "updated": tally.Updated,
			})
			return
		}
		tally.Add(action)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"imported": tally.Imported(), "skipped": tally.Skipped, "renamed": tally.Renamed,
		"duplicates": tally.Duplicate, "updated": tally.Updated,
	})
}

// prepareImport decodes and validates one bundle item without writing it.
func (h *handlers) prepareImport(kind string, mode library.Mode, raw json.RawMessage) (func(context.Context) (library.Action, error), error) {
	switch kind {
	case "promptbook":
		var entry promptbook.Entry
		if err := json.Unmarshal(raw, &entry); err != nil {
			return nil, fmt.Errorf("%w: promptbook item: %v", apperr.ErrValidation, err)
		}
		return func(ctx context.Context) (library.Action, error) {
			_, action, err := h.deps.Promptbook.Import(ctx, entry, mode)
			return action, err
		}, nil
	case "character":
		var entry character.Character
		if err := json.Unmarshal(raw, &entry); err != nil {
			return nil, fmt.Errorf("%w: character item: %v", apperr.ErrValidation, err)
		}
		return func(ctx context.Context) (library.Action, error) {
			_, action, err := h.deps.Characters.ImportSheet(ctx, entry, mode)
			return action, err
		}, nil
	case "lorebook":
		var entry lorebookmgr.BookBundle
		if err := json.Unmarshal(raw, &entry); err != nil {
			return nil, fmt.Errorf("%w: lorebook item: %v", apperr.ErrValidation, err)
		}
		return func(ctx context.Context) (library.Action, error) {
			_, action, err := h.deps.Lorebooks.ImportBook(ctx, entry, mode)
			return action, err
		}, nil
	case "universe":
		card, err := universe.ParseUniverse(raw)
		if err != nil {
			return nil, fmt.Errorf("%w: universe item: %v", apperr.ErrValidation, err)
		}
		return func(ctx context.Context) (library.Action, error) {
			_, action, err := h.deps.Universes.ImportCard(*card, mode)
			return action, err
		}, nil
	default:
		return nil, fmt.Errorf("%w: unsupported import kind %q", apperr.ErrValidation, kind)
	}
}

// exportToken is the RFC3339Nano write token stamped into an exported
// character/promptbook envelope. The envelope is that entity's persistence
// form: a file without the key loads as a null token, and every export carries
// a fresh one.
func exportToken() string { return time.Now().UTC().Format(time.RFC3339Nano) }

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
