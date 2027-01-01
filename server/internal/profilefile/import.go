package profilefile

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/catalog"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/chatgpt"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/uistate"
)

const (
	maxManifestBytes = 64 << 20
	maxEntryBytes    = 1<<30 + 64<<20
)

// ProfilePartCount is one part of a file and how many entries it has; settings and
// pictures have no count.
type ProfilePartCount struct {
	Part  string `json:"part"`
	Count int    `json:"count"`
}

// ProfileFilePreview says what a file holds.
type ProfileFilePreview struct {
	ExportedAt string             `json:"exported_at"`
	AppVersion string             `json:"app_version"`
	Parts      []ProfilePartCount `json:"parts"`
}

// ProfileImportFailure is one entry that did not come in.
type ProfileImportFailure struct {
	Part  string `json:"part"`
	Name  string `json:"name"`
	Error string `json:"error"`
}

// ProfilePartResult is what happened to the entries of one part.
type ProfilePartResult struct {
	Part  string        `json:"part"`
	Tally library.Tally `json:"tally"`
}

// ProfileImportResult is the outcome of an import.
type ProfileImportResult struct {
	Parts    []ProfilePartResult    `json:"parts"`
	Failures []ProfileImportFailure `json:"failures"`
	// Unresolved names what the imported entries use and this profile lacks.
	Unresolved []string `json:"unresolved"`
}

type openFile struct {
	zip  *zip.ReadCloser
	info manifest
}

func openProfile(path string) (*openFile, error) {
	invalid := func(detail string) error {
		return apperr.Validation("This is not a profile file, or it is incomplete.", detail)
	}
	zr, err := zip.OpenReader(path)
	if err != nil {
		return nil, invalid(err.Error())
	}
	f := &openFile{zip: zr}
	raw, err := f.read(manifestPath, maxManifestBytes)
	if err == nil {
		err = json.Unmarshal(raw, &f.info)
	}
	if err != nil || f.info.Format != fileFormat {
		_ = zr.Close()
		return nil, invalid(manifestPath)
	}
	if f.info.Version != fileVersion {
		_ = zr.Close()
		return nil, apperr.Validation("This profile file was made by another version of the app.", fmt.Sprintf("version %d", f.info.Version))
	}
	return f, nil
}

func (f *openFile) read(path string, limit int64) ([]byte, error) {
	at := slices.IndexFunc(f.zip.File, func(file *zip.File) bool { return file.Name == path })
	if at < 0 {
		return nil, apperr.Validation("the file does not hold this entry", path)
	}
	r, err := f.zip.File[at].Open()
	if err != nil {
		return nil, apperr.Validation("the entry cannot be read", err.Error())
	}
	defer r.Close()
	raw, err := io.ReadAll(io.LimitReader(r, limit+1))
	if err != nil {
		return nil, apperr.Validation("the entry is damaged", err.Error())
	}
	if int64(len(raw)) > limit {
		return nil, apperr.Validation("the entry is too large", path)
	}
	return raw, nil
}

func (f *openFile) keys() ([]keyItem, error) {
	raw, err := f.read(keysPath, maxManifestBytes)
	if err != nil {
		return nil, err
	}
	var items []keyItem
	if err := json.Unmarshal(raw, &items); err != nil {
		return nil, apperr.Validation("the entry is damaged", keysPath)
	}
	return items, nil
}

// Preview reads what the file at path holds.
func (m *Manager) Preview(path string) (ProfileFilePreview, error) {
	f, err := openProfile(path)
	if err != nil {
		return ProfileFilePreview{}, err
	}
	defer f.zip.Close()
	out := ProfileFilePreview{ExportedAt: f.info.ExportedAt, AppVersion: f.info.AppVersion, Parts: []ProfilePartCount{}}
	for _, part := range allParts {
		if !f.info.Parts.Has(part) {
			continue
		}
		count := ProfilePartCount{Part: part}
		if part == PartKeys {
			items, err := f.keys()
			if err != nil {
				return ProfileFilePreview{}, err
			}
			count.Count = len(items)
		}
		for _, e := range f.info.Entries {
			if e.Path != "" && e.part() == part {
				count.Count++
			}
		}
		out.Parts = append(out.Parts, count)
	}
	return out, nil
}

