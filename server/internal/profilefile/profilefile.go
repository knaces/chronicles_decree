// Package profilefile writes and reads the file of one profile: its settings,
// connections, library and chats, each part by choice. The file is a .zip whose
// entries are the export files the app makes one at a time, so the owner of
// each kind stays the only one that knows its format.
package profilefile

import (
	"cmp"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/catalog"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/promptbook"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/quickreply"
	"chronicles-decree/server/internal/secrets"
	"chronicles-decree/server/internal/uistate"
	"chronicles-decree/server/internal/universe"
)

// The parts a user chooses from. Pictures are those of the library and of the
// chats that are in the file.
const (
	PartSettings    = "settings"
	PartConnections = "connections"
	PartKeys        = "keys"
	PartLibrary     = "library"
	PartChats       = "chats"
	PartPictures    = "pictures"
	PartMusic       = "music" // the user's own tracks and those of chats
)

var allParts = []string{PartSettings, PartConnections, PartKeys, PartLibrary, PartChats, PartPictures, PartMusic}

// Parts is a checked choice of parts.
type Parts []string

// Has reports whether the choice holds part.
func (p Parts) Has(part string) bool { return slices.Contains(p, part) }

// ParseParts checks a choice of parts.
func ParseParts(in []string) (Parts, error) {
	for _, part := range in {
		if !slices.Contains(allParts, part) {
			return nil, apperr.Validation("unknown part", part)
		}
	}
	p := Parts(in)
	if !p.Has(PartSettings) && !p.Has(PartConnections) && !p.Has(PartLibrary) && !p.Has(PartChats) && !p.Has(PartMusic) {
		return nil, apperr.Validation("Choose at least one of settings, connections, library, chats and music.", "parts")
	}
	if p.Has(PartKeys) && !p.Has(PartConnections) {
		return nil, apperr.Validation("API keys go with the connections that use them.", "parts")
	}
	return p, nil
}

// Deps are the owners of what a profile file holds.
type Deps struct {
	// Dir is where files are written while they are made or read.
	Dir          string
	Clock        func() time.Time
	Catalog      *catalog.Service
	Universes    *universe.Manager
	Characters   *character.Manager
	Lorebooks    *lorebook.Manager
	Promptbook   *promptbook.Manager
	QuickReplies *quickreply.Manager
	Providers    *provider.Manager
	Secrets      *secrets.Manager
	Profile      *config.ProfileConfig
	UIState      *uistate.Manager
	Chat         *chat.Manager
	Media        *media.Manager
}

// Manager makes and reads the files of one profile.
type Manager struct{ deps Deps }

// New builds the manager.
func New(deps Deps) *Manager { return &Manager{deps: deps} }

const (
	fileFormat   = "chronicles-profile"
	fileVersion  = 1
	manifestPath = "profile.json"
	settingsPath = "settings.json"
	keysPath     = "keys.json"
)

// manifest is profile.json: what the file holds, and the names of what its
// settings and chats use.
type manifest struct {
	Format     string  `json:"format"`
	Version    int     `json:"version"`
	ExportedAt string  `json:"exported_at"`
	AppVersion string  `json:"app_version"`
	Parts      Parts   `json:"parts"`
	Entries    []entry `json:"entries"`
}

// entry is one thing of a profile. Without a path the file only mentions it.
type entry struct {
	Kind string `json:"kind"`
	ID   string `json:"id"`
	Name string `json:"name"`
	// Label is the name as the app shows it.
	Label string `json:"label"`
	Path  string `json:"path,omitempty"`
	// Type is the type of a connection.
	Type      string `json:"type,omitempty"`
	Favorite  bool   `json:"favorite,omitempty"`
	CreatedAt int64  `json:"created_at,omitempty"`
	// Entries are the entry keys of a lorebook by their ids.
	Entries map[string]string `json:"entries,omitempty"`
	// Track is what the gallery knows of a track.
	Track *track `json:"track,omitempty"`

	secret string
}

// kindTrack is an entry for one track of the user's own music, a sound file.
const kindTrack = "track"

type track struct {
	Tags  []string     `json:"tags"`
	Made  *media.Made  `json:"made,omitempty"`
	Sound *media.Sound `json:"sound,omitempty"`
}

func (e entry) part() string {
	switch e.Kind {
	case bundle.KindConnection:
		return PartConnections
	case bundle.KindChat:
		return PartChats
	case kindTrack:
		return PartMusic
	}
	return PartLibrary
}

// settingsFile is settings.json.
type settingsFile struct {
	Config map[string]any       `json:"config"`
	UI     []uistate.Preference `json:"ui"`
}

// keyItem is one stored API key in keys.json, readable.
type keyItem struct {
	Name    string `json:"name"`
	Account string `json:"account"`
	Value   string `json:"value"`
}

