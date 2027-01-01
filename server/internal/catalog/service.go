// Package catalog owns the per-profile template catalog and cross-entity
// import/export orchestration: one import decision contract for every entity
// kind, atomic transaction application, JSON bundles, and zip archives.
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
	"chronicles-decree/server/internal/webfetch"
)

// AssetPort is the optional entity-media integration. ExportAssets
// returns files with paths relative to the entity root; ImportAssetsTx
// receives files stripped of the archive entity root and runs inside the
// caller's profile transaction (it must only use the passed tx for SQL).
type AssetPort interface {
	ExportAssets(ctx context.Context, kind, id string, withMusic bool) ([]bundle.File, error)
	// HasAssetsTx reports whether the entity holds something that an import of
	// files would replace.
	HasAssetsTx(ctx context.Context, tx storage.Tx, kind, id string, files []bundle.File) (bool, error)
	ImportAssetsTx(ctx context.Context, tx storage.Tx, kind, id string, files []bundle.File) error
	// FirstPicture is the picture that leads the gallery the files make.
	FirstPicture(files []bundle.File) (data []byte, mime string, err error)
}

// StarterStore remembers that the user chose what the profile starts with. It
// is implemented by the seed manager, the single writer of that marker.
type StarterStore interface {
	StarterChosen(ctx context.Context) (bool, error)
	MarkStarterChosenTx(ctx context.Context, tx storage.Tx) error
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
	QuickReplies *quickreply.Manager
	Providers    *provider.Manager
	Clock        func() time.Time
	DefaultsRoot string
	Assets       AssetPort
	Starter      StarterStore
	// ReadLink downloads the file behind a link; nil reads public addresses.
	ReadLink func(ctx context.Context, rawURL string, maxBytes int64) ([]byte, error)
}

// Service wraps the profile entity managers plus the template catalog.
type Service struct {
	db           *storage.DB
	universes    *universe.Manager
	characters   *character.Manager
	lorebooks    *lorebook.Manager
	promptbook   *promptbook.Manager
	quickReplies *quickreply.Manager
	providers    *provider.Manager
	clock        func() time.Time
	assets       AssetPort
	chats        ChatPort
	starter      StarterStore
	templates    []templateItem
	readLink     func(ctx context.Context, rawURL string, maxBytes int64) ([]byte, error)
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
		db:           deps.DB,
		universes:    deps.Universes,
		characters:   deps.Characters,
		lorebooks:    deps.Lorebooks,
		promptbook:   deps.Promptbook,
		quickReplies: deps.QuickReplies,
		providers:    deps.Providers,
		clock:        clock,
		assets:       deps.Assets,
		starter:      deps.Starter,
		readLink:     deps.ReadLink,
	}
	if s.readLink == nil {
		s.readLink = webfetch.NewFetcher().File
	}
	templates, err := loadTemplates(deps.DefaultsRoot, s.universes, s.characters, s.lorebooks)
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
	// filled: the text was known, and its empty gallery took the pictures.
	filled bool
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
	// Description: the note of a universe or lorebook, a character's description.
	Description string `json:"description,omitempty"`
	// What a universe brings along in its own card; Lore also counts the
	// entries of a lorebook.
	Scenarios  int `json:"scenarios,omitempty"`
	Characters int `json:"characters,omitempty"`
	Lore       int `json:"lore,omitempty"`
	// Entries are those of a lorebook, with what each is for.
	Entries []TemplateEntry `json:"entries,omitempty"`
	// Persona: a character made to be played by the user.
	Persona bool `json:"persona,omitempty"`
	// Picture: the card brings pictures; the first one has its own route.
	Picture bool `json:"picture,omitempty"`
}

// TemplateEntry is one entry of a shipped lorebook, for people.
type TemplateEntry struct {
	Name string `json:"name"`
	Note string `json:"note,omitempty"`
}

// TemplateList is the template catalog list response.
type TemplateList struct {
	Universes  []TemplateItem `json:"universes"`
	Characters []TemplateItem `json:"characters"`
	Lorebooks  []TemplateItem `json:"lorebooks"`
	Warnings   []string       `json:"warnings"`
	// ChoicePending: the profile is new and nobody chose what it starts with.
	ChoicePending bool `json:"choice_pending"`
}

// TemplateImportRequest selects templates to import with a mode.
type TemplateImportRequest struct {
	Universes  []string     `json:"universes"`
	Characters []string     `json:"characters"`
	Lorebooks  []string     `json:"lorebooks"`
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
	// source is where this comes from.
	source Source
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