// Import brings the chosen parts of the file at path into the profile. Every
// entry comes in whole or not at all, and one that fails does not stop the
// others. The settings replace those here; mode says what happens to an entry
// that is here already.
func (m *Manager) Import(ctx context.Context, path string, parts Parts, mode library.Mode) (ProfileImportResult, error) {
	mode, err := library.ParseMode(string(mode))
	if err != nil {
		return ProfileImportResult{}, err
	}
	f, err := openProfile(path)
	if err != nil {
		return ProfileImportResult{}, err
	}
	defer f.zip.Close()
	here, err := m.inventory(ctx)
	if err != nil {
		return ProfileImportResult{}, err
	}
	im := importer{m: m, file: f, parts: parts, mode: mode, here: here,
		mentioned: map[string]entry{}, resolved: map[string]string{}, keys: map[string]string{}, renamed: map[string]string{},
		out: ProfileImportResult{Parts: []ProfilePartResult{}, Failures: []ProfileImportFailure{}, Unresolved: []string{}}}
	for _, e := range f.info.Entries {
		im.mentioned[e.ID] = e
		for id := range e.Entries {
			im.mentioned[id] = e
		}
	}
	if im.takes(PartKeys) {
		im.importKeys(ctx)
	}
	// The settings name entries of the other parts, and chats those of the
	// library and the connections.
	for _, part := range []string{PartConnections, PartLibrary, PartChats, PartMusic} {
		if !im.takes(part) {
			continue
		}
		tally := library.Tally{}
		for _, e := range f.info.Entries {
			if e.Path == "" || e.part() != part {
				continue
			}
			if err := ctx.Err(); err != nil {
				return ProfileImportResult{}, err
			}
			action, id, err := im.entry(ctx, e)
			if err != nil {
				im.fail(part, e.Label, err)
				continue
			}
			im.resolved[e.ID] = id
			tally.Add(action)
			if e.Favorite && action != library.ActionSkipped {
				if err := m.deps.Catalog.SetFavorite(ctx, e.Kind, id, true); err != nil {
					im.fail(part, e.Label, err)
				}
			}
		}
		im.out.Parts = append(im.out.Parts, ProfilePartResult{Part: part, Tally: tally})
	}
	if im.takes(PartSettings) {
		if err := im.settings(ctx); err != nil {
			im.fail(PartSettings, "", err)
		} else {
			im.out.Parts = append(im.out.Parts, ProfilePartResult{Part: PartSettings, Tally: library.Tally{Overwritten: 1}})
		}
	}
	return im.out, nil
}

type importer struct {
	m     *Manager
	file  *openFile
	parts Parts
	mode  library.Mode
	// here is what the profile had before the import.
	here []entry
	// mentioned are the entries of the file by id, a lorebook also by the ids of
	// its entries. resolved are the ids here by those in the file.
	mentioned map[string]entry
	resolved  map[string]string
	// keys are the stored keys known to hold the value in the file; renamed are
	// those stored under another name.
	keys    map[string]string
	renamed map[string]string
	out     ProfileImportResult
}

func (im *importer) takes(part string) bool {
	return im.parts.Has(part) && im.file.info.Parts.Has(part)
}

func (im *importer) fail(part, name string, err error) {
	im.out.Failures = append(im.out.Failures, ProfileImportFailure{Part: part, Name: name, Error: library.ErrorText(err)})
}

func (im *importer) missing(text string) {
	if !slices.Contains(im.out.Unresolved, text) {
		im.out.Unresolved = append(im.out.Unresolved, text)
	}
}

// importKeys stores the API keys. A key that is here with another value follows
// the mode.
func (im *importer) importKeys(ctx context.Context) {
	tally := library.Tally{}
	items, err := im.file.keys()
	if err != nil {
		im.fail(PartKeys, "", err)
		return
	}
	for _, item := range items {
		action, err := im.importKey(ctx, item)
		if err != nil {
			im.fail(PartKeys, item.Name, err)
			continue
		}
		tally.Add(action)
	}
	im.out.Parts = append(im.out.Parts, ProfilePartResult{Part: PartKeys, Tally: tally})
}

