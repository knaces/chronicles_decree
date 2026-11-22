package httpapi

import (
	"context"
	"fmt"
	"net/http"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/library"
)

// defaultsCatalog is the starter/reload picker's available shipped content.
type defaultsCatalog struct {
	Universes  []defaultsUniverseInfo   `json:"universes"`
	Characters []character.TemplateInfo `json:"characters"`
	Warnings   []string                 `json:"warnings,omitempty"`
}

type defaultsUniverseInfo struct {
	Name        string `json:"name"`
	DisplayName string `json:"display_name"`
	Imported    bool   `json:"imported"`
}

// defaultsImportRequest selects the shipped content to install. "*" selects
// every available entry; empty selects none. Mode is skip|overwrite (copy is
// universe-only and rejected for characters).
type defaultsImportRequest struct {
	Universes  []string `json:"universes"`
	Characters []string `json:"characters"`
	Mode       string   `json:"mode"`
}

type defaultsImportUniverses struct {
	Added       int `json:"added"`
	Updated     int `json:"updated"`
	Overwritten int `json:"overwritten"`
	Renamed     int `json:"renamed"`
	Skipped     int `json:"skipped"`
	Duplicate   int `json:"duplicate"`
}

type defaultsImportResult struct {
	Universes  defaultsImportUniverses  `json:"universes"`
	Characters character.TemplateReport `json:"characters"`
	Warnings   []string                 `json:"warnings,omitempty"`
}

// getDefaultsCatalog lists the shipped universes and characters with their
// current imported state. It scans the shipped character files; universes are
// already loaded as the template set.
func (h *handlers) getDefaultsCatalog(w http.ResponseWriter, r *http.Request) {
	out := defaultsCatalog{}
	if h.deps.Universes != nil {
		names := h.deps.Universes.Names()
		private := map[string]bool{}
		for _, name := range names {
			if h.deps.Universes.Source(name) == "user" {
				private[identity.DisplayName(name)] = true
			}
		}
		for _, name := range names {
			if h.deps.Universes.Source(name) != "template" {
				continue
			}
			display := identity.DisplayName(name)
			out.Universes = append(out.Universes, defaultsUniverseInfo{
				Name: name, DisplayName: display, Imported: private[display],
			})
		}
	}
	if h.deps.Characters != nil {
		chars, warnings, err := h.deps.Characters.TemplateCatalog(r.Context())
		if handleErr(w, err) {
			return
		}
		out.Characters = chars
		out.Warnings = append(out.Warnings, warnings...)
	}
	if out.Universes == nil {
		out.Universes = []defaultsUniverseInfo{}
	}
	if out.Characters == nil {
		out.Characters = []character.TemplateInfo{}
	}
	writeJSON(w, http.StatusOK, out)
}

// importDefaults installs the selected shipped universes/characters. The
// first-load picker and the later reload action share this route.
func (h *handlers) importDefaults(w http.ResponseWriter, r *http.Request) {
	route(w, r, http.StatusOK, func(ctx context.Context, req defaultsImportRequest) (any, error) {
		mode, err := library.ParseMode(req.Mode)
		if err != nil {
			return nil, err
		}
		if mode == library.ModeCopy && len(req.Characters) > 0 {
			return nil, fmt.Errorf("%w: character defaults cannot use copy mode", apperr.ErrValidation)
		}
		out := defaultsImportResult{}
		if h.deps.Universes != nil {
			names := h.deps.Universes.Names()
			all := containsName(req.Universes, "*")
			selected := map[string]bool{}
			for _, name := range req.Universes {
				selected[strings.TrimSpace(name)] = true
			}
			for _, name := range names {
				if h.deps.Universes.Source(name) != "template" {
					continue
				}
				if !all && !selected[name] {
					continue
				}
				folder, ok := h.deps.Universes.ExportFolder(name)
				if !ok {
					out.Warnings = append(out.Warnings, "universe template missing: "+name)
					continue
				}
				_, action, err := h.deps.Universes.Import(folder, mode)
				if err != nil {
					out.Warnings = append(out.Warnings, "universe "+name+": "+err.Error())
					continue
				}
				out.Universes.add(action)
			}
		}
		if h.deps.Characters != nil && len(req.Characters) > 0 {
			report, err := h.deps.Characters.ImportTemplatesSelected(
				ctx, req.Characters, mode != library.ModeSkip)
			if err != nil {
				return nil, err
			}
			out.Characters = report
		}
		return out, nil
	})
}

func (t *defaultsImportUniverses) add(action library.Action) {
	switch action {
	case library.ActionAdded:
		t.Added++
	case library.ActionUpdated:
		t.Updated++
	case library.ActionOverwritten:
		t.Overwritten++
	case library.ActionRenamed:
		t.Renamed++
	case library.ActionSkipped:
		t.Skipped++
	case library.ActionDuplicate:
		t.Duplicate++
	}
}

func containsName(names []string, want string) bool {
	for _, name := range names {
		if strings.TrimSpace(name) == want {
			return true
		}
	}
	return false
}
