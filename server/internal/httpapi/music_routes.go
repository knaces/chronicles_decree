package httpapi

import (
	"bytes"
	"errors"
	"io"
	"mime/multipart"
	"net/http"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/music"
)

// ownMusic serves the gallery routes for the user's own tracks, which have no id
// in their address.
func ownMusic(c *Call) string {
	c.Params["id"] = media.OwnMusicID
	return media.KindProfile
}

// TrackPromptRequest is POST /music/prompt.
type TrackPromptRequest struct {
	Mood  string `json:"mood,omitempty"`
	Words string `json:"words,omitempty"`
}

// TrackPromptResponse is what a music model would be sent.
type TrackPromptResponse struct {
	Prompt string `json:"prompt"`
}

// TrackKeepRequest is POST /chats/{id}/music/{assetID}/keep.
type TrackKeepRequest struct {
	Categories []string `json:"categories"`
}

// RegisterMusicRoutes registers the tracks of universes, the user's own music
// and what a chat plays. A track of a universe is edited and served by the
// gallery routes of the universe.
func RegisterMusicRoutes(reg *Registry, deps Deps) {
	h := &handlers{deps: deps}

	Register[NoRequest, music.MusicState](reg, http.MethodGet, "/chats/{id}/music",
		"Get the tracks a chat may play and what it plays now", AccessSession, h.chatMusic)
	Register[TrackPromptRequest, TrackPromptResponse](reg, http.MethodPost, "/music/prompt",
		"The prompt a track of a mood would be made with, without making it", AccessSession,
		func(c *Call, req TrackPromptRequest) (TrackPromptResponse, error) {
			if c.Space == nil || c.Space.Music == nil {
				return TrackPromptResponse{}, apperr.NotConfigured("httpapi: music manager is not configured")
			}
			prompt, err := c.Space.Music.PromptFor(c.Context, req.Mood, req.Words)
			return TrackPromptResponse{Prompt: prompt}, err
		})
	Register[TrackKeepRequest, EntityMediaAssetResponse](reg, http.MethodPost, "/chats/{id}/music/{assetID}/keep",
		"Move a track made in a chat to the user's own music", AccessSession,
		func(c *Call, req TrackKeepRequest) (EntityMediaAssetResponse, error) {
			mgr, err := entityMediaManager(c)
			if err != nil {
				return EntityMediaAssetResponse{}, err
			}
			asset, err := mgr.KeepChatTrack(c.Context, c.Params["id"], c.Params["assetID"], req.Categories)
			return entityMediaAssetFrom(asset), err
		})
	Register[LibraryDeleteRequest, Empty](reg, http.MethodDelete, "/chats/{id}/music/{assetID}",
		"Delete a track made in a chat with revision CAS", AccessSession,
		func(c *Call, req LibraryDeleteRequest) (Empty, error) {
			return h.deleteEntityMedia(c, media.KindChat, req)
		})
	RegisterStream[NoRequest, []byte](reg, http.MethodGet, "/chats/{id}/music/{assetID}/bytes",
		"Stream a track made in a chat; supports Range", AccessSession,
		func(c *Call, _ NoRequest) error { return h.entityMediaBytes(c, media.KindChat) })
	Register[media.Sound, Empty](reg, http.MethodPut, "/media/tracks/{assetID}/sound",
		"Keep the length and loudness a browser measured of a track", AccessSession,
		func(c *Call, req media.Sound) (Empty, error) {
			mgr, err := entityMediaManager(c)
			if err != nil {
				return Empty{}, err
			}
			return Empty{}, mgr.Measured(c.Context, c.Params["assetID"], req)
		})

	for _, g := range []struct {
		path, what string
		kind       func(*Call) string
	}{
		{"/universes/{id}/tracks", "a universe's tracks", func(*Call) string { return entityKindUniverse }},
		{"/music", "the user's own tracks", ownMusic},
	} {
		Register[NoRequest, EntityMediaListResponse](reg, http.MethodGet, g.path, "List "+g.what, AccessSession,
			func(c *Call, _ NoRequest) (EntityMediaListResponse, error) {
				mgr, err := entityMediaManager(c)
				if err != nil {
					return EntityMediaListResponse{}, err
				}
				kind := g.kind(c)
				return entityMediaList(mgr.Tracks(c.Context, kind, c.Params["id"]))
			})
		Register[NoRequest, EntityMediaListResponse](reg, http.MethodPost, g.path,
			"Add sound files to "+g.what+" (multipart file parts + shared tags)", AccessSession,
			func(c *Call, _ NoRequest) (EntityMediaListResponse, error) { return h.addTracks(c, g.kind(c)) })
	}
	Register[EntityMediaTagsRequest, EntityMediaListResponse](reg, http.MethodPost, "/music/tags",
		"Add and remove tags on several of the user's own tracks", AccessSession,
		func(c *Call, req EntityMediaTagsRequest) (EntityMediaListResponse, error) {
			mgr, err := entityMediaManager(c)
			if err != nil {
				return EntityMediaListResponse{}, err
			}
			return entityMediaList(mgr.TagMany(c.Context, ownMusic(c), c.Params["id"], req.AssetIDs, req.Add, req.Remove))
		})
	Register[EntityMediaReorderRequest, EntityMediaListResponse](reg, http.MethodPost, "/music/reorder",
		"Reorder the user's own tracks (complete id permutation)", AccessSession,
		func(c *Call, req EntityMediaReorderRequest) (EntityMediaListResponse, error) {
			mgr, err := entityMediaManager(c)
			if err != nil {
				return EntityMediaListResponse{}, err
			}
			return entityMediaList(mgr.Reorder(c.Context, ownMusic(c), c.Params["id"], req.AssetIDs))
		})
	Register[EntityMediaUpdateRequest, EntityMediaAssetResponse](reg, http.MethodPut, "/music/{assetID}",
		"Update the name and tags of one of the user's own tracks with revision CAS", AccessSession,
		func(c *Call, req EntityMediaUpdateRequest) (EntityMediaAssetResponse, error) {
			return h.updateEntityMedia(c, ownMusic(c), req)
		})
	Register[LibraryDeleteRequest, Empty](reg, http.MethodDelete, "/music/{assetID}",
		"Delete one of the user's own tracks with revision CAS", AccessSession,
		func(c *Call, req LibraryDeleteRequest) (Empty, error) {
			return h.deleteEntityMedia(c, ownMusic(c), req)
		})
	RegisterStream[NoRequest, []byte](reg, http.MethodGet, "/music/{assetID}/bytes",
		"Stream one of the user's own tracks; supports Range", AccessSession,
		func(c *Call, _ NoRequest) error { return h.entityMediaBytes(c, ownMusic(c)) })
}