func (im *importer) importKey(ctx context.Context, item keyItem) (library.Action, error) {
	secrets := im.m.deps.Secrets
	if chatgpt.IsSecret(item.Name) {
		return "", apperr.Validation("a sign-in is not taken from a file", item.Name)
	}
	exists := func(name string) bool {
		_, err := secrets.Get(ctx, name)
		return err == nil
	}
	name, action := item.Name, library.ActionAdded
	value, _, err := secrets.Decrypt(ctx, name)
	switch {
	case err == nil && value == item.Value:
		im.keys[name] = name
		return library.ActionDuplicate, nil
	case !exists(name):
	case im.mode == library.ModeOverwrite:
		action = library.ActionOverwritten
	case im.mode == library.ModeCopy:
		name, action = library.Unique(name, exists), library.ActionRenamed
		im.renamed[item.Name] = name
	default:
		return library.ActionSkipped, nil
	}
	if _, err := secrets.Set(ctx, name, item.Value, item.Account); err != nil {
		return "", err
	}
	im.keys[name] = name
	return action, nil
}

func (im *importer) entry(ctx context.Context, e entry) (library.Action, string, error) {
	raw, err := im.file.read(e.Path, maxEntryBytes)
	if err != nil {
		return "", "", err
	}
	var res catalog.ImportResult
	switch e.Kind {
	case bundle.KindChat:
		return im.chat(ctx, e, raw)
	case kindTrack:
		return im.track(ctx, e, raw)
	case bundle.KindUniverse, bundle.KindCharacter:
		res, err = im.m.deps.Catalog.ImportArchiveWith(ctx, raw, catalog.ArchiveImport{
			Mode: im.mode, Whole: true, NoPictures: !im.takes(PartPictures),
		})
	default:
		var in bundle.JSONBundle
		if in, err = bundle.DecodeJSON(raw, e.Kind); err != nil {
			return "", "", err
		}
		if e.Kind == bundle.KindConnection {
			res, err = im.connection(ctx, in)
		} else {
			res, err = im.m.deps.Catalog.ImportBundle(ctx, in, im.mode, catalog.Source{})
		}
	}
	if err != nil {
		return "", "", err
	}
	if len(res.Results) != 1 {
		return "", "", apperr.Validation("the entry must hold one item", e.Path)
	}
	for _, text := range res.Unresolved {
		im.missing(text)
	}
	return res.Results[0].Action, res.Results[0].ID, nil
}

// track adds a track of the user's own. One that is here already, by id or by
// name and bytes, stays as it is.
func (im *importer) track(ctx context.Context, e entry, raw []byte) (library.Action, string, error) {
	own := im.m.deps.Media
	for _, here := range im.here {
		if here.Kind != kindTrack || (here.ID != e.ID && here.Name != e.Name) {
			continue
		}
		if here.ID != e.ID {
			file, _, err := own.OpenAsset(ctx, media.KindProfile, media.OwnMusicID, here.ID)
			if err != nil {
				return "", "", err
			}
			stored, err := io.ReadAll(file)
			file.Close()
			if err != nil {
				return "", "", err
			}
			if !bytes.Equal(stored, raw) {
				continue
			}
		}
		return library.ActionDuplicate, here.ID, nil
	}
	from := media.Asset{Note: e.Name}
	if e.Track != nil {
		from.Tags, from.Made, from.Sound = e.Track.Tags, e.Track.Made, e.Track.Sound
	}
	added, err := own.KeepTrack(ctx, raw, from)
	return library.ActionAdded, added.ID, err
}

func (im *importer) connection(ctx context.Context, in bundle.JSONBundle) (catalog.ImportResult, error) {
	var conn provider.PortableConnection
	if err := library.DecodeStrictJSON(in.Items[0], &conn); err != nil {
		return catalog.ImportResult{}, err
	}
	if name, ok := im.renamed[conn.API.SecretName]; ok {
		conn.API.SecretName = name
	}
	_, own := im.keys[conn.API.SecretName]
	return im.m.deps.Catalog.ImportConnection(ctx, conn, im.mode, own)
}

var errSameChat = errors.New("profilefile: the chat is here with the same messages")

