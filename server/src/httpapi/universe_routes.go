package httpapi

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/imageasset"
	"chronicles-decree/server/src/universe"
)

// listUniverses returns the loaded universe templates (name + note +
// metadata + counts); full cards on the detail route.
func (h *handlers) listUniverses(w http.ResponseWriter, r *http.Request) {
	cards := h.deps.Universes.List()
	out := make([]universeSummary, 0, len(cards))
	for _, u := range cards {
		created := ""
		if t, ok := identity.CreatedAt(u.Name); ok {
			created = t.Format("2006-01-02")
		}
		out = append(out, universeSummary{
			Name: u.Name, Note: u.Note, CreatedBy: u.CreatedBy,
			Version: u.Version, Tags: u.Tags,
			InstructionSets: len(u.Instructions), Scenarios: len(u.Scenarios),
			Source:  h.deps.Universes.Source(u.Name),
			Image:   defaultImage(u.Images),
			Created: created, UpdatedAt: u.UpdatedAt,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"universes": out})
}

// getUniverse returns one full universe card by name.
func (h *handlers) getUniverse(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	u, ok := h.deps.Universes.Get(name)
	if !ok {
		writeJSON(w, http.StatusNotFound, errorBody{Error: "universe not found"})
		return
	}
	writeJSON(w, http.StatusOK, u)
}

// putUniverseRequest is the card body plus the conditional write token. The
// token is request-only, so it does not live on universe.Universe (which is
// persisted as the card envelope).
type putUniverseRequest struct {
	universe.Universe
	// ExpectedUpdatedAt is the card envelope's updated_at token the caller
	// last read; empty means an unconditional write.
	ExpectedUpdatedAt string `json:"expected_updated_at"`
}

// putUniverse creates or overwrites a universe template folder.
func (h *handlers) putUniverse(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if name == "" {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "universe name is required"})
		return
	}
	overwrite := r.URL.Query().Get("overwrite") == "true"
	route(w, r, http.StatusOK, func(ctx context.Context, req putUniverseRequest) (any, error) {
		// Character cards are stored as universe_character rows and authored
		// through /universes/{name}/characters; the card body never carries
		// them. Reject instead of silently dropping edits.
		card := req.Universe
		if len(card.Characters) > 0 {
			return nil, fmt.Errorf("%w: universe characters are managed through the character routes, not the card body", apperr.ErrValidation)
		}
		card.Name = name
		return h.deps.Universes.Save(card, overwrite, req.ExpectedUpdatedAt)
	})
}

// deleteUniverse removes one universe folder.
func (h *handlers) deleteUniverse(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if err := h.deps.Universes.Delete(name); err != nil {
		if errors.Is(err, universe.ErrNotFound) {
			writeJSON(w, http.StatusNotFound, errorBody{Error: "universe not found"})
			return
		}
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// copyUniverse duplicates an existing universe folder under a new name.
func (h *handlers) copyUniverse(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	var req struct {
		Name string `json:"name"`
	}
	if !decodeOptionalBody(w, r, &req) {
		return
	}
	copied, err := h.deps.Universes.Copy(name, req.Name)
	if err != nil {
		switch {
		case errors.Is(err, universe.ErrNotFound):
			writeJSON(w, http.StatusNotFound, errorBody{Error: "universe not found"})
		case errors.Is(err, universe.ErrExists):
			writeJSON(w, http.StatusConflict, errorBody{Error: err.Error()})
		default:
			writeError(w, err)
		}
		return
	}
	writeJSON(w, http.StatusCreated, copied)
}

// renameUniverse moves a private universe to a new display name and migrates
// every reference (chat settings, profile override, imported character source)
// so the entity keeps its chats and assets.
func (h *handlers) renameUniverse(w http.ResponseWriter, r *http.Request) {
	oldName := r.PathValue("name")
	route(w, r, http.StatusOK, func(ctx context.Context, req struct {
		Name string `json:"name"`
	}) (any, error) {
		display := strings.TrimSpace(req.Name)
		if display == "" {
			return nil, fmt.Errorf("%w: name is required", apperr.ErrValidation)
		}
		card, err := h.deps.Universes.Rename(oldName, display)
		if err != nil {
			return nil, err
		}
		report, refErr := h.deps.Store.RenameUniverseReferences(ctx, oldName, card.Name)
		if refErr != nil {
			// Cross-database references are validated first, so a failure here
			// is exceptional. Try to put the folder back under the old name.
			if _, revertErr := h.deps.Universes.Rename(card.Name, identity.DisplayName(oldName)); revertErr != nil {
				return nil, fmt.Errorf("rename references failed (%v); reverting the folder also failed: %w", refErr, revertErr)
			}
			return nil, refErr
		}
		return map[string]any{"universe": card, "renamed": report}, nil
	})
}

// reloadUniverses re-scans the template root. Broken folders are
// reported as warnings while valid universes still load.
func (h *handlers) reloadUniverses(w http.ResponseWriter, r *http.Request) {
	err := h.deps.Universes.Reload()
	warnings := []string{}
	if err != nil {
		warnings = append(warnings, err.Error())
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"count":    len(h.deps.Universes.List()),
		"warnings": warnings,
	})
}

// universeSummary is the list-view projection of a universe card.
type universeSummary struct {
	Name            string   `json:"name"`
	Note            string   `json:"note,omitempty"`
	CreatedBy       string   `json:"created_by,omitempty"`
	Version         string   `json:"version,omitempty"`
	Tags            []string `json:"tags,omitempty"`
	InstructionSets int      `json:"instruction_sets"`
	Scenarios       int      `json:"scenarios"`
	Source          string   `json:"source,omitempty"` // user | template
	// Image is the default cover's file name (first gallery asset).
	Image string `json:"image,omitempty"`
	// Created is the decoded creation date (YYYY-MM-DD) from the name code.
	Created string `json:"created,omitempty"`
	// UpdatedAt is the card envelope's compare token.
	UpdatedAt string `json:"updated_at,omitempty"`
}

// defaultImage reports the default gallery file (first asset).
func defaultImage(images []imageasset.Asset) string {
	if len(images) == 0 {
		return ""
	}
	return images[0].File
}
