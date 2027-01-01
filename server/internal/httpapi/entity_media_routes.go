package httpapi

import (
	"bytes"
	"io"
	"mime/multipart"
	"net/http"
	"strconv"
	"strings"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/images"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/space"
)

const (
	entityKindCharacter = "character"
	entityKindUniverse  = "universe"
	// entityMediaFormOverheadBytes allows multipart boundaries, part headers,
	// and tags/note fields beyond the gallery file size cap.
	entityMediaFormOverheadBytes = 64 << 10
)

// RegisterEntityMediaRoutes registers the entity gallery media routes shared
// by characters and universes.
func RegisterEntityMediaRoutes(reg *Registry, deps Deps) {
	h := &handlers{deps: deps}

	Register[NoRequest, EntityAvatarsResponse](reg, http.MethodGet, "/media/avatars",
		"List the first picture of every character and universe gallery, and the covers of scenarios", AccessSession, h.entityAvatars)
	Register[CardPicturePromptRequest, images.CardPrompt](reg, http.MethodPost, "/media/picture-prompt",
		"Build the picture prompt and size for a character or universe that may be unsaved", AccessSession, h.cardPicturePrompt)
	Register[images.AvatarQuery, PictureAvatarsResponse](reg, http.MethodPost, "/media/picture-avatars",
		"List the avatars that would go along with a picture as references", AccessSession, h.pictureAvatars)

	// Bulk gallery operations.
	for _, g := range []struct{ path, kind string }{
		{"/characters", entityKindCharacter}, {"/universes", entityKindUniverse},
	} {
		Register[NoRequest, EntityMediaListResponse](reg, http.MethodPost, g.path+"/{id}/media/bulk",
			"Import several "+g.kind+" gallery images at once (multipart file/image parts + shared tags/note)", AccessSession,
			func(c *Call, _ NoRequest) (EntityMediaListResponse, error) {
				return h.bulkEntityMedia(c, g.kind)
			})
		Register[EntityMediaTagsRequest, EntityMediaListResponse](reg, http.MethodPost, g.path+"/{id}/media/tags",
			"Add and remove tags on several "+g.kind+" gallery assets", AccessSession,
			func(c *Call, req EntityMediaTagsRequest) (EntityMediaListResponse, error) {
				mgr, err := entityMediaManager(c)
				if err != nil {
					return EntityMediaListResponse{}, err
				}
				return entityMediaList(mgr.TagMany(c.Context, g.kind, c.Params["id"], req.AssetIDs, req.Add, req.Remove))
			})
		Register[EntityMediaReorderRequest, EntityMediaListResponse](reg, http.MethodPost, g.path+"/{id}/media/reorder",
			"Reorder a "+g.kind+" gallery (complete asset id permutation)", AccessSession,
			func(c *Call, req EntityMediaReorderRequest) (EntityMediaListResponse, error) {
				mgr, err := entityMediaManager(c)
				if err != nil {
					return EntityMediaListResponse{}, err
				}
				return entityMediaList(mgr.Reorder(c.Context, g.kind, c.Params["id"], req.AssetIDs))
			})
	}

	// Characters.
	Register[NoRequest, EntityMediaListResponse](reg, http.MethodGet, "/characters/{id}/media",
		"List a character's gallery media assets", AccessSession,
		func(c *Call, _ NoRequest) (EntityMediaListResponse, error) {
			return h.listEntityMedia(c, entityKindCharacter)
		})
	Register[NoRequest, EntityMediaAssetResponse](reg, http.MethodPost, "/characters/{id}/media",
		"Upload a character gallery image (multipart file/image + tags/note, or raw image body + query)", AccessSession,
		func(c *Call, _ NoRequest) (EntityMediaAssetResponse, error) {
			return h.uploadEntityMedia(c, entityKindCharacter)
		})
	Register[EntityMediaUpdateRequest, EntityMediaAssetResponse](reg, http.MethodPut, "/characters/{id}/media/{assetID}",
		"Update a character gallery asset's tags and note with revision CAS", AccessSession,
		func(c *Call, req EntityMediaUpdateRequest) (EntityMediaAssetResponse, error) {
			return h.updateEntityMedia(c, entityKindCharacter, req)
		})
	Register[LibraryDeleteRequest, Empty](reg, http.MethodDelete, "/characters/{id}/media/{assetID}",
		"Delete a character gallery asset with revision CAS", AccessSession,
		func(c *Call, req LibraryDeleteRequest) (Empty, error) {
			return h.deleteEntityMedia(c, entityKindCharacter, req)
		})
	RegisterStream[NoRequest, []byte](reg, http.MethodGet, "/characters/{id}/media/{assetID}/bytes",
		"Stream a character gallery asset's bytes with private cache headers", AccessSession,
		func(c *Call, _ NoRequest) error {
			return h.entityMediaBytes(c, entityKindCharacter)
		})

	// Universes.
	Register[NoRequest, EntityMediaListResponse](reg, http.MethodGet, "/universes/{id}/media",
		"List a universe's gallery media assets", AccessSession,
		func(c *Call, _ NoRequest) (EntityMediaListResponse, error) {
			return h.listEntityMedia(c, entityKindUniverse)
		})
	Register[NoRequest, EntityMediaAssetResponse](reg, http.MethodPost, "/universes/{id}/media",
		"Upload a universe gallery image (multipart file/image + tags/note, or raw image body + query)", AccessSession,
		func(c *Call, _ NoRequest) (EntityMediaAssetResponse, error) {
			return h.uploadEntityMedia(c, entityKindUniverse)
		})
	Register[EntityMediaUpdateRequest, EntityMediaAssetResponse](reg, http.MethodPut, "/universes/{id}/media/{assetID}",
		"Update a universe gallery asset's tags and note with revision CAS", AccessSession,
		func(c *Call, req EntityMediaUpdateRequest) (EntityMediaAssetResponse, error) {
			return h.updateEntityMedia(c, entityKindUniverse, req)
		})
	Register[LibraryDeleteRequest, Empty](reg, http.MethodDelete, "/universes/{id}/media/{assetID}",
		"Delete a universe gallery asset with revision CAS", AccessSession,
		func(c *Call, req LibraryDeleteRequest) (Empty, error) {
			return h.deleteEntityMedia(c, entityKindUniverse, req)
		})
	RegisterStream[NoRequest, []byte](reg, http.MethodGet, "/universes/{id}/media/{assetID}/bytes",
		"Stream a universe gallery asset's bytes with private cache headers", AccessSession,
		func(c *Call, _ NoRequest) error {
			return h.entityMediaBytes(c, entityKindUniverse)
		})
}