// chat imports a chat. A chat is the same one when its id is, or the time it was
// made and its name, since a chat gets a new id with every import.
func (im *importer) chat(ctx context.Context, e entry, raw []byte) (library.Action, string, error) {
	at := slices.IndexFunc(im.here, func(h entry) bool { return h.Kind == e.Kind && h.ID == e.ID })
	if at < 0 {
		at = slices.IndexFunc(im.here, func(h entry) bool {
			return h.Kind == e.Kind && h.CreatedAt == e.CreatedAt && h.Name == e.Name
		})
	}
	opts := catalog.ChatImport{KeepDates: true, KeepConnections: true,
		NoPictures: !im.takes(PartPictures), NoMusic: !im.takes(PartMusic)}
	action, existing := library.ActionAdded, ""
	if at >= 0 {
		existing = im.here[at].ID
		im.here = slices.Delete(im.here, at, at+1)
		switch im.mode {
		case library.ModeSkip:
			return library.ActionSkipped, existing, nil
		case library.ModeOverwrite:
			action, opts.Overwrites = library.ActionOverwritten, existing
		case library.ModeCopy:
			action = library.ActionRenamed
			chats, err := im.m.deps.Chat.List(ctx)
			if err != nil {
				return "", "", err
			}
			opts.KeepDates = false
			opts.Name = library.Unique(e.Name, func(name string) bool {
				return slices.ContainsFunc(chats, func(c chat.Chat) bool { return c.Name == name })
			})
		}
	}
	res, err := im.m.deps.Catalog.ImportArchiveWith(ctx, raw, catalog.ArchiveImport{
		Whole: true, Chat: opts,
		Rewrite: func(entity []byte) ([]byte, error) {
			if action == library.ActionRenamed {
				same, err := im.sameMessages(ctx, existing, entity)
				if err != nil {
					return nil, err
				}
				if same {
					return nil, errSameChat
				}
			}
			return im.rewrite(entity), nil
		},
	})
	if errors.Is(err, errSameChat) {
		return library.ActionDuplicate, existing, nil
	}
	if err != nil {
		return "", "", err
	}
	id := res.Results[0].ID
	if action == library.ActionOverwritten {
		if err := im.deleteChat(ctx, existing); err != nil {
			return "", "", errors.Join(err, im.deleteChat(context.WithoutCancel(ctx), id))
		}
	}
	for _, text := range res.Unresolved {
		for fileID, m := range im.mentioned {
			text = strings.ReplaceAll(text, `"`+fileID+`"`, `"`+m.Label+`"`)
		}
		im.missing(fmt.Sprintf("%s (chat %q)", text, e.Label))
	}
	return action, id, nil
}

func (im *importer) deleteChat(ctx context.Context, id string) error {
	c, err := im.m.deps.Chat.Get(ctx, id)
	if err != nil {
		return err
	}
	return im.m.deps.Chat.Delete(ctx, id, c.Revision)
}

// sameMessages compares the messages of a chat here with those of a chat file.
func (im *importer) sameMessages(ctx context.Context, chatID string, entity []byte) (bool, error) {
	var in chat.Transcript
	if err := json.Unmarshal(entity, &in); err != nil {
		return false, apperr.Validation("the entry is damaged", err.Error())
	}
	have, err := im.m.deps.Chat.Export(ctx, chatID, true, nil)
	if err != nil {
		return false, err
	}
	return slices.EqualFunc(have.Rows, in.Rows, func(a, b chat.TranscriptRow) bool {
		return a.Role == b.Role && a.Text == b.Text && slices.Equal(a.Variants, b.Variants)
	}), nil
}

// resolve returns the id here for an id of the file: what the import made of
// it, else the entry with the same id, else the one with the same name.
func (im *importer) resolve(ctx context.Context, id string) (string, bool) {
	if found, ok := im.resolved[id]; ok {
		return found, found != ""
	}
	e := im.mentioned[id]
	found := ""
	if e.ID != id { // an entry of a lorebook
		if book, ok := im.resolve(ctx, e.ID); ok {
			entries, err := im.m.bookEntries(ctx, book)
			if err == nil {
				for entryID, key := range entries {
					if entryID == id || key == e.Entries[id] && found == "" {
						found = entryID
					}
				}
			}
		}
	} else {
		for _, same := range []func(h entry) bool{
			func(h entry) bool { return h.ID == id },
			func(h entry) bool { return h.Name == e.Name },
			func(h entry) bool { return h.Label == e.Label },
		} {
			at := slices.IndexFunc(im.here, func(h entry) bool { return h.Kind == e.Kind && h.Type == e.Type && same(h) })
			if at >= 0 && (e.Kind != bundle.KindChat || im.here[at].ID == id) {
				found = im.here[at].ID
				break
			}
		}
	}
	im.resolved[id] = found
	return found, found != ""
}

