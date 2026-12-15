package httpapi

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/promptbook"
	"chronicles-decree/server/src/promptscope"
	"chronicles-decree/server/src/user"
)

// promptbookView is one entry plus shipped-preset provenance. Shipped comes
// from the server-owned canonical-name map, never from a display-name match.
type promptbookView struct {
	promptbook.Entry
	Shipped bool `json:"shipped"`
	Edited  bool `json:"edited"`
}

// listPromptbook returns every entry in display order.
func (h *handlers) listPromptbook(w http.ResponseWriter, r *http.Request) {
	entries, err := h.deps.Promptbook.List(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	names, err := h.promptbookPresetNames(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	views := make([]promptbookView, 0, len(entries))
	for _, entry := range entries {
		views = append(views, promptbookViewFor(entry, names, h.deps.Defaults.User.Promptbook))
	}
	writeJSON(w, http.StatusOK, map[string]any{"entries": views})
}

// getPromptbook returns one entry by name (404 when missing).
func (h *handlers) getPromptbook(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if name == "" {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "promptbook name is required"})
		return
	}
	entry, err := h.deps.Promptbook.Get(r.Context(), name)
	if err != nil {
		writeError(w, err)
		return
	}
	names, err := h.promptbookPresetNames(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, promptbookViewFor(entry, names, h.deps.Defaults.User.Promptbook))
}

type putPromptbookRequest struct {
	Text      string   `json:"text"`
	Note      string   `json:"note"`
	Placement string   `json:"placement"`
	Scope     []string `json:"scope"`
	CreatedBy string   `json:"created_by"`
	Version   string   `json:"version"`
	// ExpectedUpdatedAt is the integer updated_at revision the caller last
	// read, sent as an opaque string; empty means an unconditional write.
	ExpectedUpdatedAt string `json:"expected_updated_at"`
}

// putPromptbook upserts one entry by name (name-keyed resource).
func (h *handlers) putPromptbook(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if name == "" {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "promptbook name is required"})
		return
	}
	route(w, r, http.StatusOK, func(ctx context.Context, req putPromptbookRequest) (any, error) {
		return h.deps.Promptbook.Upsert(ctx, promptbook.Entry{
			Name: name, Text: req.Text, Note: req.Note,
			Placement: req.Placement, Scope: promptscope.FromStrings(req.Scope),
			CreatedBy: req.CreatedBy, Version: req.Version,
			ExpectedUpdatedAt: req.ExpectedUpdatedAt,
		})
	})
}

// deletePromptbook removes one entry. References left in cards/config
// are allowed to dangle and are skipped at rebuild time.
func (h *handlers) deletePromptbook(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if name == "" {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "promptbook name is required"})
		return
	}
	if err := h.deps.Promptbook.Delete(r.Context(), name); err != nil {
		writeError(w, err)
		return
	}
	h.forgetPromptbookPreset(r.Context(), name)
	w.WriteHeader(http.StatusNoContent)
}

// forgetPromptbookPreset drops the shipped-preset mapping that pointed at the
// deleted canonical name. A re-created same-display entry then has no
// provenance and is never reset to the shipped preset.
func (h *handlers) forgetPromptbookPreset(ctx context.Context, canonical string) {
	if h.deps.Users == nil {
		return
	}
	profile, err := h.deps.Users.Get(ctx)
	if err != nil {
		log.Printf("httpapi: read profile for promptbook mapping cleanup: %v", err)
		return
	}
	clear := map[string]any{}
	for preset, name := range promptbook.PresetNames(profile.Config) {
		if name == canonical {
			clear[preset] = nil
		}
	}
	if len(clear) == 0 {
		return
	}
	if _, err := h.deps.Users.Patch(ctx, user.ProfilePatch{Config: map[string]any{promptbook.PresetNamesKey: clear}}); err != nil {
		log.Printf("httpapi: clear promptbook preset mapping for %q: %v", canonical, err)
	}
}

// resetPromptbook restores one existing shipped preset in place. The canonical
// entry name is preserved; a deleted preset stays deleted (404), and an entry
// the server did not seed (no mapping) is not reset.
func (h *handlers) resetPromptbook(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if name == "" {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "promptbook name is required"})
		return
	}
	ctx := r.Context()
	entry, err := h.deps.Promptbook.Get(ctx, name)
	if err != nil {
		writeError(w, err)
		return
	}
	names, err := h.promptbookPresetNames(ctx)
	if err != nil {
		writeError(w, err)
		return
	}
	preset, ok := shippedPromptbookPreset(entry, names, h.deps.Defaults.User.Promptbook)
	if !ok {
		writeError(w, fmt.Errorf("%w: promptbook entry %q is not a shipped preset", apperr.ErrValidation, name))
		return
	}
	saved, err := h.deps.Promptbook.Upsert(ctx, promptbook.Entry{
		Name: entry.Name, Text: preset.Text, Note: preset.Note,
		Placement: preset.Placement, Scope: promptscope.FromStrings(preset.Scope),
		CreatedBy: preset.CreatedBy, Version: preset.Version,
	})
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, promptbookViewFor(saved, names, h.deps.Defaults.User.Promptbook))
}

// promptbookPresetNames reads the profile's shipped-preset canonical-name map.
func (h *handlers) promptbookPresetNames(ctx context.Context) (map[string]string, error) {
	if h.deps.Users == nil {
		return map[string]string{}, nil
	}
	profile, err := h.deps.Users.Get(ctx)
	if err != nil {
		return nil, err
	}
	return promptbook.PresetNames(profile.Config), nil
}

// promptbookViewFor marks an entry shipped only when its canonical name is the
// one recorded for a currently shipped preset.
func promptbookViewFor(entry promptbook.Entry, names map[string]string, presets []defaults.PromptbookPreset) promptbookView {
	view := promptbookView{Entry: entry}
	preset, ok := shippedPromptbookPreset(entry, names, presets)
	if !ok {
		return view
	}
	view.Shipped = true
	view.Edited = shippedPromptbookEdited(entry, preset)
	return view
}

// shippedPromptbookPreset resolves the shipped preset mapped to an entry.
func shippedPromptbookPreset(entry promptbook.Entry, names map[string]string, presets []defaults.PromptbookPreset) (defaults.PromptbookPreset, bool) {
	for _, preset := range presets {
		if names[preset.Name] == entry.Name {
			return preset, true
		}
	}
	return defaults.PromptbookPreset{}, false
}

// shippedPromptbookEdited compares the stored entry with the shipped preset:
// trimmed text/note, defaulted placement, normalized scope, created_by, and
// version.
func shippedPromptbookEdited(entry promptbook.Entry, preset defaults.PromptbookPreset) bool {
	if strings.TrimSpace(entry.Text) != strings.TrimSpace(preset.Text) ||
		strings.TrimSpace(entry.Note) != strings.TrimSpace(preset.Note) ||
		strings.TrimSpace(entry.CreatedBy) != strings.TrimSpace(preset.CreatedBy) ||
		strings.TrimSpace(entry.Version) != strings.TrimSpace(preset.Version) {
		return true
	}
	entryPlacement, err := promptbook.NormalizePlacement(entry.Placement)
	if err != nil {
		return true
	}
	presetPlacement, err := promptbook.NormalizePlacement(preset.Placement)
	if err != nil || entryPlacement != presetPlacement {
		return true
	}
	entryScope, err := promptscope.Normalize(entry.Scope)
	if err != nil {
		return true
	}
	presetScope, err := promptscope.Normalize(promptscope.FromStrings(preset.Scope))
	if err != nil || !entryScope.Equal(presetScope) {
		return true
	}
	return false
}