func entityMediaManager(c *Call) (*media.Manager, error) {
	if c.Space == nil || c.Space.Media == nil {
		return nil, apperr.NotConfigured("httpapi: media manager is not configured")
	}
	return c.Space.Media, nil
}

func (h *handlers) entityAvatars(c *Call, _ NoRequest) (EntityAvatarsResponse, error) {
	mgr, err := entityMediaManager(c)
	if err != nil {
		return EntityAvatarsResponse{}, err
	}
	avatars, err := mgr.Avatars(c.Context)
	if err != nil {
		return EntityAvatarsResponse{}, err
	}
	covers, err := space.ScenarioCovers(c.Context, c.Space.Universes, mgr)
	return EntityAvatarsResponse{Avatars: avatars, Covers: covers}, err
}

func (h *handlers) cardPicturePrompt(c *Call, req CardPicturePromptRequest) (images.CardPrompt, error) {
	if c.Space == nil || c.Space.Images == nil {
		return images.CardPrompt{}, apperr.NotConfigured("httpapi: images manager is not configured")
	}
	switch {
	case req.Character != nil && req.Universe == nil:
		return c.Space.Images.CardPrompt(c.Context, space.CharacterPicture(req.Character.Name, req.Character.Data))
	case req.Universe != nil && req.Character == nil:
		return c.Space.Images.CardPrompt(c.Context, space.UniversePicture(req.Universe.Name, req.Universe.Data))
	}
	return images.CardPrompt{}, apperr.Validation("invalid picture prompt request", "send either a character or a universe")
}

func (h *handlers) pictureAvatars(c *Call, req images.AvatarQuery) (PictureAvatarsResponse, error) {
	if c.Space == nil || c.Space.Images == nil {
		return PictureAvatarsResponse{}, apperr.NotConfigured("httpapi: images manager is not configured")
	}
	avatars, err := c.Space.Images.ReferencesFor(c.Context, req)
	if avatars == nil {
		avatars = []images.AvatarReference{}
	}
	return PictureAvatarsResponse{Avatars: avatars}, err
}

