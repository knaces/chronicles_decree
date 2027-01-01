package profilefile

import (
	"archive/zip"
	"context"
	"errors"
	"fmt"
	"io"
	"path"
	"slices"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/catalog"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/chatgpt"
	"chronicles-decree/server/internal/media"
)

// FileName is the name a new file downloads as.
func (m *Manager) FileName() string {
	return "chronicles_profile_" + m.deps.Clock().Format("2006-01-02") + ".zip"
}

// LeftOut is a chat that is not in the file because it cannot be read.
type LeftOut struct {
	Name string `json:"name"`
	// Reason is older, newer, damaged or missing.
	Reason string `json:"reason"`
}

// Export writes the chosen parts to w, one entry at a time, and returns the
// chats it had to leave out.
func (m *Manager) Export(ctx context.Context, w io.Writer, parts Parts, appVersion string) ([]LeftOut, error) {
	all, err := m.inventory(ctx)
	if err != nil {
		return nil, err
	}
	var leftOut []LeftOut
	x := exporter{m: m, zip: zip.NewWriter(w), owner: map[string]int{}, used: make([]bool, len(all))}
	for i, e := range all {
		x.owner[e.ID] = i
		for id := range e.Entries {
			x.owner[id] = i
		}
	}
	var keys []string
	for i := range all {
		e := &all[i]
		if !parts.Has(e.part()) {
			continue
		}
		err := x.entry(ctx, e, i, parts)
		if reason := chat.SkipReason(e.ID, err); e.Kind == bundle.KindChat && reason != "" {
			if _, gone := m.deps.Chat.Get(ctx, e.ID); !apperr.Is(gone, apperr.CodeNotFound) { // else deleted meanwhile
				leftOut = append(leftOut, LeftOut{Name: e.Label, Reason: reason})
			}
			continue
		}
		if apperr.Is(err, apperr.CodeNotFound) { // deleted meanwhile
			continue
		}
		if err != nil {
			return nil, fmt.Errorf("%s %q: %w", e.Kind, e.Label, err)
		}
		if e.secret != "" && !chatgpt.IsSecret(e.secret) && !slices.Contains(keys, e.secret) {
			keys = append(keys, e.secret)
		}
	}
	if parts.Has(PartSettings) {
		if err := x.settings(ctx); err != nil {
			return nil, err
		}
	}
	if parts.Has(PartKeys) {
		if err := x.keys(ctx, keys); err != nil {
			return nil, err
		}
	}
	out := manifest{Format: fileFormat, Version: fileVersion, ExportedAt: m.deps.Clock().UTC().Format(time.RFC3339),
		AppVersion: appVersion, Parts: parts, Entries: []entry{}}
	for i, e := range all {
		if e.Path != "" || x.used[i] {
			out.Entries = append(out.Entries, e)
		}
	}
	raw, err := marshal(out)
	if err != nil {
		return nil, err
	}
	return leftOut, errors.Join(x.write(manifestPath, raw, zip.Deflate), x.zip.Close())
}

type exporter struct {
	m   *Manager
	zip *zip.Writer
	// owner is the entry an id belongs to; used are the entries that settings
	// or chats in the file name.
	owner map[string]int
	used  []bool
}

func (x *exporter) write(path string, data []byte, method uint16) error {
	w, err := x.zip.CreateHeader(&zip.FileHeader{Name: path, Method: method, Modified: x.m.deps.Clock()})
	if err == nil {
		_, err = w.Write(data)
	}
	if err != nil {
		return apperr.Internal(err)
	}
	return nil
}

func (x *exporter) seen(raw []byte) {
	replaceIDs(raw, func(id string) string {
		if i, ok := x.owner[id]; ok {
			x.used[i] = true
		}
		return id
	})
}

func (x *exporter) track(ctx context.Context, id string) (data []byte, name string, err error) {
	file, asset, err := x.m.deps.Media.OpenAsset(ctx, media.KindProfile, media.OwnMusicID, id)
	if err != nil {
		return nil, "", err
	}
	defer file.Close()
	data, err = io.ReadAll(file)
	return data, asset.ShortID + path.Ext(asset.StoragePath), err
}

func (x *exporter) entry(ctx context.Context, e *entry, index int, parts Parts) error {
	var (
		data   []byte
		name   string
		err    error
		method = zip.Deflate
	)
	switch e.Kind {
	case bundle.KindUniverse, bundle.KindCharacter, bundle.KindChat:
		method = zip.Store // packed already
		data, name, err = x.m.deps.Catalog.ExportArchiveWith(ctx, e.Kind, e.ID, catalog.ArchiveExport{
			Whole: true, NoPictures: !parts.Has(PartPictures), Music: parts.Has(PartMusic), Seen: x.seen,
		})
	case kindTrack:
		method = zip.Store
		data, name, err = x.track(ctx, e.ID)
	default:
		var out bundle.JSONBundle
		if out, name, err = x.m.deps.Catalog.ExportJSON(ctx, e.Kind, e.ID); err == nil {
			data, err = marshal(out)
		}
	}
	if err != nil {
		return err
	}
	to := fmt.Sprintf("%s/%04d_%s", e.part(), index+1, name)
	if err := x.write(to, data, method); err != nil {
		return err
	}
	e.Path = to
	return nil
}

func (x *exporter) settings(ctx context.Context) error {
	snap, err := x.m.deps.Profile.Get(ctx)
	if err != nil {
		return err
	}
	ui, err := x.m.deps.UIState.Preferences(ctx)
	if err != nil {
		return err
	}
	raw, err := marshal(settingsFile{Config: snap.Values, UI: ui})
	if err != nil {
		return err
	}
	x.seen(raw)
	return x.write(settingsPath, raw, zip.Deflate)
}

func (x *exporter) keys(ctx context.Context, names []string) error {
	items := []keyItem{}
	for _, name := range names {
		value, account, err := x.m.deps.Secrets.Decrypt(ctx, name)
		if apperr.Is(err, apperr.CodeNotFound) {
			continue
		}
		if err != nil {
			return err
		}
		items = append(items, keyItem{Name: name, Account: account, Value: value})
	}
	raw, err := marshal(items)
	if err != nil {
		return err
	}
	return x.write(keysPath, raw, zip.Deflate)
}
