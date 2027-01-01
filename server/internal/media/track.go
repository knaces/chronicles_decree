package media

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"path"
	"regexp"
	"slices"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/storage"
)

// The user's own music is a gallery of the profile. Only tracks go there.
const (
	KindProfile = "profile"
	OwnMusicID  = "music"
	// KindChat are the tracks made in a chat, which go with it.
	KindChat = "chat"
)

// MaxTrackBytes bounds one track: about ten minutes of good MP3.
const MaxTrackBytes = 20 << 20

// Tags of a track that mean something: the mood it fits, and the category of
// the user's own it is sorted into. Any other tag is for the rules of a card.
const (
	MoodPrefix     = "mood:"
	CategoryPrefix = "category:"
)

// Sound is what the player needs to know of a track. A browser measures it once.
type Sound struct {
	Seconds float64 `json:"seconds"`
	// Loudness is the average level in dBFS, silence left out.
	Loudness float64 `json:"loudness"`
	// Ends is the second from which it is only fading out or silent.
	Ends float64 `json:"ends"`
}

// checked drops measurements that cannot be true.
func (s *Sound) checked() *Sound {
	if s == nil || !(s.Seconds > 0 && s.Seconds < 24*3600) || !(s.Loudness >= -120 && s.Loudness <= 0) ||
		!(s.Ends >= 0 && s.Ends <= s.Seconds) {
		return nil
	}
	return s
}

func encodeSound(sound *Sound) (string, error) {
	if sound == nil {
		return "", nil
	}
	raw, err := json.Marshal(sound)
	return string(raw), err
}

// IsTrack reports whether the asset is a sound, not a picture.
func (a Asset) IsTrack() bool { return strings.HasPrefix(a.MIME, "audio/") }

func (a plannedImportAsset) track() bool { return strings.HasPrefix(a.mime, "audio/") }

var trackExt = map[string]string{
	"audio/mpeg": "mp3", "audio/ogg": "ogg", "audio/flac": "flac", "audio/wav": "wav", "audio/aac": "aac",
}

// assetExt is the file extension of anything a gallery holds.
func assetExt(mime string) (string, bool) {
	if ext, ok := trackExt[mime]; ok {
		return ext, true
	}
	return MIMEExt(mime)
}

// validateAssetExt accepts only what assetExt gives.
func validateAssetExt(ext string) error {
	for _, known := range trackExt {
		if ext == known {
			return nil
		}
	}
	return validateImageExt(ext)
}

func prepareTrack(data []byte) (string, string, error) {
	if len(data) > MaxTrackBytes {
		return "", "", apperr.Validation("sound file is too large", fmt.Sprintf("%d bytes exceeds %d", len(data), MaxTrackBytes))
	}
	mime, ext, ok := DetectAudioMIME(data)
	if !ok {
		return "", "", apperr.Validation("unsupported sound type", "file must be mp3, ogg, flac, wav, or aac")
	}
	return mime, ext, nil
}

// TrackFile is a sound file as the user has it.
type TrackFile struct {
	Name string
	Data []byte
}

// Tracks returns the tracks of a universe, or the user's own, in their order.
func (m *Manager) Tracks(ctx context.Context, kind, id string) ([]Asset, error) {
	return m.list(ctx, kind, id, tracks)
}

// AddTracks stores sound files in the given order. Each takes its name and tags
// from its file name; tags are added to all of them.
func (m *Manager) AddTracks(ctx context.Context, kind, id string, files []TrackFile, tags []string) ([]Asset, error) {
	if kind == "character" {
		return nil, apperr.Validation("a character has no music", "music belongs to a universe or to the user")
	}
	out := make([]newAsset, len(files))
	for i, file := range files {
		name, own := readTrackName(file.Name)
		out[i] = newAsset{data: file.Data, note: name, tags: append(own, tags...), track: true}
	}
	return m.add(ctx, kind, id, out, false)
}

// KeepTrack adds a track of the user's own with everything known about it.
func (m *Manager) KeepTrack(ctx context.Context, data []byte, from Asset) (Asset, error) {
	added, err := m.add(ctx, KindProfile, OwnMusicID, []newAsset{{
		data: data, note: from.Note, tags: from.Tags, made: from.Made, sound: from.Sound, track: true,
	}}, false)
	if err != nil {
		return Asset{}, err
	}
	return added[0], nil
}

// AddMadeTrack stores a generated track and how it was made. The caller asked
// for Room before.
func (m *Manager) AddMadeTrack(ctx context.Context, kind, id string, data []byte, name string, tags []string, made Made) (Asset, error) {
	added, err := m.add(ctx, kind, id, []newAsset{{data: data, note: name, tags: tags, made: &made, track: true, admitted: true}}, false)
	if err != nil {
		return Asset{}, err
	}
	return added[0], nil
}

// Room reports whether the media limit has room for something not made yet.
func (m *Manager) Room(ctx context.Context) error {
	store, err := m.requireStore()
	if err != nil {
		return err
	}
	return store.Room(ctx)
}