func (h *handlers) listEntityMedia(c *Call, kind string) (EntityMediaListResponse, error) {
	mgr, err := entityMediaManager(c)
	if err != nil {
		return EntityMediaListResponse{}, err
	}
	return entityMediaList(mgr.List(c.Context, kind, c.Params["id"]))
}

func entityMediaList(assets []media.Asset, err error) (EntityMediaListResponse, error) {
	if err != nil {
		return EntityMediaListResponse{}, err
	}
	out := make([]EntityMediaAssetResponse, 0, len(assets))
	for _, asset := range assets {
		out = append(out, entityMediaAssetFrom(asset))
	}
	return EntityMediaListResponse{Assets: out}, nil
}

func (h *handlers) bulkEntityMedia(c *Call, kind string) (EntityMediaListResponse, error) {
	mgr, err := entityMediaManager(c)
	if err != nil {
		return EntityMediaListResponse{}, err
	}
	mediaType, params, err := rawBodyContentType(c)
	if err != nil {
		return EntityMediaListResponse{}, err
	}
	if mediaType != "multipart/form-data" {
		return EntityMediaListResponse{}, newStatusError(http.StatusUnsupportedMediaType, apperr.CodeValidation,
			"Content-Type must be multipart/form-data", nil)
	}
	// The server body limit bounds the whole batch.
	upload, err := parseEntityMediaMultipart(c, params["boundary"], 0)
	if err != nil {
		return EntityMediaListResponse{}, err
	}
	return entityMediaList(mgr.AddMany(c.Context, kind, c.Params["id"], upload.files, upload.tags, upload.note))
}

func (h *handlers) uploadEntityMedia(c *Call, kind string) (EntityMediaAssetResponse, error) {
	mgr, err := entityMediaManager(c)
	if err != nil {
		return EntityMediaAssetResponse{}, err
	}
	upload, err := parseEntityMediaUpload(c)
	if err != nil {
		return EntityMediaAssetResponse{}, err
	}
	asset, err := mgr.Add(c.Context, kind, c.Params["id"], upload.data, upload.tags, upload.note)
	if err != nil {
		return EntityMediaAssetResponse{}, err
	}
	return entityMediaAssetFrom(asset), nil
}

func (h *handlers) updateEntityMedia(c *Call, kind string, req EntityMediaUpdateRequest) (EntityMediaAssetResponse, error) {
	mgr, err := entityMediaManager(c)
	if err != nil {
		return EntityMediaAssetResponse{}, err
	}
	asset, err := mgr.Update(c.Context, kind, c.Params["id"], c.Params["assetID"],
		req.ExpectedRevision, req.ShortID, req.Tags, req.Note)
	if err != nil {
		return EntityMediaAssetResponse{}, err
	}
	return entityMediaAssetFrom(asset), nil
}

func (h *handlers) deleteEntityMedia(c *Call, kind string, req LibraryDeleteRequest) (Empty, error) {
	mgr, err := entityMediaManager(c)
	if err != nil {
		return Empty{}, err
	}
	if err := mgr.Delete(c.Context, kind, c.Params["id"], c.Params["assetID"], req.ExpectedRevision); err != nil {
		return Empty{}, err
	}
	return Empty{}, nil
}

func (h *handlers) entityMediaBytes(c *Call, kind string) error {
	w := c.ResponseWriter
	// Error responses (missing/invalid entity or asset) must never be cached;
	// the success path replaces this with the private cache header.
	w.Header().Set("Cache-Control", "no-store")
	mgr, err := entityMediaManager(c)
	if err != nil {
		return err
	}
	file, asset, err := mgr.OpenAsset(c.Context, kind, c.Params["id"], c.Params["assetID"])
	if err != nil {
		return err
	}
	defer file.Close()
	if c.keptCopyIsCurrent(assetVersion(asset)) {
		return nil
	}
	if asset.IsTrack() {
		w.Header().Set("Content-Type", asset.MIME)
		http.ServeContent(w, c.Request, "", time.Time{}, file)
		return nil
	}
	// The file's own size: a card imported again can replace the picture under
	// the same name after its row was read, here or for a backup.
	info, err := file.Stat()
	if err != nil {
		return err
	}
	w.Header().Set("Content-Type", asset.MIME)
	w.Header().Set("Content-Length", strconv.FormatInt(info.Size(), 10))
	w.WriteHeader(http.StatusOK)
	_, err = io.Copy(w, file)
	return err
}