// inventory lists what the profile has.
func (m *Manager) inventory(ctx context.Context) ([]entry, error) {
	var out []entry
	d := m.deps
	universes, err := d.Universes.List(ctx)
	if err != nil {
		return nil, err
	}
	for _, card := range universes {
		out = append(out, entry{Kind: bundle.KindUniverse, ID: card.ID, Name: card.Name, Label: card.DisplayName})
	}
	characters, err := d.Characters.List(ctx)
	if err != nil {
		return nil, err
	}
	for _, sheet := range characters {
		out = append(out, entry{Kind: bundle.KindCharacter, ID: sheet.ID, Name: sheet.Name, Label: sheet.DisplayName})
	}
	books, err := d.Lorebooks.ListBooks(ctx)
	if err != nil {
		return nil, err
	}
	for _, book := range books {
		e := entry{Kind: bundle.KindLorebook, ID: book.ID, Name: book.Name, Label: book.DisplayName}
		if e.Entries, err = m.bookEntries(ctx, book.ID); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	prompts, err := d.Promptbook.List(ctx)
	if err != nil {
		return nil, err
	}
	for _, prompt := range prompts {
		out = append(out, entry{Kind: bundle.KindPromptbook, ID: prompt.ID, Name: prompt.Name, Label: prompt.DisplayName})
	}
	replies, err := d.QuickReplies.List(ctx)
	if err != nil {
		return nil, err
	}
	for _, reply := range replies {
		out = append(out, entry{Kind: bundle.KindQuickReply, ID: reply.ID, Name: reply.Name, Label: reply.DisplayName})
	}
	for _, kind := range []string{bundle.KindUniverse, bundle.KindCharacter, bundle.KindLorebook, bundle.KindPromptbook} {
		favorites, err := d.Catalog.Favorites(ctx, kind)
		if err != nil {
			return nil, err
		}
		for i := range out {
			if out[i].Kind == kind {
				out[i].Favorite = favorites[out[i].ID]
			}
		}
	}
	apis, err := d.Providers.ListAPIs(ctx)
	if err != nil {
		return nil, err
	}
	connections, err := d.Providers.ListConnections(ctx, "")
	if err != nil {
		return nil, err
	}
	for _, conn := range connections {
		e := entry{Kind: bundle.KindConnection, ID: conn.ID, Name: conn.Name, Label: cmp.Or(conn.Name, conn.Model), Type: conn.Type}
		for _, api := range apis {
			if api.ID == conn.APIID {
				e.secret = api.SecretName
			}
		}
		out = append(out, e)
	}
	chats, err := d.Chat.List(ctx)
	if err != nil {
		return nil, err
	}
	for _, c := range chats {
		out = append(out, entry{Kind: bundle.KindChat, ID: c.ID, Name: c.Name, Label: c.Name, CreatedAt: c.CreatedAt})
	}
	tracks, err := d.Media.Tracks(ctx, media.KindProfile, media.OwnMusicID)
	if err != nil {
		return nil, err
	}
	for _, t := range tracks {
		out = append(out, entry{Kind: kindTrack, ID: t.ID, Name: t.Note, Label: cmp.Or(t.Note, t.ShortID),
			Track: &track{Tags: t.Tags, Made: t.Made, Sound: t.Sound}})
	}
	return out, nil
}

func (m *Manager) bookEntries(ctx context.Context, bookID string) (map[string]string, error) {
	records, err := m.deps.Lorebooks.ListEntries(ctx, bookID)
	if err != nil {
		return nil, err
	}
	out := make(map[string]string, len(records))
	for _, record := range records {
		out[record.ID] = record.Key
	}
	return out, nil
}

// idPattern finds the JSON strings that are an id, or a kind and an id. The
// first alternative steps over escapes, so a quote inside a text never starts a
// match.
var idPattern = regexp.MustCompile(`\\.|"(?:[a-z_]+:)?[A-Za-z0-9-]{8,64}"`)

// replaceIDs puts id(found) in place of every id in raw JSON.
func replaceIDs(raw []byte, id func(string) string) []byte {
	return idPattern.ReplaceAllFunc(raw, func(match []byte) []byte {
		if match[0] == '\\' {
			return match
		}
		text := string(match[1 : len(match)-1])
		prefix := text[:strings.LastIndex(text, ":")+1]
		found := text[len(prefix):]
		if next := id(found); next != found {
			return []byte(`"` + prefix + next + `"`)
		}
		return match
	})
}

// tempPattern ends in .tmp, which a backup of the server leaves out.
const tempPattern = "profile-file-*.tmp"

// CreateTemp opens a new file for a profile file that is made or uploaded and
// clears those that a stop of the server left behind.
func (m *Manager) CreateTemp() (*os.File, error) {
	old, _ := filepath.Glob(filepath.Join(m.deps.Dir, tempPattern))
	for _, path := range old {
		if info, err := os.Stat(path); err == nil && m.deps.Clock().Sub(info.ModTime()) > 24*time.Hour {
			_ = os.Remove(path)
		}
	}
	f, err := os.CreateTemp(m.deps.Dir, tempPattern)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	return f, nil
}

func marshal(v any) ([]byte, error) {
	raw, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return nil, apperr.Internal(err)
	}
	return raw, nil
}