// KeepChatTrack moves a track of a chat to the user's own music, in the
// categories. It stays a track of the chat it was made in (Made.ChatID).
func (m *Manager) KeepChatTrack(ctx context.Context, chatID, assetID string, categories []string) (Asset, error) {
	data, from, err := m.readTrack(ctx, KindChat, chatID, assetID)
	if err != nil {
		return Asset{}, err
	}
	for _, category := range categories {
		from.Tags = append(from.Tags, CategoryPrefix+category)
	}
	kept, err := m.KeepTrack(ctx, data, from)
	if err != nil {
		return Asset{}, err
	}
	return kept, m.Delete(ctx, KindChat, chatID, assetID, from.Revision)
}

// CopyChatTracks gives a branch the tracks of its chat. The branch may not be
// registered yet.
func (m *Manager) CopyChatTracks(ctx context.Context, fromChat, toChat string) error {
	assets, files, err := m.ExportChatTracks(ctx, fromChat)
	if err != nil {
		return err
	}
	// A branch is never refused, as with its pictures.
	return m.ImportChatTracks(ctx, toChat, nil, assets, files, true)
}

func portableTrackPath(asset Asset) (string, bool) {
	ext, ok := trackExt[asset.MIME]
	return "music/" + asset.ID + "." + ext, ok
}

// ExportChatTracks returns the tracks made in a chat and their files. A track
// whose file is gone is left out.
func (m *Manager) ExportChatTracks(ctx context.Context, chatID string) ([]Asset, []bundle.File, error) {
	all, err := m.Tracks(ctx, KindChat, chatID)
	if err != nil {
		return nil, nil, err
	}
	assets, files := []Asset{}, []bundle.File{}
	for _, asset := range all {
		path, ok := portableTrackPath(asset)
		if !ok {
			continue
		}
		data, _, err := m.readTrack(ctx, KindChat, chatID, asset.ID)
		if apperr.Is(err, apperr.CodeNotFound) {
			continue
		}
		if err != nil {
			return nil, nil, err
		}
		assets, files = append(assets, asset), append(files, bundle.File{Path: path, Data: data})
	}
	return assets, files, nil
}

// ImportChatTracks gives a chat exported tracks. rows are its message ids by the
// ones in the file; nil keeps them. Admitted tracks pass the media limit.
func (m *Manager) ImportChatTracks(ctx context.Context, chatID string, rows map[string]string, assets []Asset, files []bundle.File, admitted bool) error {
	for _, asset := range assets {
		path, ok := portableTrackPath(asset)
		at := slices.IndexFunc(files, func(f bundle.File) bool { return f.Path == path })
		if !ok || at < 0 {
			return apperr.Validation("a chat track has no file", asset.ID)
		}
		made := asset.Made
		if made != nil && rows != nil {
			moved := *made
			moved.ChatID, moved.ReplyRowID = chatID, rows[made.ReplyRowID]
			made = &moved
		}
		if _, err := m.addTo(ctx, KindChat, chatID, []newAsset{{
			data: files[at].Data, note: asset.Note, tags: asset.Tags, shortID: asset.ShortID, made: made, sound: asset.Sound,
			track: true, admitted: admitted,
		}}, false); err != nil {
			return err
		}
	}
	return nil
}

func (m *Manager) readTrack(ctx context.Context, kind, id, assetID string) ([]byte, Asset, error) {
	file, asset, err := m.OpenAsset(ctx, kind, id, assetID)
	if err != nil {
		return nil, Asset{}, err
	}
	defer file.Close()
	data, err := io.ReadAll(file)
	if err != nil {
		return nil, Asset{}, apperr.Internal(err)
	}
	return data, asset, nil
}

// Measured keeps what a browser measured of a track. It changes nothing the
// user wrote, so the revision stays.
func (m *Manager) Measured(ctx context.Context, assetID string, sound Sound) error {
	checked := sound.checked()
	if checked == nil {
		return apperr.Validation("invalid measurements", "seconds, loudness (dBFS) and ends do not fit together")
	}
	raw, err := encodeSound(checked)
	if err != nil {
		return err
	}
	return m.db.Write(ctx, func(tx storage.Tx) error {
		res, err := tx.Exec(ctx, `UPDATE entity_media SET sound_json = ? WHERE id = ?`+tracks, raw, assetID)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil || n > 0 {
			return err
		}
		return apperr.NotFound("track not found")
	})
}

var filePrefix = regexp.MustCompile(`(?i)^(mood|category)[-_ ]+`)

// readTrackName takes the name of a track from its file. A file named after its
// tags, such as "mood calm, tavern.mp3", brings them along; a file name cannot
// hold the ":" of a tag.
func readTrackName(file string) (name string, tags []string) {
	file = strings.TrimSpace(strings.TrimSuffix(file, path.Ext(file)))
	var words []string
	for part := range strings.SplitSeq(file, ",") {
		part = strings.TrimSpace(part)
		if prefix := filePrefix.FindStringSubmatch(part); prefix != nil {
			value := fileCount.ReplaceAllString(part[len(prefix[0]):], "")
			tags = append(tags, strings.ToLower(prefix[1])+":"+value)
		} else if part != "" {
			words = append(words, part)
		}
	}
	if tags == nil {
		return file, []string{}
	}
	return strings.Join(words, ", "), NormalizeTags(append(tags, words...))
}
