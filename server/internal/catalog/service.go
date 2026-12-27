// Package catalog owns the per-profile template catalog and cross-entity
// import/export orchestration: one import decision contract for every entity
// kind, atomic transaction application, JSON bundles, and tar.zst archives.
package catalog

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/identity"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/promptbook"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/quickreply"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/universe"
)

// AssetPort is the optional entity-media integration. ExportAssets
// returns files with paths relative to the entity root; ImportAssetsTx
// receives files stripped of the archive entity root and runs inside the
// caller's profile transaction (it must only use the passed tx for SQL).
type AssetPort interface {
	ExportAssets(ctx context.Context, kind, id string) ([]bundle.File, error)
	ImportAssetsTx(ctx context.Context, tx storage.Tx, kind, id string, files []bundle.File) error
}

// TemplateSeedStore records which shipped templates were materialized into the
// profile, and in which version, so deleted shipped cards are never re-added by
// later opens and a newer version can be told from the user's edits.
type TemplateSeedStore interface {
	TemplateSeeded(ctx context.Context, kind, name string) (fingerprint string, seeded bool, err error)
	MarkTemplateSeededTx(ctx context.Context, tx storage.Tx, kind, name, fingerprint string) error
}

// Deps are the managers and configuration a catalog service needs.
type Deps struct {
	DB         *storage.DB
	Universes  *universe.Manager
	Characters *character.Manager
	Lorebooks  *lorebook.Manager
	Promptbook *promptbook.Manager
	// QuickReplies and Providers are optional; their bundle kinds report
	// not_configured without them.
	QuickReplies  *quickreply.Manager
	Providers     *provider.Manager
	Clock         func() time.Time
	DefaultsRoot  string
	Assets        AssetPort
	TemplateSeeds TemplateSeedStore
}

// Service wraps the profile entity managers plus the template catalog.
type Service struct {
	db            *storage.DB
	universes     *universe.Manager
	characters    *character.Manager
	lorebooks     *lorebook.Manager
	promptbook    *promptbook.Manager
	quickReplies  *quickreply.Manager
	providers     *provider.Manager
	clock         func() time.Time
	assets        AssetPort
	chats         ChatPort
	templateSeeds TemplateSeedStore
	templates     []templateItem
}

// New builds the catalog service and strictly validates every present
// template file at startup.
func New(deps Deps) (*Service, error) {
	if deps.DB == nil {
		return nil, fmt.Errorf("catalog: profile database is required")
	}
	if deps.Universes == nil || deps.Characters == nil || deps.Lorebooks == nil || deps.Promptbook == nil {
		return nil, fmt.Errorf("catalog: entity managers are required")
	}
	clock := deps.Clock
	if clock == nil {
		clock = time.Now
	}
	s := &Service{
		db:            deps.DB,
		universes:     deps.Universes,
		characters:    deps.Characters,
		lorebooks:     deps.Lorebooks,
		promptbook:    deps.Promptbook,
		quickReplies:  deps.QuickReplies,
		providers:     deps.Providers,
		clock:         clock,
		assets:        deps.Assets,
		templateSeeds: deps.TemplateSeeds,
	}
	templates, err := loadTemplates(deps.DefaultsRoot, s.universes, s.characters)
	if err != nil {
		return nil, err
	}
	s.templates = templates
	return s, nil
}

func (s *Service) now() time.Time { return s.clock() }

// Result is one import item outcome.
type Result struct {
	Index  int            `json:"index"`
	Action library.Action `json:"action"`
	Name   string         `json:"name"`
	ID     string         `json:"id,omitempty"`
	Error  string         `json:"error,omitempty"`
}

// ImportResult is the shared JSON bundle/archive import response.
type ImportResult struct {
	Tally      library.Tally `json:"tally"`
	Results    []Result      `json:"results"`
	Unresolved []string      `json:"unresolved"`
}

// TemplateItem is one listed shipped template.
type TemplateItem struct {
	Name        string `json:"name"`
	DisplayName string `json:"display_name"`
	Imported    bool   `json:"imported"`
	// Newer: the app ships another version than the one that came into the
	// library. Edited: the library entry differs from what came in.
	Newer  bool `json:"newer,omitempty"`
	Edited bool `json:"edited,omitempty"`
}

// TemplateList is the template catalog list response.
type TemplateList struct {
	Universes  []TemplateItem `json:"universes"`
	Characters []TemplateItem `json:"characters"`
	Warnings   []string       `json:"warnings"`
}

// TemplateImportRequest selects templates to import with a mode.
type TemplateImportRequest struct {
	Universes  []string     `json:"universes"`
	Characters []string     `json:"characters"`
	Mode       library.Mode `json:"mode"`
}

// TemplateImportResult is the template import response.
type TemplateImportResult struct {
	Tally      library.Tally `json:"tally"`
	Unresolved []string      `json:"unresolved"`
	Warnings   []string      `json:"warnings"`
}

// kind constants mirror bundle kinds plus shared usage.
const (
	kindUniverse   = bundle.KindUniverse
	kindCharacter  = bundle.KindCharacter
	kindPromptbook = bundle.KindPromptbook
	kindLorebook   = bundle.KindLorebook
	kindQuickReply = bundle.KindQuickReply
	kindConnection = bundle.KindConnection
)

func validateKind(kind string) error {
	if !bundle.KnownJSONKind(kind) {
		return apperr.Validation("invalid bundle kind", fmt.Sprintf("kind %q must be universe|character|promptbook|lorebook|quick_reply|connection", kind))
	}
	return nil
}

// preparedItem is one validated import candidate across all kinds.
type preparedItem struct {
	kind      string
	index     int
	universe  *universe.PreparedCard
	character *character.PreparedSheet
	prompt    *promptbook.PreparedEntry
	lorebook  *lorebook.PreparedBundleItem
	quick     *preparedQuick
	conn      *provider.PreparedConnection
	assets    []bundle.File
	// template is the shipped template this comes from, if any.
	template *templateItem
	// cameIn is the fingerprint of the version of it the library got before.
	cameIn string
	// plain marks an incoming name with no date code and no created_date: its
	// canonical code is only today's stamp, so matching goes by display name.
	plain bool
	// assetsOnCreate keeps an existing entity's gallery on update/overwrite.
	assetsOnCreate bool
	// reuseIdentical matches a character by content under any date code, so a
	// copy whose namesake was edited since is not copied again.
	reuseIdentical bool
}

type preparedQuick struct {
	quickreply.Input
	// dropped reports a shortcut left off because another entry holds it.
	dropped string
}

// plainName reports whether an incoming name carries no identity date.
func plainName(name, createdDate string) bool {
	return !identity.HasPrefix(strings.TrimSpace(name)) && strings.TrimSpace(createdDate) == ""
}

// importItemError wraps a per-item validation error with its index.
func importItemError(index int, err error) error {
	return apperr.Validation("invalid bundle item", fmt.Sprintf("items[%d]: %s", index, library.ErrorText(err)))
}

func marshalImportItem(v any) (json.RawMessage, error) {
	data, err := json.Marshal(v)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	return json.RawMessage(data), nil
}