// rewrite puts the ids here in place of those of the file. An id that nothing
// here answers to stays, for the owner to drop.
func (im *importer) rewrite(raw []byte) []byte {
	return replaceIDs(raw, func(id string) string {
		e, ok := im.mentioned[id]
		if !ok {
			return id
		}
		if found, ok := im.resolve(context.Background(), id); ok {
			return found
		}
		if e.Kind == bundle.KindConnection {
			im.missing(fmt.Sprintf("connection %q", e.Label))
		}
		return id
	})
}

// settings replaces the settings here with those of the file. A setting that
// names something this profile lacks stays as it is here.
func (im *importer) settings(ctx context.Context) error {
	raw, err := im.file.read(settingsPath, maxManifestBytes)
	if err != nil {
		return err
	}
	var in settingsFile
	if err := library.DecodeStrictJSON(im.rewrite(raw), &in); err != nil {
		return err
	}
	now, err := im.m.deps.Profile.Get(ctx)
	if err != nil {
		return err
	}
	fitted, _ := im.fit(in.Config, now.Values).(map[string]any)
	if fitted == nil {
		fitted = map[string]any{}
	}
	// These two are set together or not at all.
	pair := []string{"party.role.response_connection_id", "party.role.generation_connection_id"}
	set := 0
	for _, key := range pair {
		if id, _ := config.GetPath(fitted, key); id != nil && id != "" {
			set++
		}
	}
	if set == 1 {
		fitted = config.ApplyClear(fitted, pair)
	}
	// Whoever made the file does not decide what loads here.
	if own, ok := config.GetPath(now.Values, chat.SettingInternetPictures); ok {
		if fitted, err = config.SetPath(fitted, chat.SettingInternetPictures, own); err != nil {
			return err
		}
	}
	if err := im.m.deps.Profile.Replace(ctx, fitted); err != nil {
		return err
	}
	have, err := im.m.deps.UIState.Preferences(ctx)
	if err != nil {
		return err
	}
	for _, row := range in.UI {
		if !strings.HasSuffix(row.Namespace, ".prefs") {
			return apperr.Validation("not a preference", row.Namespace)
		}
		var value, current any
		if err := json.Unmarshal(row.Value, &value); err != nil {
			return apperr.Validation("the entry is damaged", row.Key)
		}
		at := slices.IndexFunc(have, func(p uistate.Preference) bool {
			return p.UI == row.UI && p.Namespace == row.Namespace && p.Key == row.Key
		})
		if at >= 0 {
			_ = json.Unmarshal(have[at].Value, &current)
		}
		next := im.fit(value, current)
		if next == nil && value != nil {
			continue
		}
		data, err := json.Marshal(next)
		if err != nil {
			return apperr.Internal(err)
		}
		put := json.RawMessage(data)
		if _, err := im.m.deps.UIState.Put(ctx, row.UI, row.Namespace, row.Key, uistate.PutRequest{
			Scope: uistate.DefaultScope, SchemaVersion: row.SchemaVersion, Overwrite: true, Value: &put,
		}); err != nil {
			return err
		}
	}
	return nil
}

// fit returns value without the ids nothing here answers to: the present value
// takes their place, and in a list they are left out.
func (im *importer) fit(value, current any) any {
	switch v := value.(type) {
	case string:
		if im.lacks(v) {
			return current
		}
	case []any:
		return slices.DeleteFunc(v, func(item any) bool {
			id, ok := item.(string)
			return ok && im.lacks(id)
		})
	case map[string]any:
		have, _ := current.(map[string]any)
		for key, item := range v {
			if next := im.fit(item, have[key]); next != nil || item == nil {
				v[key] = next
			} else {
				delete(v, key)
			}
		}
	}
	return value
}

func (im *importer) lacks(id string) bool {
	e, ok := im.mentioned[id]
	if !ok {
		return false
	}
	if found := im.resolved[id]; found != "" {
		return false
	}
	if e.Kind != bundle.KindChat {
		im.missing(fmt.Sprintf("%s %q (settings)", strings.ReplaceAll(e.Kind, "_", " "), e.Label))
	}
	return true
}
