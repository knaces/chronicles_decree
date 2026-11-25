package httpapi

import (
	"context"
	"fmt"
	"net/http"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/library"
	"chronicles-decree/server/src/user"
)

// defaultsCatalog is the starter/reload picker's available shipped content.
// `starter` mirrors the shipped app.starter policy (which rows the first-load
// picker preselects); it is not profile state.
type defaultsCatalog struct {
	Universes  []catalogUniverse  `json:"universes"`
	Characters []catalogCharacter `json:"characters"`
	Warnings   []string           `json:"warnings,omitempty"`
}

type catalogUniverse struct {
	Name        string `json:"name"`
	DisplayName string `json:"display_name"`
	Imported    bool   `json:"imported"`
	Starter     bool   `json:"starter"`
}

type catalogCharacter struct {
	Key      string `json:"key"`
	Name     string `json:"name"`
	Imported bool   `json:"imported"`
	Starter  bool   `json:"starter"`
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
	starter := h.deps.Defaults.App.Starter
	out := defaultsCatalog{}
	if h.deps.Universes != nil {
		universes, warnings, err := h.deps.Universes.TemplateUniverses()
		if handleErr(w, err) {
			return
		}
		for _, item := range universes {
			out.Universes = append(out.Universes, catalogUniverse{
				Name:        item.Name,
				DisplayName: item.DisplayName,
				Imported:    item.Imported,
				Starter:     starter.Includes(true, item.Name, item.DisplayName),
			})
		}
		out.Warnings = append(out.Warnings, warnings...)
	}
	if h.deps.Characters != nil {
		chars, warnings, err := h.deps.Characters.TemplateCatalog(r.Context())
		if handleErr(w, err) {
			return
		}
		for _, item := range chars {
			out.Characters = append(out.Characters, catalogCharacter{
				Key:      item.Key,
				Name:     item.Name,
				Imported: item.Imported,
				Starter:  starter.Includes(false, item.Key, item.Name),
			})
		}
		out.Warnings = append(out.Warnings, warnings...)
	}
	if out.Universes == nil {
		out.Universes = []catalogUniverse{}
	}
	if out.Characters == nil {
		out.Characters = []catalogCharacter{}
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
			universes, warnings, err := h.deps.Universes.TemplateUniverses()
			if err != nil {
				return nil, err
			}
			out.Warnings = append(out.Warnings, warnings...)
			all := containsName(req.Universes, "*")
			selected := map[string]bool{}
			for _, name := range req.Universes {
				selected[strings.TrimSpace(name)] = true
			}
			for _, template := range universes {
				if !all && !selected[template.Name] {
					continue
				}
				_, action, err := h.deps.Universes.InstallTemplate(template.Name, mode)
				if err != nil {
					out.Warnings = append(out.Warnings, "universe "+template.Name+": "+err.Error())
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
		if err := markDefaultsImported(ctx, h.deps.Users); err != nil {
			return nil, err
		}
		return out, nil
	})
}

// markDefaultsImported records that the starter/reload picker has run so the
// first-load prompt does not reappear after a deliberate empty or partial
// selection.
func markDefaultsImported(ctx context.Context, users *user.Manager) error {
	if users == nil {
		return nil
	}
	p, err := users.Get(ctx)
	if err != nil {
		return err
	}
	if p.Config == nil {
		p.Config = map[string]any{}
	}
	p.Config["defaults_imported"] = true
	if strings.TrimSpace(p.Name) == "" {
		p.Name = "User"
	}
	_, err = users.Update(ctx, p)
	return err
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