type entityMediaUpload struct {
	files [][]byte // file/image parts in order
	data  []byte   // the single-upload image (first file)
	tags  []string
	note  string
}

// parseEntityMediaUpload parses the hand-written upload body: multipart form
// data (first file/image part + tags/note fields) or a raw image body with
// query tags/note.
func parseEntityMediaUpload(c *Call) (entityMediaUpload, error) {
	mediaType, params, err := rawBodyContentType(c)
	if err != nil {
		return entityMediaUpload{}, err
	}
	switch mediaType {
	case "multipart/form-data":
		return parseEntityMediaMultipart(c, params["boundary"], media.MaxGalleryFileBytes+entityMediaFormOverheadBytes)
	case media.MIMEPNG, media.MIMEJPEG, media.MIMEWEBP, media.MIMEGIF, "":
		return parseEntityMediaRaw(c)
	default:
		return entityMediaUpload{}, newStatusError(http.StatusUnsupportedMediaType, apperr.CodeValidation,
			"Content-Type must be multipart/form-data or image/png|jpeg|webp|gif", nil)
	}
}

func parseEntityMediaRaw(c *Call) (entityMediaUpload, error) {
	data, err := readRawBody(c, media.MaxGalleryFileBytes)
	if err != nil {
		return entityMediaUpload{}, err
	}
	q := c.Request.URL.Query()
	return entityMediaUpload{
		data: data,
		tags: splitEntityMediaTags(q["tags"]),
		note: q.Get("note"),
	}, nil
}

func parseEntityMediaMultipart(c *Call, boundary string, maxBody int64) (entityMediaUpload, error) {
	if strings.TrimSpace(boundary) == "" {
		return entityMediaUpload{}, newStatusError(http.StatusUnsupportedMediaType, apperr.CodeValidation,
			"multipart/form-data boundary is required", nil)
	}
	body, err := readRawBody(c, maxBody)
	if err != nil {
		return entityMediaUpload{}, err
	}
	reader := multipart.NewReader(bytes.NewReader(body), boundary)
	out := entityMediaUpload{tags: []string{}}
	for {
		part, err := reader.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			return entityMediaUpload{}, apperr.Validation("invalid multipart form", err.Error())
		}
		switch part.FormName() {
		case "file", "image":
			data, rerr := io.ReadAll(io.LimitReader(part, int64(media.MaxGalleryFileBytes)+1))
			_ = part.Close()
			if rerr != nil {
				return entityMediaUpload{}, apperr.Validation("could not read multipart form", rerr.Error())
			}
			if int64(len(data)) > media.MaxGalleryFileBytes {
				return entityMediaUpload{}, newStatusError(http.StatusRequestEntityTooLarge, apperr.CodeValidation,
					"image file is too large", map[string]any{"limit": media.MaxGalleryFileBytes})
			}
			out.files = append(out.files, data)
			out.data = out.files[0]
		case "tags":
			raw, rerr := io.ReadAll(part)
			_ = part.Close()
			if rerr != nil {
				return entityMediaUpload{}, apperr.Validation("could not read multipart form", rerr.Error())
			}
			out.tags = append(out.tags, splitEntityMediaTags([]string{string(raw)})...)
		case "note":
			raw, rerr := io.ReadAll(part)
			_ = part.Close()
			if rerr != nil {
				return entityMediaUpload{}, apperr.Validation("could not read multipart form", rerr.Error())
			}
			out.note = string(raw)
		default:
			_ = part.Close()
		}
	}
	return out, nil
}

// splitEntityMediaTags splits comma- or newline-separated tag values into
// individual trimmed tags; the media manager owns dedupe/caps.
func splitEntityMediaTags(values []string) []string {
	out := []string{}
	for _, value := range values {
		value = strings.ReplaceAll(value, "\r\n", "\n")
		value = strings.ReplaceAll(value, "\r", "\n")
		for _, field := range strings.FieldsFunc(value, func(r rune) bool {
			return r == ',' || r == '\n'
		}) {
			field = strings.TrimSpace(field)
			if field != "" {
				out = append(out, field)
			}
		}
	}
	return out
}
