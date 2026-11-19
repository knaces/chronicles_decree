package httpapi

import (
	"errors"
	"net/http"

	"chronicles-decree/server/src/imageasset"
	"chronicles-decree/server/src/universe"
)

// listUniverses returns the loaded universe templates (name + note +
// metadata + counts); full cards on the detail route.
func (h *handlers) listUniverses(w http.ResponseWriter, r *http.Request) {
	cards := h.deps.Universes.List()
	out := make([]universeSummary, 0, len(cards))
	for _, u := range cards {
		out = append(out, universeSummary{
			Name: u.Name, Note: u.Note, CreatedBy: u.CreatedBy,
			Version: u.Version, Tags: u.Tags,
			InstructionSets: len(u.Instructions), Scenarios: len(u.Scenarios),
			Source: h.deps.Universes.Source(u.Name),
			Image:  defaultImage(u.Images),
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

// putUniverse creates or overwrites a universe template folder.
func (h *handlers) putUniverse(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if name == "" {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "universe name is required"})
		return
	}
	var card universe.Universe
	if !decodeBody(w, r, &card) {
		return
	}
	card.Name = name
	overwrite := r.URL.Query().Get("overwrite") == "true"
	saved, err := h.deps.Universes.Save(card, overwrite)
	if err != nil {
		if errors.Is(err, universe.ErrExists) {
			writeJSON(w, http.StatusConflict, errorBody{Error: err.Error()})
			return
		}
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, saved)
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
	if !decodeBody(w, r, &req) {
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
}

// defaultImage reports the default gallery file (first asset).
func defaultImage(images []imageasset.Asset) string {
	if len(images) == 0 {
		return ""
	}
	return images[0].File
}