func (h *handlers) chatMusic(c *Call, _ NoRequest) (music.MusicState, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return music.MusicState{}, err
	}
	if c.Space == nil || c.Space.Music == nil {
		return music.MusicState{}, apperr.NotConfigured("httpapi: music manager is not configured")
	}
	return c.Space.Music.State(c.Context, chatID)
}

func (h *handlers) addTracks(c *Call, kind string) (EntityMediaListResponse, error) {
	mgr, err := entityMediaManager(c)
	if err != nil {
		return EntityMediaListResponse{}, err
	}
	mediaType, params, err := rawBodyContentType(c)
	if err != nil {
		return EntityMediaListResponse{}, err
	}
	if mediaType != "multipart/form-data" || params["boundary"] == "" {
		return EntityMediaListResponse{}, newStatusError(http.StatusUnsupportedMediaType, apperr.CodeValidation,
			"Content-Type must be multipart/form-data", nil)
	}
	// The server body limit bounds the whole batch.
	body, err := readRawBody(c, 0)
	if err != nil {
		return EntityMediaListResponse{}, err
	}
	var files []media.TrackFile
	var tags []string
	reader := multipart.NewReader(bytes.NewReader(body), params["boundary"])
	for {
		part, err := reader.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return EntityMediaListResponse{}, apperr.Validation("invalid multipart form", err.Error())
		}
		data, err := io.ReadAll(part)
		if err != nil {
			return EntityMediaListResponse{}, apperr.Validation("could not read multipart form", err.Error())
		}
		switch part.FormName() {
		case "file":
			files = append(files, media.TrackFile{Name: part.FileName(), Data: data})
		case "tags":
			tags = append(tags, splitEntityMediaTags([]string{string(data)})...)
		}
	}
	return entityMediaList(mgr.AddTracks(c.Context, kind, c.Params["id"], files, tags))
}
